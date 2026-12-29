import { t } from "../../i18n";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import {
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentAuthorizationError,
  type EnvironmentId,
  type MessageId,
  type ModelSelection,
  OrchestrationDispatchCommandError,
  type OrchestrationMessageContext,
  type ProviderInteractionMode,
  type ProviderInstanceId,
  type RuntimeMode,
  RuntimeModeCeilingError,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { serializeLegacyContextMessage } from "@t3tools/shared/composerContextLegacySend";
import { applyClaudePromptEffortPrefix } from "@t3tools/shared/model";
import * as Schema from "effect/Schema";

import {
  buildMessageContext,
  expandPastedTextReferences,
  hasProjectMemoryRecords,
  promptWithoutProjectMemoryReferences,
  terminalContextReference,
} from "../../lib/composerContextRecords";
import type {
  ComposerFileAttachment,
  ComposerImageAttachment,
  ComposerPastedText,
  ComposerProjectMemoryReference,
  ComposerThreadTarget,
} from "../../composerDraftStore";
import { useComposerDraftStore } from "../../composerDraftStore";
import { removeInlineContextReference } from "../../lib/composerContextReferences";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseDraftAttachments,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import { newCommandId, newMessageId } from "../../lib/utils";
import {
  latestCompletedToolActivityId,
  PROJECT_MEMORY_INLINE_UNSUPPORTED_MESSAGE,
  type QueuedComposerMessage,
  useQueuedMessageStore,
} from "../../queuedMessageStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readThread, readThreadShell } from "../../state/entities";
import { environmentServerConfigsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import {
  createLocalDispatchSnapshot,
  deriveComposerSendState,
  readFileAsDataUrl,
  resolveThreadMetadataUpdateForNextTurn,
  revokeBlobPreviewUrl,
} from "../ChatView.logic";
import { toastManager } from "../ui/toast";
import { readEnvironmentAccessTier } from "../../state/session";
import { requestFailureMessage, tierCanOperate } from "./runtimeModeCeiling.logic";
import { fileAttachmentCapabilityBlockReason } from "./composerAttachmentFiles";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "./composerPromptHistory";

async function run<W, A, E>(command: AtomCommand<W, A, E>, input: W): Promise<A> {
  const result = await runAtomCommand(appAtomRegistry, command, input, { reportFailure: false });
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}

const isDispatchCommandError = Schema.is(OrchestrationDispatchCommandError);

/** Never sent, or answered by the server. */
const isSettledTurnStartError = Schema.is(
  Schema.Union([
    EnvironmentRpcUnavailableError,
    OrchestrationDispatchCommandError,
    RuntimeModeCeilingError,
    EnvironmentAuthorizationError,
  ]),
);

/**
 * True when the server decided against this command id, now or on an earlier
 * attempt. Other refusals can happen before the server looks the id up, so
 * they do not tell whether an earlier attempt went through.
 */
function wasTurnStartCommandRejected(error: unknown): boolean {
  const cause = isDispatchCommandError(error) ? error.cause : undefined;
  return (
    cause instanceof Error &&
    (cause.name === "OrchestrationCommandPreviouslyRejectedError" ||
      cause.name === "OrchestrationCommandInvariantError")
  );
}

function threadHasMessage(threadRef: ScopedThreadRef, messageId: MessageId): boolean {
  return readThread(threadRef)?.messages.some((message) => message.id === messageId) === true;
}

/**
 * Settles a failed turn start whose text would return to the composer. Null
 * means the message is already in the thread, so the send succeeded. Otherwise
 * the error to report: a lost connection says the message may have arrived,
 * because sending the restored text again would run it twice.
 *
 * With a bootstrap the server saves the message before the worktree setup and
 * deletes the thread if that setup fails, so the message being there does not
 * prove the send succeeded.
 */
export function reconcileFailedTurnStart(
  threadRef: ScopedThreadRef,
  messageId: MessageId,
  error: unknown,
  hasBootstrap: boolean,
): unknown {
  if (isSettledTurnStartError(error)) return error;
  if (!hasBootstrap && threadHasMessage(threadRef, messageId)) return null;
  return new Error(
    t(
      "The connection was lost before the server confirmed this message, so it may already have been delivered. Check the thread before sending it again.",
    ),
    { cause: error },
  );
}

export const PROJECT_MEMORY_SEND_DISABLED_MESSAGE =
  "This server does not support sending memories.";
export const PROJECT_MEMORY_PROVIDER_UNAVAILABLE_MESSAGE =
  "The selected provider is unavailable right now.";
export const PROJECT_MEMORY_SERVER_UNRESOLVED_MESSAGE = "Can't determine the server state.";

/**
 * The one send-boundary decision for memory references, shared by the direct,
 * multi-model and queued dispatches. Reads the CURRENT descriptor after every
 * intervening await: generic inline context alone never makes a memory send
 * supported — the server's `projectMemory.send`, its advertised drivers, and
 * the resolved instance that will run the turn must all hold right now.
 * Null means the references may ride the dispatch; a string is the concise
 * hold reason. Never called for messages without memory references, so
 * non-memory sends keep their existing paths byte for byte.
 */
export function readProjectMemorySendHold(input: {
  environmentId: EnvironmentId;
  instanceId: ProviderInstanceId | null | undefined;
}): string | null {
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(input.environmentId);
  if (config === undefined) {
    return t(PROJECT_MEMORY_SERVER_UNRESOLVED_MESSAGE);
  }
  const capability = config.environment.capabilities.projectMemory;
  if (capability?.send !== true) {
    return t(PROJECT_MEMORY_SEND_DISABLED_MESSAGE);
  }
  if (config.environment.capabilities.inlineMessageContext !== true) {
    return t(PROJECT_MEMORY_INLINE_UNSUPPORTED_MESSAGE);
  }
  if (input.instanceId === null || input.instanceId === undefined) {
    return t(PROJECT_MEMORY_PROVIDER_UNAVAILABLE_MESSAGE);
  }
  const snapshot = config.providers.find((provider) => provider.instanceId === input.instanceId);
  if (
    !snapshot ||
    !snapshot.enabled ||
    !snapshot.installed ||
    snapshot.status !== "ready" ||
    snapshot.availability === "unavailable"
  ) {
    return t(PROJECT_MEMORY_PROVIDER_UNAVAILABLE_MESSAGE);
  }
  const advertised = capability.sendDriverKinds;
  if (!advertised?.includes(snapshot.driver)) {
    return t(PROJECT_MEMORY_SEND_DISABLED_MESSAGE);
  }
  return null;
}

/** Thrown when a direct composer send must hold after preparation, not dispatch. */
export class DirectMemoryDispatchHoldError extends Error {
  readonly holdReason: string;
  constructor(holdReason: string) {
    super(holdReason);
    this.holdReason = holdReason;
  }
}

/** Pre-clear guard for the foreground direct send path in ChatView. */
export function readEarlyComposerMemoryDispatchHold(input: {
  environmentId: EnvironmentId;
  instanceId: ProviderInstanceId;
  projectMemoryReferenceCount: number;
}): string | null {
  if (input.projectMemoryReferenceCount === 0) {
    return null;
  }
  return readProjectMemorySendHold({
    environmentId: input.environmentId,
    instanceId: input.instanceId,
  });
}

/** Post-upload/persistence guard shared by direct and multi-target dispatches. */
export function readPostPreparationMemoryDispatchHold(input: {
  environmentId: EnvironmentId;
  instanceId: ProviderInstanceId;
  dispatchContext: OrchestrationMessageContext | undefined;
}): string | null {
  if (input.dispatchContext === undefined || !hasProjectMemoryRecords(input.dispatchContext)) {
    return null;
  }
  return readProjectMemorySendHold({
    environmentId: input.environmentId,
    instanceId: input.instanceId,
  });
}

export type DirectThreadTurnWireAttachment = StartThreadTurnInput["message"]["attachments"][number];

export type DirectThreadTurnDispatchInput = {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  instanceId: ProviderInstanceId;
  outgoingMessageText: string;
  dispatchContext: OrchestrationMessageContext | undefined;
  attachments: ReadonlyArray<DirectThreadTurnWireAttachment>;
  modelSelection: ModelSelection;
  runtimeMode: RuntimeMode;
  interactionMode: ProviderInteractionMode;
  messageId: MessageId;
  createdAt: string;
  titleSeed: string;
  bootstrap?: StartThreadTurnInput["bootstrap"];
  /** Test hook: runs after ChatView's upload/persistence awaits, before the final hold. */
  awaitPreparationBarrier?: () => Promise<void>;
};

/**
 * The production direct-send dispatch boundary ChatView calls after preparation.
 * Re-checks memory support, then issues `startTurn` with inline context intact.
 */
export async function dispatchDirectThreadTurnMessage(
  input: DirectThreadTurnDispatchInput,
): Promise<void> {
  await input.awaitPreparationBarrier?.();
  const hold = readPostPreparationMemoryDispatchHold({
    environmentId: input.environmentId,
    instanceId: input.instanceId,
    dispatchContext: input.dispatchContext,
  });
  if (hold !== null) {
    throw new DirectMemoryDispatchHoldError(hold);
  }
  const inlineContext =
    appAtomRegistry.get(environmentServerConfigsAtom).get(input.environmentId)?.environment
      .capabilities.inlineMessageContext === true;
  const messageText =
    input.dispatchContext !== undefined && !inlineContext
      ? serializeLegacyContextMessage({
          text: input.outgoingMessageText,
          records: input.dispatchContext.records,
        })
      : input.outgoingMessageText;
  const message: StartThreadTurnInput["message"] = {
    messageId: input.messageId,
    role: "user",
    text: messageText,
    attachments: input.attachments,
    ...(input.dispatchContext !== undefined && inlineContext
      ? { context: input.dispatchContext }
      : {}),
  };
  const turnInput: StartThreadTurnInput = {
    threadId: input.threadId,
    message,
    modelSelection: input.modelSelection,
    titleSeed: input.titleSeed,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    createdAt: input.createdAt,
    ...(input.bootstrap !== undefined ? { bootstrap: input.bootstrap } : {}),
  };
  try {
    await run(threadEnvironment.startTurn, {
      environmentId: input.environmentId,
      input: turnInput,
    });
  } catch (error) {
    const failure = reconcileFailedTurnStart(
      scopeThreadRef(input.environmentId, input.threadId),
      input.messageId,
      error,
      input.bootstrap !== undefined,
    );
    if (failure !== null) throw failure;
  }
}

/** Restores the composer draft after a held or failed direct send (ChatView failure path). */
export function restoreComposerDraftAfterDirectSendFailure(input: {
  composerDraftTarget: ComposerThreadTarget;
  messageTextForSend: string;
  projectMemoryReferences: ReadonlyArray<ComposerProjectMemoryReference>;
  images: ReadonlyArray<ComposerImageAttachment>;
  files: ReadonlyArray<ComposerFileAttachment>;
  terminalContexts: ReadonlyArray<import("../../lib/terminalContext").TerminalContextDraft>;
  pastedTexts: ReadonlyArray<ComposerPastedText>;
  previewAnnotations: ReadonlyArray<import("@t3tools/contracts").PreviewAnnotationPayload>;
  reviewComments: ReadonlyArray<import("../../reviewCommentContext").ReviewCommentContext>;
  memoryRestoreMatchesProject: boolean;
}): void {
  const restoredPrompt = input.memoryRestoreMatchesProject
    ? input.messageTextForSend
    : promptWithoutProjectMemoryReferences(input.messageTextForSend, input.projectMemoryReferences);
  const store = useComposerDraftStore.getState();
  store.setPrompt(input.composerDraftTarget, restoredPrompt);
  if (input.images.length > 0) {
    store.addImages(input.composerDraftTarget, [...input.images]);
  }
  if (input.files.length > 0) {
    store.addFiles(input.composerDraftTarget, [...input.files]);
  }
  store.setTerminalContexts(input.composerDraftTarget, [...input.terminalContexts]);
  store.setPastedTexts(input.composerDraftTarget, [...input.pastedTexts]);
  store.setPreviewAnnotations(input.composerDraftTarget, [...input.previewAnnotations]);
  store.setReviewComments(input.composerDraftTarget, [...input.reviewComments]);
  if (input.memoryRestoreMatchesProject) {
    store.setProjectMemoryReferences(input.composerDraftTarget, [...input.projectMemoryReferences]);
  }
}

/** True when a send that lost its connection turns out to have reached the thread. */
function wasQueuedMessageDelivered(
  threadRef: ScopedThreadRef,
  message: QueuedComposerMessage,
): boolean {
  const sent = message.unconfirmedTurnStart;
  return sent !== undefined && threadHasMessage(threadRef, sent.messageId);
}

function releaseSentAttachments(message: QueuedComposerMessage, useUploads: boolean): void {
  if (useUploads) releaseDraftAttachments([...message.images, ...message.files]);
  for (const image of message.images) revokeBlobPreviewUrl(image.previewUrl);
}

const supportsAttachmentUploads = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
    .attachmentUploads === true;

/**
 * The messages to put back in the composer after Stop or Cancel. One that is
 * already in the thread stays out, because sending it again would run it twice.
 */
export function withoutDeliveredQueuedMessages(
  threadRef: ScopedThreadRef,
  messages: ReadonlyArray<QueuedComposerMessage>,
): ReadonlyArray<QueuedComposerMessage> {
  return messages.filter((message) => {
    if (!wasQueuedMessageDelivered(threadRef, message)) return true;
    releaseSentAttachments(message, supportsAttachmentUploads(threadRef.environmentId));
    return false;
  });
}

/**
 * Sends one queued message as a turn on its thread. `QueuedMessageSender`
 * calls it when the head message is due, and Send now calls it directly. It
 * reads nothing from the composer, so it works for threads that are not on
 * screen. A failed send stays at the head of the queue, held for Send now. If
 * the server may already have it, Send now repeats the same command.
 */
export async function sendQueuedMessage(
  threadRef: ScopedThreadRef,
  messageId: string,
): Promise<void> {
  const { environmentId, threadId } = threadRef;
  const threadKey = scopedThreadKey(threadRef);
  // A device that only views or suggests cannot start turns: leave the message queued rather
  // than send a command the server refuses.
  if (!tierCanOperate(readEnvironmentAccessTier(environmentId))) return;
  const queue = useQueuedMessageStore.getState();
  const message = queue.beginSend(
    threadKey,
    messageId,
    latestCompletedToolActivityId(readThread(threadRef)?.activities ?? []),
  );
  if (!message) return;
  // A repeat would only return the old receipt, and with no new thread event
  // the messages behind this one would wait forever.
  if (wasQueuedMessageDelivered(threadRef, message)) {
    queue.finishSend(threadKey, message.id);
    releaseSentAttachments(message, supportsAttachmentUploads(environmentId));
    return;
  }
  const { sendSettings } = message;
  const turnStart = message.unconfirmedTurnStart ?? {
    commandId: newCommandId(),
    messageId: newMessageId(),
  };
  let turnStartSent = false;
  const attachments = [...message.images, ...message.files];
  const readConfig = () => appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  const assertFilesAllowed = () => {
    const config = readConfig();
    const reason = fileAttachmentCapabilityBlockReason({
      files: message.files,
      attachmentUploadsCapabilityKnown: config !== undefined,
      supportsAttachmentUploads: config?.environment.capabilities.attachmentUploads === true,
      maxFileAttachmentBytes:
        config?.environment.capabilities.fileAttachments?.maxUploadBytes ?? null,
    });
    if (reason !== null) throw new Error(reason);
  };
  try {
    const { sendableTerminalContexts, hasSendableContent } = deriveComposerSendState({
      prompt: message.prompt,
      imageCount: attachments.length,
      terminalContexts: message.terminalContexts,
      // Memory selections count like element contexts: a memory-only queued
      // message is still sendable content.
      elementContextCount:
        message.previewAnnotations.length +
        message.reviewComments.length +
        (message.projectMemoryReferences?.length ?? 0) +
        (message.pastedTexts?.length ?? 0),
    });
    // Only expired terminal context was left. Retrying would block the queue
    // on every boundary, so drop it and let the queue move on.
    if (!hasSendableContent) {
      queue.finishSend(threadKey, message.id);
      return;
    }
    // Expired terminal excerpts are not sent; their chips leave the text with them.
    // Pasted-text chips are a composer view: the turn carries their text in place.
    const prompt = expandPastedTextReferences(
      message.terminalContexts
        .filter((context) => !sendableTerminalContexts.includes(context))
        .reduce(
          (text, context) =>
            removeInlineContextReference(text, terminalContextReference(context).contextId).prompt,
          message.prompt,
        ),
      message.pastedTexts ?? [],
    ).trim();
    const text = applyClaudePromptEffortPrefix(
      prompt || ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
      sendSettings.promptEffort,
    );

    assertFilesAllowed();
    const useUploads = supportsAttachmentUploads(environmentId);
    if (useUploads && attachments.length > 0) {
      for (const attachment of attachments) {
        startAttachmentUpload({ environmentId, image: attachment, draftTarget: threadRef });
      }
      await awaitAttachmentUploads(attachments.map((attachment) => attachment.id));
    }
    const wireAttachments = await Promise.all(
      attachments.map(async (attachment) => {
        if (useUploads) {
          const uploaded = getUploadedAttachments({ environmentId, images: [attachment] })?.[0];
          if (!uploaded) throw new Error(`Attachment '${attachment.name}' did not upload.`);
          return uploaded;
        }
        if (attachment.type !== "image") {
          throw new Error("This server does not support file attachments.");
        }
        return {
          type: "image" as const,
          id: attachment.id,
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          dataUrl: await readFileAsDataUrl(attachment.file),
          ...(attachment.source ? { source: attachment.source } : {}),
        };
      }),
    );
    assertFilesAllowed();

    // The server starts the turn with the thread's stored modes, so a change
    // made in the composer before queueing is saved first.
    const createdAt = new Date().toISOString();
    const shell = readThreadShell(threadRef);
    const metadataUpdate = shell
      ? resolveThreadMetadataUpdateForNextTurn({
          currentModelSelection: shell.modelSelection,
          nextModelSelection: sendSettings.modelSelection,
          currentBranch: shell.branch,
        })
      : null;
    if (metadataUpdate) {
      await run(threadEnvironment.updateMetadata, {
        environmentId,
        input: { threadId, ...metadataUpdate },
      });
    }
    if (shell && shell.runtimeMode !== sendSettings.runtimeMode) {
      await run(threadEnvironment.setRuntimeMode, {
        environmentId,
        input: { threadId, runtimeMode: sendSettings.runtimeMode, createdAt },
      });
    }
    if (shell && shell.interactionMode !== sendSettings.interactionMode) {
      await run(threadEnvironment.setInteractionMode, {
        environmentId,
        input: { threadId, interactionMode: sendSettings.interactionMode, createdAt },
      });
    }

    // Stop hands a preparing message back to the composer. Past this point
    // the send can no longer be taken back.
    const thread = readThread(threadRef) ?? undefined;
    if (!queue.markDispatching(threadKey, message.id, createLocalDispatchSnapshot(thread))) return;
    const context = buildMessageContext({
      terminalContexts: sendableTerminalContexts,
      reviewComments: message.reviewComments,
      previewAnnotations: message.previewAnnotations,
      projectMemoryReferences: message.projectMemoryReferences ?? [],
      attachments: attachments.map((attachment, index) => ({
        attachment,
        attachmentId: wireAttachments[index]?.id ?? attachment.id,
      })),
    });
    if (context !== undefined && hasProjectMemoryRecords(context)) {
      // The upload and metadata awaits above can span a capability change: the
      // memory support decision reads the CURRENT descriptor here, using the
      // queued selection rather than whatever composer is open now. Throwing
      // lands in the catch below, which holds the message — exact ids and
      // versions intact — instead of flattening it into a legacy text send.
      const hold = readProjectMemorySendHold({
        environmentId,
        instanceId: sendSettings.modelSelection.instanceId,
      });
      if (hold !== null) {
        throw new Error(hold);
      }
    }
    // Servers from before inline context drop the records, so their turns
    // carry the payload in the text instead. Memory never reaches this branch:
    // the hold above refuses it first, so only non-memory context flattens.
    const inlineContext = readConfig()?.environment.capabilities.inlineMessageContext === true;
    turnStartSent = true;
    await run(threadEnvironment.startTurn, {
      environmentId,
      input: {
        commandId: turnStart.commandId,
        threadId,
        message: {
          messageId: turnStart.messageId,
          role: "user",
          text:
            context !== undefined && !inlineContext
              ? serializeLegacyContextMessage({ text, records: context.records })
              : text,
          attachments: wireAttachments,
          ...(context !== undefined && inlineContext ? { context } : {}),
        },
        modelSelection: sendSettings.modelSelection,
        runtimeMode: sendSettings.runtimeMode,
        interactionMode: sendSettings.interactionMode,
        createdAt,
      },
    });
    queue.finishSend(threadKey, message.id);
    releaseSentAttachments(message, useUploads);
  } catch (error) {
    const connectionLost = turnStartSent && !isSettledTurnStartError(error);
    const unconfirmed =
      connectionLost ||
      (message.unconfirmedTurnStart && !(turnStartSent && wasTurnStartCommandRejected(error)))
        ? turnStart
        : undefined;
    if (!queue.failSend(threadKey, message.id, unconfirmed)) return;
    const title = readThreadShell(threadRef)?.title;
    toastManager.add({
      type: "error",
      title: title ? `Queued message not sent in "${title}"` : "Queued message not sent",
      description: connectionLost
        ? t(
            "The connection was lost before the server confirmed it. Send now will not run it twice.",
          )
        : requestFailureMessage(error, "Use Send now to try again."),
    });
  }
}
