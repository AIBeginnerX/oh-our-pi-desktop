import { parseGitHubRepositoryNameWithOwnerFromRemoteUrl } from "@t3tools/shared/git";
import { githubMediaFetchUrl, githubMediaRepository } from "@t3tools/shared/githubMedia";
import {
  sameUsageLimitCommandCoverage,
  withUsageLimitsCommands,
} from "@t3tools/shared/usageLimits";
import * as Cause from "effect/Cause";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { subscribeChatGptHandoff } from "./provider/CodexChatGptHandoff.ts";
import { subscribeCodexAuthCallback } from "./provider/CodexAuthCallback.ts";
import {
  DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL,
  AuthAccessStreamError,
  type AuthAccessStreamEvent,
  type AuthEnvironmentScope,
  AssistantInboxRpcError,
  AuthOrchestrationOperateScope,
  AuthSessionId,
  AuthReviewWriteScope,
  AuthTerminalOperateScope,
  CommandId,
  CrewRetryTaskError,
  CrewScorecardReadError,
  CrewStopTasksError,
  DeviceOperationError,
  type DiscoveredLocalServerList,
  EventId,
  type EditorId,
  type ServerProvider,
  type OrchestrationClientOrigin,
  type OrchestrationCommand,
  type GitActionProgressEvent,
  type GitManagerServiceError,
  OrchestrationDispatchCommandError,
  type OrchestrationEvent,
  RuntimeModeCeilingError,
  type ClientOrchestrationCommand,
  type ThreadId,
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetThreadHandoffSeedError,
  OrchestrationGetSnapshotError,
  OrchestrationSearchThreadsError,
  OrchestrationGetTurnDiffError,
  ORCHESTRATION_WS_METHODS,
  ProjectListEntriesError,
  ProjectReadFileError,
  ProjectSearchContentsError,
  ProjectSearchEntriesError,
  ProjectWriteFileError,
  ProviderUploadFeedbackError,
  ProviderSetupError,
  RelayClientInstallFailedError,
  type RelayClientInstallProgressEvent,
  ServerSelfUpdateError,
  type ServerSelfUpdateProgressEvent,
  type ServerConfigStreamEvent,
  type ServerLifecycleStreamEvent,
  FilesystemBrowseError,
  AssetWorkspaceContextNotFoundError,
  AssetWorkspaceContextResolutionError,
  RpcClientId,
  EnvironmentAuthorizationError,
  SelectedChecksThreadNotFoundError,
  MessageId,
  ThreadProposalError,
  ThreadProposalId,
  type ThreadProposal,
  type ThreadProposalErrorReason,
  type ThreadProposalResolveInput,
  TaskResultRejectedError,
  TaskResultThreadNotFoundError,
  type TerminalAttachStreamEvent,
  type TerminalError,
  type TerminalEvent,
  type TerminalMetadataStreamEvent,
  type PullRequestRef,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import { resolveProjectMemoryReferences } from "@t3tools/shared/composerContextReferences";
import { normalizeProposalText, validateProposalText } from "@t3tools/shared/proposalText";
import { HttpRouter, HttpServerRequest, HttpServerRespondable } from "effect/unstable/http";
import { RpcSerialization, RpcServer } from "effect/unstable/rpc";

import * as CheckpointDiffQuery from "./checkpointing/CheckpointDiffQuery.ts";
import * as ServerConfig from "./config.ts";
import * as EnvironmentTheme from "./environmentTheme.ts";
import * as Keybindings from "./keybindings.ts";
import * as ExternalLauncher from "./process/externalLauncher.ts";
import {
  projectActivityEvent,
  projectThreadDetailSnapshot,
} from "./orchestration/ActivityPayloadProjection.ts";
import { readLegacyCrewMember } from "./orchestration/crewMembership.ts";
import { makeThreadLiveEventCoalescer } from "./orchestration/ThreadLiveEventCoalescer.ts";
import { makeLiveStreamBudget, type RetainedLiveItem } from "./orchestration/LiveStreamBudget.ts";
import {
  cleanupFailedUploadedAttachments,
  normalizeDispatchCommand,
} from "./orchestration/Normalizer.ts";
import * as OrchestrationEngine from "./orchestration/Services/OrchestrationEngine.ts";
import { OrchestrationEventStore } from "./persistence/Services/OrchestrationEventStore.ts";
import * as ProjectionSnapshotQuery from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import { ThreadDeletionReactor } from "./orchestration/Services/ThreadDeletionReactor.ts";
import {
  observeRpcEffect as instrumentRpcEffect,
  observeRpcStream as instrumentRpcStream,
  observeRpcStreamEffect as instrumentRpcStreamEffect,
} from "./observability/RpcInstrumentation.ts";
import * as ProviderRegistry from "./provider/Services/ProviderRegistry.ts";
import * as ModelManifest from "./provider/ModelManifest.ts";
import * as ProviderMaintenance from "./provider/providerMaintenance.ts";
import * as ProviderService from "./provider/Services/ProviderService.ts";
import * as ProviderSessionDirectory from "./provider/Services/ProviderSessionDirectory.ts";
import * as ProviderMaintenanceRunner from "./provider/providerMaintenanceRunner.ts";
import { ProviderAuthService } from "./provider/Services/ProviderAuthService.ts";
import { ProviderInstanceRegistry } from "./provider/Services/ProviderInstanceRegistry.ts";
import { layer as npmCliLayer } from "./provider/NpmCliInstallation.ts";
import { makeProviderInstallation } from "./provider/providerInstallation.ts";
import * as ServerSelfUpdate from "./cloud/selfUpdate.ts";
import * as ServerLifecycleEvents from "./serverLifecycleEvents.ts";
import * as ServerRuntimeStartup from "./serverRuntimeStartup.ts";
import * as ServerSettings from "./serverSettings.ts";
import { lookupMemoryEchoThreadState } from "./orchestration/memoryEcho.ts";
import { answerSideQuestion } from "./sideQuestion/SideQuestion.ts";
import { TextGeneration } from "./textGeneration/TextGeneration.ts";
import { buildThreadHandoffSeed } from "./orchestration/threadHandoffSeed.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { withTerminalOutputWindow } from "./terminal/OutputProtocol.ts";
import * as PreviewAutomationBroker from "./mcp/PreviewAutomationBroker.ts";
import { RoomReactor } from "./assistantRoom/RoomReactor.ts";
import { makeRoomRepository } from "./assistantRoom/RoomRepository.ts";
import { AssistantInbox } from "./assistantInbox/AssistantInbox.ts";
import { InboxError, inboxError } from "./assistantInbox/Connector.ts";
import {
  forwardFromAssistantRoom,
  readAssistantRoomTimeline,
  startAssistantRoom,
} from "./assistantRoom/AssistantRoom.ts";
import { ProjectionTurnRepositoryLive } from "./persistence/Layers/ProjectionTurns.ts";
import { ProjectionTurnRepository } from "./persistence/Services/ProjectionTurns.ts";
import * as ThreadProposals from "./persistence/ThreadProposals.ts";
import { THREAD_MESSAGE_BUSY_DETAIL } from "./orchestration/decider.ts";
import {
  PROPOSAL_ALREADY_STARTED_DETAIL,
  PROPOSAL_MODE_CHANGED_DETAIL,
  proposalCommandId,
  proposalMessageId,
  usesProposalNamespace,
} from "./proposals/proposalIdentity.ts";
import { isProposalThreadBusy, loadProposalThread } from "./proposals/proposalThreads.ts";
import {
  approvedWakeCommandId,
  ASSISTANT_WAKE_MESSAGE_PREFIX,
  wakePrompt,
} from "./assistantInbox/wakeIdentity.ts";
import * as DeviceService from "./device/DeviceService.ts";
import { remoteSshDeviceHosts } from "./device/localSshDeviceHost.ts";
import * as PreviewManager from "./preview/Manager.ts";
import { issueAssetUrl } from "./assets/AssetAccess.ts";
import { deletePendingAttachment, issueAttachmentUploadUrl } from "./assets/AttachmentUpload.ts";
import * as PortScanner from "./preview/PortScanner.ts";
import * as WorkspaceEntries from "./workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./workspace/WorkspaceFileSystem.ts";
import {
  projectProviderInstallStateForReadOnlyClient,
  projectServerLifecycleEventForReadOnlyClient,
  projectPullRequestRoutingForReadOnlyClient,
  projectPullRequestRoutingIdentityForReadOnlyClient,
  projectServerObservabilityForReadOnlyClient,
  projectServerProviderForReadOnlyClient,
  projectSourceControlDiscoveryForReadOnlyClient,
  withholdServerConfigPathsForReadOnlyClient,
  withholdTraceDiagnosticsPathsForReadOnlyClient,
  projectServerSettingsForReadOnlyClient,
  projectUsageLimitSourcesForReadOnlyClient,
  projectUsageSummaryForReadOnlyClient,
  withExecutableNameOnly,
} from "./readOnlyConfigProjection.ts";
import type { ReadOnlySessionFilePolicyContext } from "./workspace/readOnlySessionFilePolicy.ts";
import { loadReadOnlySessionPolicy } from "./workspace/loadReadOnlySessionPolicy.ts";
import { readWorkflowScript } from "./orchestration/workflowScriptQuery.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import * as BundledSkills from "./skills/BundledSkills.ts";
import * as VcsStatusBroadcaster from "./vcs/VcsStatusBroadcaster.ts";
import * as VcsProvisioningService from "./vcs/VcsProvisioningService.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import { linkCreatedPullRequest } from "./git/linkCreatedPullRequest.ts";
import * as ReviewService from "./review/ReviewService.ts";
import * as ProjectSetupScriptRunner from "./project/ProjectSetupScriptRunner.ts";
import * as ProjectCloneTracker from "./project/ProjectCloneTracker.ts";
import * as CrewService from "./crew/CrewService.ts";
import { readCrewScorecard } from "./crew/crewScorecard.ts";
import * as ProjectMemoryAnalyser from "./memory/ProjectMemoryAnalyser.ts";
import * as ProjectMemoryService from "./memory/ProjectMemoryService.ts";
import * as ProjectSkillService from "./skills/ProjectSkillService.ts";
import * as SelectedChecks from "./selectedChecks/SelectedChecks.ts";
import * as TaskResult from "./selectedChecks/TaskResult.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import * as WorktreeSetupTracker from "./project/WorktreeSetupTracker.ts";
import * as ReleaseVerification from "./releaseVerification/ReleaseVerification.ts";
import * as AgentSessionScanner from "./project/AgentSessionScanner.ts";
import { importRecentAgentThreads } from "./project/AgentSessionImporter.ts";
import { toAgentSessionImportRpcCause } from "./project/AgentSessionImportRpc.ts";
import * as ServerEnvironment from "./environment/ServerEnvironment.ts";
import * as RemoteOpenTargets from "./environment/RemoteOpenTargets.ts";
import * as BackgroundPolicy from "./background/BackgroundPolicy.ts";
import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import { authorizeWsRpcHandlers, requiredScopeForRpcMethod } from "./auth/RpcAuthorization.ts";
import {
  ScheduledPromptAboveCeilingError,
  assertThreadsWithinCeiling,
  deviceConfigureGuardedChanges,
  enforceCommandCeiling,
  planSettingsPatchForCeiling,
  workspacePathsOfCommand,
} from "./auth/RuntimeModeCeilingPolicy.ts";
import { expandHomePathWith } from "./pathExpansion.ts";
import * as ProcessDiagnostics from "./diagnostics/ProcessDiagnostics.ts";
import * as ProcessResourceMonitor from "./diagnostics/ProcessResourceMonitor.ts";
import * as ResourceTelemetry from "./resourceTelemetry/ResourceTelemetry.ts";
import * as HostResources from "./resourceTelemetry/HostResources.ts";
import * as AnalyticsService from "./telemetry/AnalyticsService.ts";
import * as UsageLimitSources from "./usage/UsageLimitSources.ts";
import { readOwnedResultUsage } from "./usage/ownedResultUsage.ts";
import { readThreadUsageSummary } from "./usage/threadUsageSummaryRead.ts";
import * as UsageService from "./usage/UsageService.ts";
import * as TraceDiagnostics from "./diagnostics/TraceDiagnostics.ts";
import * as PullRequestService from "./pullRequest/PullRequestService.ts";
import { listLinkedPullRequestThreads } from "./pullRequest/linkedThreads.ts";
import { pullRequestSyncKey } from "./pullRequest/pullRequestSyncKey.ts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import * as PullRequestSyncReactor from "./orchestration/PullRequestSyncReactor.ts";
import * as SourceControlDiscovery from "./sourceControl/SourceControlDiscovery.ts";
import * as SourceControlRepositoryService from "./sourceControl/SourceControlRepositoryService.ts";
import * as AzureDevOpsCli from "./sourceControl/AzureDevOpsCli.ts";
import * as BitbucketApi from "./sourceControl/BitbucketApi.ts";
import * as GitHubCli from "./sourceControl/GitHubCli.ts";
import * as GitLabCli from "./sourceControl/GitLabCli.ts";
import * as ForgejoCli from "./sourceControl/ForgejoCli.ts";
import * as SourceControlProviderRegistry from "./sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "./vcs/VcsProjectConfig.ts";
import * as PairingGrantStore from "./auth/PairingGrantStore.ts";
import * as SessionStore from "./auth/SessionStore.ts";
import {
  nowIso,
  resolveAvailableEditorsForConfig,
  resolveFileManagerRevealKindForConfig,
  projectEntriesFailureContext,
  filesystemBrowseFailureContext,
  projectFileFailureContext,
  isThreadDetailEvent,
  PROVIDER_STATUS_DEBOUNCE_MS,
  SHELL_RESUME_MAX_GAP,
  THREAD_RESUME_MAX_EVENTS,
  ORCHESTRATION_REPLAY_PAYLOAD_BUDGET_BYTES,
  toAuthAccessStreamEvent,
  readClientConnectionOrigin,
  readClientAnalyticsProps,
  toOwnedResultUsageReadErrorCause,
  isOrchestrationDispatchCommandError,
  makeCanReplayPersistedRange,
} from "./ws.helpers.ts";
export {
  resolveAvailableEditorsForConfig,
  resolveFileManagerRevealKindForConfig,
  isThreadDetailEvent,
} from "./ws.helpers.ts";
import { makeBootstrapTurnStart } from "./ws.bootstrap.ts";
import {
  makeShellStreamCoalescers,
  SHELL_COALESCE_MAX_CHUNK,
  SHELL_COALESCE_WINDOW,
  toShellEvent,
  type ShellLiveInput,
} from "./ws.shellStream.ts";
import { failEnvironmentAuthInvalid, failEnvironmentInternal } from "./auth/http.ts";
import * as RelayClient from "@t3tools/shared/relayClient";

/** Stands where free text is withheld from a session without operate. */
const REDACTED_DIAGNOSTIC_TEXT = "(withheld)";

const isInboxError = Schema.is(InboxError);
const isThreadHandoffSeedError = Schema.is(OrchestrationGetThreadHandoffSeedError);

const PUBLIC_TASK_RESULT_READ_DEFECT = new Error("task result read unavailable");
const PUBLIC_TASK_RESULT_WRITE_UNCONFIRMED = new TaskResultRejectedError({
  reason: "conflict",
  detail: "write-unconfirmed",
});

/**
 * Public boundary for task-result reads. A cause carrying any interruption
 * keeps only its interrupt reasons — a torn read must still read as an
 * interrupt, never as a fabricated not-found. A recognized not-found is
 * rebuilt from its safe fields; every other failure or defect becomes one
 * fixed defect so SQL text, paths, and internal messages never reach the wire.
 */
const toTaskResultGetRpcCause = <E>(
  cause: Cause.Cause<E>,
): Cause.Cause<TaskResultThreadNotFoundError> =>
  Cause.hasInterrupts(cause)
    ? Cause.fromReasons<TaskResultThreadNotFoundError>(
        cause.reasons.filter(Cause.isInterruptReason),
      )
    : Cause.fromReasons<TaskResultThreadNotFoundError>(
        cause.reasons.map((reason) => {
          if (Cause.isFailReason(reason)) {
            const error = reason.error;
            if (error instanceof TaskResultThreadNotFoundError) {
              return Cause.makeFailReason(
                new TaskResultThreadNotFoundError({ threadId: error.threadId }),
              ).annotate(Cause.reasonAnnotations(reason));
            }
            if (error instanceof SelectedChecksThreadNotFoundError) {
              return Cause.makeFailReason(
                new TaskResultThreadNotFoundError({ threadId: error.threadId }),
              ).annotate(Cause.reasonAnnotations(reason));
            }
          }
          return Cause.makeDieReason(PUBLIC_TASK_RESULT_READ_DEFECT).annotate(
            Cause.reasonAnnotations(reason),
          );
        }),
      );

/**
 * Public boundary for task-result mutations. Same interrupt rule as the read
 * boundary. Recognized rejections keep their reason; only the fixed
 * "write-unconfirmed" detail survives — arbitrary detail is not trusted across
 * the wire. Every other failure or defect becomes the fixed unconfirmed write,
 * never a fabricated conflict or success.
 */
const toTaskResultMutationRpcCause = <E>(
  cause: Cause.Cause<E>,
): Cause.Cause<TaskResultRejectedError | TaskResultThreadNotFoundError> =>
  Cause.hasInterrupts(cause)
    ? Cause.fromReasons<TaskResultRejectedError | TaskResultThreadNotFoundError>(
        cause.reasons.filter(Cause.isInterruptReason),
      )
    : Cause.fromReasons<TaskResultRejectedError | TaskResultThreadNotFoundError>(
        cause.reasons.map((reason) => {
          if (Cause.isFailReason(reason)) {
            const error = reason.error;
            if (error instanceof TaskResultThreadNotFoundError) {
              return Cause.makeFailReason(
                new TaskResultThreadNotFoundError({ threadId: error.threadId }),
              ).annotate(Cause.reasonAnnotations(reason));
            }
            if (error instanceof SelectedChecksThreadNotFoundError) {
              return Cause.makeFailReason(
                new TaskResultThreadNotFoundError({ threadId: error.threadId }),
              ).annotate(Cause.reasonAnnotations(reason));
            }
            if (error instanceof TaskResultRejectedError) {
              return Cause.makeFailReason(
                new TaskResultRejectedError({
                  reason: error.reason,
                  ...(error.detail === "write-unconfirmed"
                    ? { detail: "write-unconfirmed" as const }
                    : {}),
                }),
              ).annotate(Cause.reasonAnnotations(reason));
            }
          }
          return Cause.makeFailReason(PUBLIC_TASK_RESULT_WRITE_UNCONFIRMED).annotate(
            Cause.reasonAnnotations(reason),
          );
        }),
      );

const PUBLIC_SELECTED_CHECKS_READ_DEFECT = new Error("selected checks read unavailable");

/**
 * Public boundary for selected-checks reads. Same rules as the task-result
 * read boundary: a cause carrying any interruption keeps only its interrupt
 * reasons, a recognized not-found is rebuilt from its safe fields, and every
 * other failure or defect becomes one fixed defect.
 */
const toSelectedChecksGetRpcCause = <E>(
  cause: Cause.Cause<E>,
): Cause.Cause<SelectedChecksThreadNotFoundError> =>
  Cause.hasInterrupts(cause)
    ? Cause.fromReasons<SelectedChecksThreadNotFoundError>(
        cause.reasons.filter(Cause.isInterruptReason),
      )
    : Cause.fromReasons<SelectedChecksThreadNotFoundError>(
        cause.reasons.map((reason) => {
          if (Cause.isFailReason(reason)) {
            const error = reason.error;
            if (error instanceof SelectedChecksThreadNotFoundError) {
              return Cause.makeFailReason(
                new SelectedChecksThreadNotFoundError({ threadId: error.threadId }),
              ).annotate(Cause.reasonAnnotations(reason));
            }
          }
          return Cause.makeDieReason(PUBLIC_SELECTED_CHECKS_READ_DEFECT).annotate(
            Cause.reasonAnnotations(reason),
          );
        }),
      );

const hasWorkflowScriptPath = Schema.is(
  Schema.Struct({ runHandles: Schema.Struct({ scriptPath: Schema.String }) }),
);

const makeWsRpcLayer = (
  currentSession: EnvironmentAuth.AuthenticatedSession,
  clientOrigin: OrchestrationClientOrigin,
  clientAnalyticsProps: Readonly<Record<string, unknown>>,
  previewAutomationBroker: PreviewAutomationBroker.PreviewAutomationBroker["Service"],
) =>
  WsRpcGroup.toLayer(
    Effect.gen(function* () {
      const currentSessionId = currentSession.sessionId;
      const crypto = yield* Crypto.Crypto;
      const sql = yield* SqlClient.SqlClient;
      const orchestrationEventStore = yield* OrchestrationEventStore;
      const projectionSnapshotQuery = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
      /** A reference's host-level link key; the project's own host where the ref names none. */
      const resolvePullRequestSyncKey = (reference: PullRequestRef) =>
        reference.host !== undefined && reference.repository.includes("/")
          ? Effect.succeed(pullRequestSyncKey(reference))
          : projectionSnapshotQuery.getProjectShellById(reference.projectId).pipe(
              Effect.map((project) =>
                pullRequestSyncKey(reference, Option.getOrUndefined(project)?.repositoryIdentity),
              ),
              Effect.orElseSucceed(() => null),
            );
      const orchestrationEngine = yield* OrchestrationEngine.OrchestrationEngineService;
      const threadDeletionReactor = yield* ThreadDeletionReactor;
      const analytics = yield* AnalyticsService.AnalyticsService;
      // Every command dispatched on this connection carries the connecting
      // client's origin, including server-generated bootstrap sub-commands:
      // the client's request caused them.
      const hasClientOrigin =
        clientOrigin.surface !== undefined || clientOrigin.appVersion !== undefined;
      const dispatchFromClient: OrchestrationEngine.OrchestrationEngineShape["dispatch"] = (
        command,
      ) =>
        orchestrationEngine.dispatch(
          command,
          hasClientOrigin ? { origin: clientOrigin } : undefined,
        );
      const recordClientCommandAnalytics = (command: OrchestrationCommand) => {
        switch (command.type) {
          case "thread.create":
            return analytics.record("client.thread.started", clientAnalyticsProps);
          case "thread.turn.start":
            return command.bootstrap?.createThread
              ? Effect.andThen(
                  analytics.record("client.thread.started", clientAnalyticsProps),
                  analytics.record("client.turn.requested", clientAnalyticsProps),
                )
              : analytics.record("client.turn.requested", clientAnalyticsProps);
          default:
            return Effect.void;
        }
      };
      const checkpointDiffQuery = yield* CheckpointDiffQuery.CheckpointDiffQuery;
      const keybindings = yield* Keybindings.Keybindings;
      const environmentTheme = yield* EnvironmentTheme.EnvironmentThemeService;
      const usageLimitSources = yield* UsageLimitSources.UsageLimitSources;
      const externalLauncher = yield* ExternalLauncher.ExternalLauncher;
      const remoteOpenTargets = yield* RemoteOpenTargets.RemoteOpenTargets;
      const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
      const review = yield* ReviewService.ReviewService;
      const vcsProvisioning = yield* VcsProvisioningService.VcsProvisioningService;
      const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
      const terminalManager = yield* TerminalManager.TerminalManager;
      const previewManager = yield* PreviewManager.PreviewManager;
      const assistantRoom = yield* Effect.serviceOption(RoomReactor);
      const assistantInbox = yield* AssistantInbox;
      const deviceService = yield* DeviceService.DeviceService;
      const deviceHostContext =
        yield* Effect.context<Effect.Services<ReturnType<typeof remoteSshDeviceHosts>>>();
      const portDiscovery = yield* PortScanner.PortDiscovery;
      const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
      const modelManifest = yield* ModelManifest.ModelManifest;
      const providerVersionCache = yield* ProviderMaintenance.ProviderVersionCache;
      const providerService = yield* ProviderService.ProviderService;
      const textGeneration = yield* TextGeneration;
      const providerSessionDirectory = yield* ProviderSessionDirectory.ProviderSessionDirectory;
      const providerMaintenanceRunner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
      const providerAuth = yield* ProviderAuthService;
      const providerInstances = yield* ProviderInstanceRegistry;
      const providerInstallation = yield* makeProviderInstallation();
      const serverUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
      const config = yield* ServerConfig.ServerConfig;
      const lifecycleEvents = yield* ServerLifecycleEvents.ServerLifecycleEvents;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
      const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
      const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const canReplayPersistedRange = makeCanReplayPersistedRange(projectionSnapshotQuery);
      const projectSetupScriptRunner = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
      const worktreeSetupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const releaseVerification = yield* ReleaseVerification.ReleaseVerification;
      const projectCloneTracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      const crew = yield* CrewService.CrewService;
      const projectMemory = yield* ProjectMemoryService.ProjectMemoryService;
      const projectMemoryAnalyser = yield* ProjectMemoryAnalyser.ProjectMemoryAnalyser;
      const projectSkills = yield* ProjectSkillService.ProjectSkillService;
      const selectedChecks = yield* SelectedChecks.SelectedChecks;
      const taskResult = yield* TaskResult.TaskResult;
      const repositoryIdentityResolver =
        yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
      // Clone hooks run on the tracker's fiber, outside any RPC, so the
      // normalizer's services are captured here rather than inherited.
      const normalizerContext = yield* Effect.context<
        | FileSystem.FileSystem
        | Path.Path
        | ServerConfig.ServerConfig
        | WorkspacePaths.WorkspacePaths
      >();
      const agentSessionScanner = yield* AgentSessionScanner.AgentSessionScanner;
      const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
      const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
      const rpcClientIds = yield* Ref.make(new Set<RpcClientId>());
      yield* Effect.addFinalizer(() =>
        Ref.get(rpcClientIds).pipe(
          Effect.flatMap((clientIds) =>
            Effect.forEach(
              clientIds,
              (clientId) => backgroundPolicy.removeRpcClient(currentSessionId, clientId),
              {
                discard: true,
              },
            ),
          ),
          Effect.ignore,
        ),
      );
      const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
      const threadProposals = yield* ThreadProposals.ThreadProposals;
      const proposalTurns = yield* ProjectionTurnRepository.pipe(
        Effect.provide(ProjectionTurnRepositoryLive),
      );
      const sourceControlDiscovery = yield* SourceControlDiscovery.SourceControlDiscovery;
      const automaticGitFetchInterval = serverSettings.getSettings.pipe(
        Effect.map(
          (settings) => resolveServerBackgroundActivitySettings(settings).automaticGitFetchInterval,
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Failed to read automatic Git fetch interval setting", {
            detail: cause.message,
          }).pipe(Effect.as(DEFAULT_AUTOMATIC_GIT_FETCH_INTERVAL)),
        ),
      );
      const sourceControlRepositories =
        yield* SourceControlRepositoryService.SourceControlRepositoryService;
      const pullRequestService = yield* PullRequestService.PullRequestService;
      const pullRequestSync = yield* PullRequestSyncReactor.PullRequestSyncReactor;
      const bootstrapCredentials = yield* PairingGrantStore.PairingGrantStore;
      const sessions = yield* SessionStore.SessionStore;
      const processDiagnostics = yield* ProcessDiagnostics.ProcessDiagnostics;
      const hostResources = yield* HostResources.HostResources;
      const processResourceMonitor = yield* ProcessResourceMonitor.ProcessResourceMonitor;
      const resourceTelemetry = yield* ResourceTelemetry.ResourceTelemetry;
      const usage = yield* UsageService.UsageService;
      const relayClient = yield* RelayClient.RelayClient;
      const authorizationError = (requiredScope: AuthEnvironmentScope) =>
        new EnvironmentAuthorizationError({
          message: `The authenticated token is missing required scope: ${requiredScope}.`,
          requiredScope,
        });
      // A device paired without full access may drive agents only up to this mode. Absent: no limit.
      const runtimeModeCeiling = currentSession.runtimeModeCeiling;
      const ceilingQueries = {
        getThreadShell: projectionSnapshotQuery.getThreadShellById,
        getProjectShell: projectionSnapshotQuery.getProjectShellById,
      };
      /** Refuses when this session has a ceiling and a thread runs above it. */
      const assertThreadsWithinSessionCeiling = (threadIds: ReadonlyArray<ThreadId>) =>
        runtimeModeCeiling === undefined
          ? Effect.void
          : assertThreadsWithinCeiling(threadIds, runtimeModeCeiling, ceilingQueries);
      /** Whether every thread runs within this session's ceiling, for results that carry no error. */
      const threadsWithinSessionCeiling = (threadIds: ReadonlyArray<ThreadId>) =>
        assertThreadsWithinSessionCeiling(threadIds).pipe(
          Effect.as(true),
          Effect.catchTag("RuntimeModeCeilingError", () => Effect.succeed(false)),
        );
      const workspaceOnly = !currentSession.scopes.includes(AuthOrchestrationOperateScope);
      // A session without operate reads pull requests of its registered project only. Every call
      // goes through the restricted service, so a lookup added later is covered without a change here.
      const pullRequests = workspaceOnly
        ? PullRequestService.restrictToOwnRepository(pullRequestService)
        : pullRequestService;
      const withPullRequestViewer = pullRequests.withRoutingCredential;
      // A session without `orchestration:operate` gets an allow-listed view of the settings and
      // of provider status; the others get the full, secret-redacted versions.
      const settingsForClient = workspaceOnly
        ? projectServerSettingsForReadOnlyClient
        : ServerSettings.redactServerSettingsForClient;
      const providersForClient = (providers: ReadonlyArray<ServerProvider>) =>
        workspaceOnly ? providers.map(projectServerProviderForReadOnlyClient) : providers;
      const workspaceVerificationError = (message: string) =>
        new EnvironmentAuthorizationError({
          message,
          requiredScope: AuthOrchestrationOperateScope,
        });
      const isRegisteredWorkspace = (cwd: string) =>
        Effect.gen(function* () {
          const project = yield* projectionSnapshotQuery.getActiveProjectByWorkspaceRoot(cwd);
          if (Option.isSome(project)) return true;
          const threadId = yield* projectionSnapshotQuery.getActiveThreadIdByWorktreePath(cwd);
          return Option.isSome(threadId);
        }).pipe(
          Effect.mapError(() =>
            workspaceVerificationError("Failed to verify the registered workspace."),
          ),
        );
      const requireRegisteredWorkspace = (cwd: string) =>
        workspaceOnly
          ? isRegisteredWorkspace(cwd).pipe(
              Effect.flatMap((registered) =>
                registered
                  ? Effect.void
                  : Effect.fail(authorizationError(AuthOrchestrationOperateScope)),
              ),
            )
          : Effect.void;
      /**
       * For work that writes files or runs git, scripts or checks in a directory: a session
       * without `orchestration:operate` or with a runtime mode ceiling may only name a project
       * root or a thread's worktree, never an arbitrary directory on this machine. Sessions
       * with neither restriction are not checked.
       */
      const requireRegisteredWorkspaceForWork = (cwd: string) =>
        workspaceOnly
          ? requireRegisteredWorkspace(cwd)
          : runtimeModeCeiling === undefined
            ? Effect.void
            : isRegisteredWorkspace(cwd).pipe(
                Effect.flatMap((registered) =>
                  registered
                    ? Effect.void
                    : Effect.fail(
                        new EnvironmentAuthorizationError({
                          message:
                            "This device may only work in a registered project or thread worktree.",
                          requiredScope: AuthOrchestrationOperateScope,
                        }),
                      ),
                ),
              );
      const requireVcsWorkspace = (cwd: string) => {
        if (!workspaceOnly) return requireRegisteredWorkspaceForWork(cwd);
        if (!currentSession.scopes.includes(AuthReviewWriteScope)) {
          return requireRegisteredWorkspace(cwd);
        }
        return review
          .assertReviewableCwd(cwd)
          .pipe(Effect.catch(() => requireRegisteredWorkspace(cwd)));
      };
      const fileSystem = yield* FileSystem.FileSystem;
      const assetPath = yield* Path.Path;
      // A session without `orchestration:operate` reads workspace files under this policy: no
      // git metadata, credential files, ignored files, home directory or server state.
      const readOnlySessionPolicy: ReadOnlySessionFilePolicyContext | undefined = workspaceOnly
        ? yield* loadReadOnlySessionPolicy(config)
        : undefined;
      const readOnlySessionOptions =
        readOnlySessionPolicy === undefined
          ? undefined
          : { readOnlySession: readOnlySessionPolicy };
      // A session with `review:write` but without operate reads diffs only for files it could
      // read directly: the same policy as file reads, applied to every path a diff would show.
      const reviewReadOptions =
        readOnlySessionPolicy === undefined
          ? undefined
          : {
              readablePaths: (root: string, paths: ReadonlyArray<string>) =>
                workspaceEntries.readablePathsForReadOnlySession({
                  cwd: root,
                  paths,
                  policy: readOnlySessionPolicy,
                }),
            };
      const requireCanonicalWorkspaceFile = Effect.fn("ws.requireCanonicalWorkspaceFile")(
        function* (canonicalFile: string | null, workspaceRoot?: string) {
          const roots =
            workspaceRoot === undefined
              ? yield* projectionSnapshotQuery
                  .listActiveWorkspaceRoots()
                  .pipe(
                    Effect.mapError(() =>
                      workspaceVerificationError("Failed to list registered workspaces."),
                    ),
                  )
              : [workspaceRoot];

          for (const root of roots) {
            const canonicalRoot = yield* fileSystem.realPath(root).pipe(
              Effect.asSome,
              Effect.catchTag("PlatformError", (cause) =>
                cause.reason._tag === "NotFound"
                  ? Effect.succeedNone
                  : Effect.fail(
                      workspaceVerificationError("Failed to resolve a registered workspace."),
                    ),
              ),
            );
            if (Option.isNone(canonicalRoot) || canonicalFile === null) continue;
            const relative = assetPath.relative(canonicalRoot.value, canonicalFile);
            if (
              relative !== "" &&
              relative !== ".." &&
              !relative.startsWith(`..${assetPath.sep}`) &&
              !assetPath.isAbsolute(relative)
            ) {
              if (readOnlySessionPolicy === undefined) return;
              const readable = yield* workspaceEntries.readablePathsForReadOnlySession({
                cwd: canonicalRoot.value,
                paths: [relative],
                policy: readOnlySessionPolicy,
              });
              if (readable.has(relative)) return;
              return yield* authorizationError(AuthOrchestrationOperateScope);
            }
          }
          return yield* authorizationError(AuthOrchestrationOperateScope);
        },
      );
      /** Whether `candidate` lies strictly inside `root`, judged on real paths; any failure is "no". */
      const isInsideDirectory = (root: string, candidate: string) =>
        Effect.gen(function* () {
          const expandedRoot = expandHomePathWith(root.trim(), assetPath);
          const expandedCandidate = expandHomePathWith(candidate.trim(), assetPath);
          if (!assetPath.isAbsolute(expandedRoot) || !assetPath.isAbsolute(expandedCandidate)) {
            return false;
          }
          const realRoot = yield* fileSystem.realPath(expandedRoot);
          const resolved = assetPath.resolve(expandedCandidate);
          // A destination that does not exist yet is judged by its deepest existing parent.
          let existing = resolved;
          let realExisting: string | undefined;
          while (realExisting === undefined) {
            realExisting = yield* fileSystem
              .realPath(existing)
              .pipe(Effect.orElseSucceed(() => undefined));
            if (realExisting === undefined) {
              const parent = assetPath.dirname(existing);
              if (parent === existing) return false;
              existing = parent;
            }
          }
          const real = assetPath.join(realExisting, assetPath.relative(existing, resolved));
          const relative = assetPath.relative(realRoot, real);
          return (
            relative !== "" &&
            relative !== ".." &&
            !relative.startsWith(`..${assetPath.sep}`) &&
            !assetPath.isAbsolute(relative)
          );
        }).pipe(Effect.orElseSucceed(() => false));
      /**
       * A session with a ceiling may only create projects under the owner's "add project" base
       * directory: any other folder it registered would count as a "registered workspace" and so
       * unlock the file and git calls above for that folder. Always true without a ceiling.
       */
      const isProjectLocationWithinCeiling = (location: string) =>
        runtimeModeCeiling === undefined
          ? Effect.succeed(true)
          : serverSettings.getSettings.pipe(
              Effect.flatMap((settings) =>
                settings.addProjectBaseDirectory.trim().length === 0
                  ? Effect.succeed(false)
                  : isInsideDirectory(settings.addProjectBaseDirectory, location),
              ),
              Effect.orElseSucceed(() => false),
            );
      const requireProjectLocationWithinCeiling = (location: string) =>
        isProjectLocationWithinCeiling(location).pipe(
          Effect.flatMap((allowed) =>
            allowed
              ? Effect.void
              : Effect.fail(
                  new EnvironmentAuthorizationError({
                    message:
                      "This device may only create projects inside the add-project base directory set on this computer.",
                    requiredScope: AuthOrchestrationOperateScope,
                  }),
                ),
          ),
        );
      /**
       * The directories a client command points the server at must be ones the owner registered,
       * or (for a new thread's worktree) under the server's own worktrees directory.
       */
      const requireCommandWorkspacesWithinCeiling = (command: ClientOrchestrationCommand) =>
        runtimeModeCeiling === undefined
          ? Effect.void
          : Effect.gen(function* () {
              const paths = workspacePathsOfCommand(command);
              const refuse = (message: string) =>
                new RuntimeModeCeilingError({ message, ceiling: runtimeModeCeiling });
              for (const root of paths.projectRoots) {
                const alreadyProject = Option.isSome(
                  yield* projectionSnapshotQuery.getActiveProjectByWorkspaceRoot(root),
                );
                if (!alreadyProject && !(yield* isProjectLocationWithinCeiling(root))) {
                  return yield* refuse(
                    "This device may only create projects inside the add-project base directory set on this computer.",
                  );
                }
              }
              for (const worktreePath of paths.worktreePaths) {
                const managed = yield* isInsideDirectory(config.worktreesDir, worktreePath);
                if (!managed && !(yield* isRegisteredWorkspace(worktreePath))) {
                  return yield* refuse(
                    "This device may only start threads in a registered project or a worktree this server created.",
                  );
                }
              }
              for (const projectCwd of paths.bootstrapProjectCwds) {
                if (!(yield* isRegisteredWorkspace(projectCwd))) {
                  return yield* refuse(
                    "This device may only prepare a worktree for a registered project.",
                  );
                }
              }
            }).pipe(
              Effect.catchIf(
                (error) => error._tag !== "RuntimeModeCeilingError",
                () =>
                  Effect.fail(
                    new RuntimeModeCeilingError({
                      message: "Could not verify the workspace the command names.",
                      ceiling: runtimeModeCeiling,
                    }),
                  ),
              ),
            );
      const authorizeEffect = <A, E, R>(
        requiredScope: AuthEnvironmentScope,
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E | EnvironmentAuthorizationError, R> =>
        currentSession.scopes.includes(requiredScope)
          ? effect
          : Effect.fail(authorizationError(requiredScope));
      const authorizeStream = <A, E, R>(
        requiredScope: AuthEnvironmentScope,
        stream: Stream.Stream<A, E, R>,
      ): Stream.Stream<A, E | EnvironmentAuthorizationError, R> =>
        currentSession.scopes.includes(requiredScope)
          ? stream
          : Stream.fail(authorizationError(requiredScope));
      const observeRpcEffect = <A, E, R>(
        method: string,
        effect: Effect.Effect<A, E, R>,
        traceAttributes?: Readonly<Record<string, unknown>>,
      ) =>
        instrumentRpcEffect(
          method,
          authorizeEffect(requiredScopeForRpcMethod(method), effect),
          traceAttributes,
        );
      const observeRpcStream = <A, E, R>(
        method: string,
        stream: Stream.Stream<A, E, R>,
        traceAttributes?: Readonly<Record<string, unknown>>,
      ) =>
        instrumentRpcStream(
          method,
          authorizeStream(requiredScopeForRpcMethod(method), stream),
          traceAttributes,
        );
      const observeRpcStreamEffect = <A, StreamError, StreamContext, EffectError, EffectContext>(
        method: string,
        effect: Effect.Effect<
          Stream.Stream<A, StreamError, StreamContext>,
          EffectError,
          EffectContext
        >,
        traceAttributes?: Readonly<Record<string, unknown>>,
      ) =>
        instrumentRpcStreamEffect(
          method,
          authorizeEffect(requiredScopeForRpcMethod(method), effect),
          traceAttributes,
        );
      const toDispatchCommandError = (cause: unknown, fallbackMessage: string) =>
        isOrchestrationDispatchCommandError(cause)
          ? cause
          : new OrchestrationDispatchCommandError({
              message: cause instanceof Error ? cause.message : fallbackMessage,
              cause,
            });
      const randomUUID = crypto.randomUUIDv4.pipe(
        Effect.mapError((cause) =>
          toDispatchCommandError(cause, "Failed to generate orchestration command identifier."),
        ),
      );
      const serverEventId = randomUUID.pipe(Effect.map(EventId.make));
      const serverCommandId = (tag: string) =>
        randomUUID.pipe(Effect.map((uuid) => CommandId.make(`server:${tag}:${uuid}`)));

      const loadAuthAccessSnapshot = () =>
        Effect.all({
          pairingLinks: serverAuth.listPairingLinks(),
          clientSessions: serverAuth.listClientSessions(currentSessionId),
        }).pipe(
          Effect.mapError(
            (error) =>
              new AuthAccessStreamError({
                message: error.message,
              }),
          ),
        );

      const refreshGitStatus = (cwd: string) =>
        vcsStatusBroadcaster
          .refreshStatus(cwd)
          .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid);
      const dispatchBootstrapTurnStart = makeBootstrapTurnStart({
        dispatchFromClient,
        serverCommandId,
        serverEventId,
        serverSettings,
        projectionSnapshotQuery,
        worktreeSetupTracker,
        projectSetupScriptRunner,
        gitWorkflow,
        threadDeletionReactor,
        terminalManager,
        refreshGitStatus,
      });

      const dispatchNormalizedCommand = (
        normalizedCommand: OrchestrationCommand,
      ): Effect.Effect<{ readonly sequence: number }, OrchestrationDispatchCommandError> => {
        const dispatchEffect =
          normalizedCommand.type === "thread.turn.start" && normalizedCommand.bootstrap
            ? dispatchBootstrapTurnStart(normalizedCommand)
            : dispatchFromClient(normalizedCommand).pipe(
                Effect.tap(({ sequence }) =>
                  // Returning from thread.create is the handoff point at which
                  // clients may start resources for the new incarnation. Use
                  // its event sequence as the exact deletion-cleanup fence.
                  normalizedCommand.type === "thread.create"
                    ? threadDeletionReactor.drainThrough(sequence)
                    : Effect.void,
                ),
                Effect.mapError((cause) =>
                  toDispatchCommandError(cause, "Failed to dispatch orchestration command"),
                ),
              );

        return startup
          .enqueueCommand(dispatchEffect)
          .pipe(
            Effect.mapError((cause) =>
              toDispatchCommandError(cause, "Failed to dispatch orchestration command"),
            ),
          );
      };

      // Only clients that answer /usage-limits themselves see it in the catalogs;
      // an older client would send the injected command to the provider.
      const loadServerConfig = (options: { readonly usageLimitsCommand: boolean }) =>
        Effect.gen(function* () {
          const keybindingsConfig = yield* keybindings.loadConfigState;
          const currentProviders = yield* providerRegistry.getProviders;
          const providers = providersForClient(
            options.usageLimitsCommand
              ? withUsageLimitsCommands(currentProviders, yield* usageLimitSources.current)
              : currentProviders,
          );
          const settings = settingsForClient(yield* serverSettings.getSettings);
          const environment = yield* serverEnvironment.getDescriptor;
          const auth = yield* serverAuth.getDescriptor();
          const availableEditors: ReadonlyArray<EditorId> = yield* resolveAvailableEditorsForConfig(
            externalLauncher.resolveAvailableEditors(),
          );
          const fileManagerRevealKind = availableEditors.includes("file-manager")
            ? yield* resolveFileManagerRevealKindForConfig(
                externalLauncher.resolveFileManagerRevealKind(),
              )
            : undefined;

          const observability = {
            logsDirectoryPath: config.logsDir,
            localTracingEnabled: true,
            ...(config.otlpTracesUrl !== undefined ? { otlpTracesUrl: config.otlpTracesUrl } : {}),
            otlpTracesEnabled: config.otlpTracesUrl !== undefined,
            ...(config.otlpMetricsUrl !== undefined
              ? { otlpMetricsUrl: config.otlpMetricsUrl }
              : {}),
            otlpMetricsEnabled: config.otlpMetricsUrl !== undefined,
            ...(config.otlpLogsUrl !== undefined ? { otlpLogsUrl: config.otlpLogsUrl } : {}),
            otlpLogsEnabled: config.otlpLogsUrl !== undefined,
          };
          const paths = {
            cwd: config.cwd,
            keybindingsConfigPath: config.keybindingsConfigPath,
          };
          return {
            environment,
            auth,
            ...(workspaceOnly ? withholdServerConfigPathsForReadOnlyClient(paths) : paths),
            keybindings: keybindingsConfig.keybindings,
            issues: keybindingsConfig.issues,
            providers,
            availableEditors,
            // Same discovery-with-timeout treatment as editors: a slow probe
            // must not stall server.getConfig, so it degrades to no targets.
            ...(workspaceOnly
              ? {}
              : {
                  remoteOpenTargets: yield* resolveAvailableEditorsForConfig(
                    remoteOpenTargets.resolveTargets(),
                  ),
                }),
            observability: workspaceOnly
              ? projectServerObservabilityForReadOnlyClient(observability)
              : observability,
            settings,
            shellResumeCompletionMarker: true,
            ...(fileManagerRevealKind === undefined
              ? {}
              : {
                  shellRevealInFileManager: true,
                  shellRevealInFileManagerKind: fileManagerRevealKind,
                }),
            threadResumeCompletionMarker: true,
            threadSnapshotPagination: true,
            reasoningMessages: true,
          };
        });

      const inboxRpcError = (error: unknown) =>
        new AssistantInboxRpcError({
          code: isInboxError(error) ? error.code : "internal_error",
        });
      const inboxRpc = <A, E>(method: string, effect: Effect.Effect<A, E>) =>
        observeRpcEffect(method, effect.pipe(Effect.mapError(inboxRpcError)));
      // A card answered (or text sent) while an exchange is open is answered by the assistant's
      // reply, and the reply wakes the exchange's thread at that thread's own runtime mode. A
      // session with a ceiling may only do that for a thread within it; the check fails closed.
      const assertInboxExchangeWithinCeiling = (accountKey: string) =>
        runtimeModeCeiling === undefined
          ? Effect.void
          : assistantInbox.repository.loadActiveExchanges.pipe(
              Effect.mapError(() => inboxError("internal_error")),
              Effect.flatMap((exchanges) =>
                threadsWithinSessionCeiling(
                  exchanges
                    .filter((exchange) => exchange.account_key === accountKey)
                    .map((exchange) => exchange.thread_id as ThreadId),
                ),
              ),
              Effect.flatMap((within) =>
                within ? Effect.void : Effect.fail(inboxError("runtime_mode_ceiling")),
              ),
            );

      // "View and suggest" proposals. Nothing below writes an orchestration event until an
      // operating session accepts one, and then the only write is one ordinary turn-start.
      const proposalError = (reason: ThreadProposalErrorReason, message: string, detail?: string) =>
        new ThreadProposalError({ reason, message, ...(detail === undefined ? {} : { detail }) });
      const proposalReaders = {
        projectionSnapshotQuery,
        turns: proposalTurns,
        sql,
      };
      const toProposalView = (record: ThreadProposals.ThreadProposalRecord): ThreadProposal => ({
        proposalId: record.proposalId,
        threadId: record.threadId,
        text: record.text,
        submittedByLabel: record.submittedByLabel,
        submittedByPairedAt: record.submittedByPairedAt,
        submittedAt: record.submittedAt,
        status: record.status,
        resolvedAt: record.resolvedAt,
        mine: record.submittedBySessionId === currentSessionId,
        source: record.source,
        ...(record.source === "assistant" &&
        record.accountKey !== null &&
        record.exchangeId !== null &&
        record.replyN !== null
          ? {
              assistant: {
                accountKey: record.accountKey,
                exchangeId: record.exchangeId,
                replyN: record.replyN,
              },
            }
          : {}),
      });
      /**
       * An assistant card names an inbox account and exchange, and the inbox is for sessions that
       * may operate. A session without `orchestration:operate` is never sent one, neither in the
       * snapshot nor as a change, so it learns nothing of the assistant's account or errands.
       */
      const mayOperate = currentSession.scopes.includes(AuthOrchestrationOperateScope);
      const proposalVisible = (record: ThreadProposals.ThreadProposalRecord) =>
        record.source === "device" || mayOperate;
      /** Every failure leaves the RPC as one of its two declared errors. */
      const proposalRpc = <A, E, R>(
        effect: Effect.Effect<A, E, R>,
      ): Effect.Effect<A, ThreadProposalError | EnvironmentAuthorizationError, R> =>
        effect.pipe(
          Effect.mapError((cause) =>
            Schema.is(ThreadProposalError)(cause) || Schema.is(EnvironmentAuthorizationError)(cause)
              ? cause
              : proposalError("unavailable", "The proposal could not be processed."),
          ),
        );
      /** `proposal:` ids belong to the server's approval of a suggestion, never to a client. */
      const rejectReservedProposalIds = (
        command: object,
      ): Effect.Effect<void, OrchestrationDispatchCommandError> =>
        usesProposalNamespace(command)
          ? Effect.fail(
              new OrchestrationDispatchCommandError({
                message: "Command and message ids starting with 'proposal:' are reserved.",
              }),
            )
          : Effect.void;
      /** Whether a failed dispatch carries this invariant detail, wrapped or not. */
      const dispatchFailedWith = (error: unknown, detail: string): boolean =>
        [error, (error as { readonly cause?: unknown } | null)?.cause].some((candidate) => {
          if (typeof candidate !== "object" || candidate === null) return false;
          const { detail: own, message } = candidate as {
            readonly detail?: unknown;
            readonly message?: unknown;
          };
          return own === detail || (typeof message === "string" && message.endsWith(detail));
        });
      /**
       * A suggestion from a device that was revoked or has expired is withdrawn, never approved:
       * the owner revoked that device to stop what it could still do. Once approval has claimed
       * the row it is `accepting`, which the revocation sweep leaves alone (it may be mid-start),
       * so a claimed check first returns the row to `pending` and then withdraws it.
       */
      const requireLiveSubmitter = (
        record: ThreadProposals.ThreadProposalRecord,
        options?: { readonly claimed?: boolean },
      ) =>
        sessions.isLive(AuthSessionId.make(record.submittedBySessionId)).pipe(
          Effect.orElseSucceed(() => false),
          Effect.flatMap((live) =>
            live
              ? Effect.void
              : (options?.claimed === true
                  ? threadProposals.revertClaim(record.proposalId)
                  : Effect.void
                ).pipe(
                  Effect.andThen(threadProposals.withdrawForSession(record.submittedBySessionId)),
                  Effect.andThen(
                    Effect.fail(
                      proposalError(
                        "submitter_revoked",
                        "The device that suggested this was revoked, so the suggestion was withdrawn.",
                      ),
                    ),
                  ),
                ),
          ),
        );
      const acceptProposal = (
        record: ThreadProposals.ThreadProposalRecord,
        input: ThreadProposalResolveInput,
      ) =>
        Effect.gen(function* () {
          yield* requireLiveSubmitter(record);
          // The text was checked when it was stored; the rules may have grown since.
          const validation = validateProposalText(record.text);
          if (!validation.ok) {
            return yield* proposalError(
              "invalid_text",
              "The suggestion text is not allowed.",
              validation.reason,
            );
          }
          const state = yield* loadProposalThread(proposalReaders, record.threadId);
          if (
            state.thread.runtimeMode !== input.expectedRuntimeMode ||
            state.thread.interactionMode !== input.expectedInteractionMode
          ) {
            return yield* proposalError(
              "mode_changed",
              "The thread's access or interaction mode changed since it was shown. Review it again.",
            );
          }
          const createdAt = yield* nowIso;
          if (yield* isProposalThreadBusy(proposalReaders, state, createdAt)) {
            return yield* proposalError(
              "thread_busy",
              "The thread is busy. Approve the suggestion when it is idle.",
            );
          }
          // The message id is the proposal's, so a second start finds the message and the decider
          // refuses it; the command id is new for every attempt, because the engine refuses a
          // command id it once rejected for good and this proposal may be approved again later.
          const messageId = proposalMessageId(record.proposalId);
          const attemptId = yield* crypto.randomUUIDv4;
          const clientCommand: ClientOrchestrationCommand = {
            type: "thread.turn.start",
            commandId: proposalCommandId(record.proposalId, attemptId),
            threadId: record.threadId,
            message: { messageId, role: "user", text: record.text, attachments: [] },
            runtimeMode: state.thread.runtimeMode,
            interactionMode: state.thread.interactionMode,
            createdAt,
          };
          // The same ceiling and workspace checks `dispatchCommand` applies to this session.
          const command = yield* enforceCommandCeiling(
            clientCommand,
            {
              runtimeModeCeiling,
              hasTerminalScope: currentSession.scopes.includes(AuthTerminalOperateScope),
            },
            ceilingQueries,
          ).pipe(
            Effect.tap(requireCommandWorkspacesWithinCeiling),
            Effect.catchTag("RuntimeModeCeilingError", (error) =>
              Effect.fail(proposalError("ceiling", error.message)),
            ),
          );
          return yield* Effect.uninterruptible(
            Effect.gen(function* () {
              if (
                !(yield* threadProposals.claim({
                  proposalId: record.proposalId,
                  threadId: record.threadId,
                }))
              ) {
                return yield* proposalError(
                  "already_resolved",
                  "The suggestion was already decided.",
                );
              }
              // A device revoked between the first check and the claim must not start a turn.
              // A revocation after this point, while the turn start is being dispatched, cannot
              // be undone: the dispatch is not interruptible and may already have committed.
              yield* requireLiveSubmitter(record, { claimed: true });
              const dispatched = yield* normalizeDispatchCommand(command).pipe(
                Effect.flatMap(dispatchNormalizedCommand),
                Effect.result,
              );
              const started =
                dispatched._tag === "Success" ||
                dispatchFailedWith(dispatched.failure, PROPOSAL_ALREADY_STARTED_DETAIL) ||
                // An ambiguous failure may still have committed the message.
                (yield* projectionSnapshotQuery
                  .getTurnStartMessage({ threadId: record.threadId, messageId })
                  .pipe(
                    Effect.map(Option.isSome),
                    Effect.orElseSucceed(() => false),
                  ));
              if (!started) {
                yield* threadProposals.revertClaim(record.proposalId);
                const failure = dispatched._tag === "Failure" ? dispatched.failure : undefined;
                if (dispatchFailedWith(failure, THREAD_MESSAGE_BUSY_DETAIL)) {
                  return yield* proposalError(
                    "thread_busy",
                    "The thread is busy. Approve the suggestion when it is idle.",
                  );
                }
                if (dispatchFailedWith(failure, PROPOSAL_MODE_CHANGED_DETAIL)) {
                  return yield* proposalError(
                    "mode_changed",
                    "The thread's access or interaction mode changed since it was shown. Review it again.",
                  );
                }
                return yield* proposalError("dispatch_failed", "The turn could not be started.");
              }
              yield* threadProposals.finishAccept({
                proposalId: record.proposalId,
                resolvedBySessionId: currentSessionId,
                messageId,
              });
              yield* recordClientCommandAnalytics(command as OrchestrationCommand);
              const finished = yield* threadProposals.get(record.proposalId);
              return yield* Option.match(finished, {
                onNone: () => Effect.fail(proposalError("not_found", "The suggestion is gone.")),
                onSome: (row) => Effect.succeed(toProposalView(row)),
              });
            }),
          );
        });

      /**
       * Approving an assistant card starts the wake-up turn an automatic wake would have started,
       * with the same fixed text and message id prefix, so that turn cannot send errands or
       * relay messages. The assistant's reply is not in it: the agent reads it through the inbox
       * tool. The thread's own mode applies, so the approving session's ceiling is checked
       * exactly as for a device suggestion.
       */
      const acceptAssistantProposal = (
        record: ThreadProposals.ThreadProposalRecord,
        input: ThreadProposalResolveInput,
      ) =>
        Effect.gen(function* () {
          const exchangeId = record.exchangeId;
          const unavailable = (message: string) =>
            (exchangeId === null
              ? Effect.void
              : threadProposals.withdrawAssistant(exchangeId).pipe(Effect.asVoid)
            ).pipe(Effect.andThen(Effect.fail(proposalError("assistant_unavailable", message))));
          if (exchangeId === null) {
            return yield* unavailable("The assistant's reply is no longer available.");
          }
          // The exchange stands in for the proposing device: it must still be waiting for this
          // thread, with a reply nobody has read or settled.
          const exchange = yield* assistantInbox.repository.load(exchangeId);
          if (
            exchange === undefined ||
            exchange.thread_id !== record.threadId ||
            exchange.room_delivery_id !== null ||
            exchange.status !== "replied" ||
            exchange.error !== null ||
            exchange.last_reply_n <= Math.max(exchange.delivered_n, exchange.woken_n)
          ) {
            return yield* unavailable("The assistant's reply is no longer available.");
          }
          // The approval is for the reply the person saw. A newer reply moves the card (below) and
          // needs a fresh look; the exchange stays waiting either way.
          const replyN = record.replyN;
          if (
            replyN === null ||
            input.expectedReplyN === undefined ||
            input.expectedReplyN !== replyN ||
            exchange.last_reply_n !== replyN
          ) {
            if (exchange.last_reply_n > (replyN ?? 0)) {
              yield* threadProposals.offerAssistant({
                threadId: record.threadId,
                exchangeId,
                accountKey: exchange.account_key,
                replyN: exchange.last_reply_n,
                accountLabel: record.submittedByLabel,
              });
            }
            return yield* proposalError(
              "reply_changed",
              "A newer assistant reply arrived. Check the assistant inbox again, then approve.",
            );
          }
          // An earlier wake-up attempt that is not yet settled may still land.
          if (exchange.wake_message_id !== null && exchange.wake_reply_n > exchange.woken_n) {
            return yield* proposalError(
              "unavailable",
              "The reply is being handled. Try again in a moment.",
            );
          }
          const state = yield* loadProposalThread(proposalReaders, record.threadId, {
            ignoreLiveExchange: true,
          }).pipe(
            Effect.catchIf(
              (error) => error.reason === "thread_unavailable",
              (error) => threadProposals.withdrawAssistant(exchangeId).pipe(Effect.andThen(error)),
            ),
          );
          if (
            state.thread.runtimeMode !== input.expectedRuntimeMode ||
            state.thread.interactionMode !== input.expectedInteractionMode
          ) {
            return yield* proposalError(
              "mode_changed",
              "The thread's access or interaction mode changed since it was shown. Review it again.",
            );
          }
          const createdAt = yield* nowIso;
          if (yield* isProposalThreadBusy(proposalReaders, state, createdAt)) {
            return yield* proposalError(
              "thread_busy",
              "The thread is busy. Approve the reply when it is idle.",
            );
          }
          const attempt = exchange.wake_attempt + 1;
          const messageId = MessageId.make(
            `${ASSISTANT_WAKE_MESSAGE_PREFIX}${exchangeId}:${attempt}`,
          );
          const clientCommand: ClientOrchestrationCommand = {
            type: "thread.turn.start",
            commandId: approvedWakeCommandId(messageId),
            threadId: record.threadId,
            message: {
              messageId,
              role: "user",
              text: wakePrompt(exchangeId),
              attachments: [],
            },
            runtimeMode: state.thread.runtimeMode,
            interactionMode: state.thread.interactionMode,
            createdAt,
          };
          const command = yield* enforceCommandCeiling(
            clientCommand,
            {
              runtimeModeCeiling,
              hasTerminalScope: currentSession.scopes.includes(AuthTerminalOperateScope),
            },
            ceilingQueries,
          ).pipe(
            Effect.tap(requireCommandWorkspacesWithinCeiling),
            Effect.catchTag("RuntimeModeCeilingError", (error) =>
              Effect.fail(proposalError("ceiling", error.message)),
            ),
          );
          return yield* Effect.uninterruptible(
            Effect.gen(function* () {
              if (
                !(yield* threadProposals.claim({
                  proposalId: record.proposalId,
                  threadId: record.threadId,
                }))
              ) {
                return yield* proposalError(
                  "already_resolved",
                  "The suggestion was already decided.",
                );
              }
              // The conditional update is the second "once": an automatic wake-up or another
              // approval that recorded an attempt first leaves this one with nothing to start.
              const recorded = yield* assistantInbox.repository.recordWakeAttempt(
                exchangeId,
                attempt,
                messageId,
                replyN,
              );
              if (recorded === undefined) {
                yield* threadProposals.revertClaim(record.proposalId);
                return yield* proposalError(
                  "assistant_unavailable",
                  "The assistant's reply changed or was already handled. Review it again.",
                );
              }
              // The wake-up is the server's own turn; it skips the client normalizer, which keeps
              // this namespace for the server.
              const dispatched = yield* dispatchNormalizedCommand(
                command as OrchestrationCommand,
              ).pipe(Effect.result);
              // An ambiguous failure may still have committed the turn. The event log, not the
              // projection (which can lag), says so; if it cannot be read the turn may have
              // started, so the card is not put back to be approved twice.
              const started =
                dispatched._tag === "Success" ||
                (yield* assistantInbox.repository
                  .wakeWasAccepted(record.threadId, approvedWakeCommandId(messageId))
                  .pipe(Effect.orElseSucceed(() => true)));
              if (!started) {
                yield* threadProposals.revertClaim(record.proposalId);
                yield* assistantInbox.repository.clearBusyWakeAttempt(exchangeId, messageId);
                const failure = dispatched._tag === "Failure" ? dispatched.failure : undefined;
                if (dispatchFailedWith(failure, THREAD_MESSAGE_BUSY_DETAIL)) {
                  return yield* proposalError(
                    "thread_busy",
                    "The thread is busy. Approve the reply when it is idle.",
                  );
                }
                return yield* proposalError("dispatch_failed", "The turn could not be started.");
              }
              // Settled by reply number: the reactor may have cleared the attempt meanwhile, and the
              // reply must not be woken a second time.
              yield* assistantInbox.repository.settleWake(exchangeId, replyN);
              yield* threadProposals.finishAccept({
                proposalId: record.proposalId,
                resolvedBySessionId: currentSessionId,
                messageId,
              });
              yield* recordClientCommandAnalytics(command as OrchestrationCommand);
              const finished = yield* threadProposals.get(record.proposalId);
              return yield* Option.match(finished, {
                onNone: () => Effect.fail(proposalError("not_found", "The suggestion is gone.")),
                onSome: (row) => Effect.succeed(toProposalView(row)),
              });
            }),
          );
        });

      const handlers = WsRpcGroup.of({
        [ORCHESTRATION_WS_METHODS.dispatchCommand]: (clientCommand) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.dispatchCommand,
            // Lowers the modes the command sets and refuses to move an agent above the
            // ceiling. It runs before anything else so no sub-command is derived from the
            // original, and outside the error mapping below so the refusal keeps its type.
            rejectReservedProposalIds(clientCommand).pipe(
              Effect.andThen(
                enforceCommandCeiling(
                  clientCommand,
                  {
                    runtimeModeCeiling,
                    hasTerminalScope: currentSession.scopes.includes(AuthTerminalOperateScope),
                  },
                  ceilingQueries,
                ),
              ),
              Effect.tap(requireCommandWorkspacesWithinCeiling),
              Effect.flatMap((command) =>
                Effect.gen(function* () {
                  yield* ProjectCloneTracker.rejectCommandsDuringClone(
                    projectCloneTracker,
                    command,
                  );
                  const normalizedCommand = yield* normalizeDispatchCommand(command);
                  // Archive removes the thread from the client, so this transport
                  // closes its session and terminals after the command lands.
                  // Settlement cleanup is driven by thread.settled events in the
                  // provider reactor, including settlements that have no client.
                  const archiveCommand =
                    normalizedCommand.type === "thread.archive" ? normalizedCommand : undefined;
                  // Best-effort on purpose: the user's archive must not
                  // fail because this cleanup read blipped, so a failed read
                  // logs and skips the stop instead of propagating.
                  const shouldStopSessionAfterCommand = archiveCommand
                    ? yield* projectionSnapshotQuery
                        .getThreadShellById(archiveCommand.threadId)
                        .pipe(
                          Effect.map(
                            Option.match({
                              onNone: () => false,
                              onSome: (thread) =>
                                thread.session !== null && thread.session.status !== "stopped",
                            }),
                          ),
                          Effect.catchCause((cause) =>
                            Effect.logWarning(
                              "failed to read thread session state before session-stop check",
                              { threadId: archiveCommand.threadId, cause },
                            ).pipe(Effect.as(false)),
                          ),
                        )
                    : false;
                  const result = yield* dispatchNormalizedCommand(normalizedCommand).pipe(
                    Effect.tapError(() =>
                      cleanupFailedUploadedAttachments(command, normalizedCommand),
                    ),
                  );
                  yield* recordClientCommandAnalytics(normalizedCommand);
                  yield* ProjectCloneTracker.discardCloneForDeletedProject(
                    projectCloneTracker,
                    normalizedCommand,
                  );
                  if (archiveCommand) {
                    if (shouldStopSessionAfterCommand) {
                      yield* Effect.gen(function* () {
                        const stopCommand = yield* normalizeDispatchCommand({
                          type: "thread.session.stop",
                          commandId: CommandId.make(
                            `session-stop-for-archive:${archiveCommand.commandId}`,
                          ),
                          threadId: archiveCommand.threadId,
                          createdAt: yield* nowIso,
                        });

                        yield* dispatchNormalizedCommand(stopCommand);
                      }).pipe(
                        Effect.catchCause((cause) =>
                          Effect.logWarning("failed to stop provider session during archive", {
                            threadId: archiveCommand.threadId,
                            cause,
                          }),
                        ),
                      );
                    }

                    // Archive removes the thread from view, so its user-opened
                    // terminal panes close with it.
                    yield* terminalManager.close({ threadId: archiveCommand.threadId }).pipe(
                      Effect.catch((error) =>
                        Effect.logWarning("failed to close thread terminals after archive", {
                          threadId: archiveCommand.threadId,
                          error: error.message,
                        }),
                      ),
                    );
                  }
                  return result;
                }).pipe(
                  Effect.mapError((cause) =>
                    isOrchestrationDispatchCommandError(cause)
                      ? cause
                      : new OrchestrationDispatchCommandError({
                          message: "Failed to dispatch orchestration command",
                          cause,
                        }),
                  ),
                ),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getWorkflowScript]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getWorkflowScript,
            Effect.gen(function* () {
              if (workspaceOnly) {
                const thread = yield* projectionSnapshotQuery
                  .getThreadDetailById(input.threadId, {
                    activityKinds: [
                      "task.started",
                      "task.progress",
                      "task.updated",
                      "task.completed",
                    ],
                  })
                  .pipe(
                    Effect.mapError(() =>
                      workspaceVerificationError("Failed to verify the workflow script's thread."),
                    ),
                  );
                if (
                  Option.isNone(thread) ||
                  !thread.value.activities.some(
                    ({ payload }) =>
                      hasWorkflowScriptPath(payload) &&
                      payload.runHandles.scriptPath === input.scriptPath,
                  )
                ) {
                  return yield* authorizationError(AuthOrchestrationOperateScope);
                }
              }
              return yield* readWorkflowScript({ scriptPath: input.scriptPath });
            }),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getTurnDiff]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getTurnDiff,
            checkpointDiffQuery.getTurnDiff(input, reviewReadOptions).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetTurnDiffError({
                    message: "Failed to load turn diff",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getFullThreadDiff]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getFullThreadDiff,
            checkpointDiffQuery.getFullThreadDiff(input, reviewReadOptions).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetFullThreadDiffError({
                    message: "Failed to load full thread diff",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.searchThreads]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.searchThreads,
            projectionSnapshotQuery.searchThreads(input).pipe(
              Effect.mapError(
                (cause) =>
                  new OrchestrationSearchThreadsError({
                    message: "Failed to search threads",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getThreadHandoffSeed]: (input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getThreadHandoffSeed,
            Effect.gen(function* () {
              const thread = yield* projectionSnapshotQuery.getThreadDetailById(input.threadId, {
                activityKinds: ["turn.plan.updated"],
              });
              if (Option.isNone(thread)) {
                return yield* new OrchestrationGetThreadHandoffSeedError({
                  message: "Thread not found",
                });
              }
              const settings = yield* serverSettings.getSettings;
              return {
                seed: buildThreadHandoffSeed({
                  thread: thread.value,
                  goalText: settings.threadGoals[input.threadId]?.text ?? null,
                }),
              };
            }).pipe(
              Effect.mapError((cause) =>
                isThreadHandoffSeedError(cause)
                  ? cause
                  : new OrchestrationGetThreadHandoffSeedError({
                      message: "Failed to build handoff seed",
                      cause,
                    }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.subscribeShell]: (input) =>
          observeRpcStreamEffect(
            ORCHESTRATION_WS_METHODS.subscribeShell,
            Effect.gen(function* () {
              // Coalesce the live shell stream per aggregate over a small window
              // so bursts of high-frequency events (streaming message deltas,
              // activity appends) collapse into a single shell refetch and never
              // serialize a brand-new thread's `thread.created` behind hundreds
              // of per-event DB reads. See coalesceShellStream. The coalescers
              // keep per-subscription state (when each thread was last pushed).
              const { coalesceShellStream, coalesceShellLiveInputs } =
                makeShellStreamCoalescers(projectionSnapshotQuery);
              // Attach live delivery into a scope-bound buffer BEFORE loading any
              // snapshot or draining catch-up, otherwise an event published while
              // the snapshot query is in flight is lost (it is past the snapshot's
              // sequence but the live subscription is not attached yet). Every
              // path below emits from this same buffered live tail. Overlapping
              // events are deduped by sequence on the client.
              const liveBudget = yield* makeLiveStreamBudget();
              const liveBuffer = yield* Queue.unbounded<
                RetainedLiveItem<ShellLiveInput>,
                OrchestrationGetSnapshotError
              >();
              let liveBufferClosed = false;
              const closeLiveBuffer = (error?: OrchestrationGetSnapshotError) =>
                Effect.gen(function* () {
                  if (liveBufferClosed) {
                    return;
                  }
                  liveBufferClosed = true;
                  liveBudget.release(yield* Queue.clear(liveBuffer).pipe(Effect.orDie));
                  if (error) {
                    yield* Queue.fail(liveBuffer, error);
                  }
                  yield* Queue.shutdown(liveBuffer);
                });
              yield* Effect.addFinalizer(() => closeLiveBuffer());
              yield* liveBudget.failed.pipe(
                Effect.catchTags({ OrchestrationGetSnapshotError: closeLiveBuffer }),
                Effect.forkScoped,
              );
              yield* Effect.forkScoped(
                orchestrationEngine.streamDomainEvents.pipe(
                  Stream.map(toShellEvent),
                  Stream.runForEach((event) =>
                    liveBudget.retain({ kind: "event" as const, event }, event).pipe(
                      Effect.flatMap((item) => Queue.offer(liveBuffer, item)),
                      Effect.uninterruptible,
                    ),
                  ),
                  // Stop the PubSub consumer even if RPC delivery is waiting
                  // for an ACK and never pulls the failed buffer again.
                  Effect.raceFirst(liveBudget.failed),
                  Effect.catchTags({ OrchestrationGetSnapshotError: () => Effect.void }),
                ),
                { startImmediately: true },
              );
              const coalesceRetainedInputs = (
                items: ReadonlyArray<RetainedLiveItem<ShellLiveInput>>,
              ) =>
                coalesceShellLiveInputs(items.map((item) => item.value)).pipe(
                  Effect.flatMap((output) => liveBudget.replace(items, output)),
                );
              const bufferedLiveStream = Stream.fromQueue(liveBuffer).pipe(
                Stream.groupedWithin(SHELL_COALESCE_MAX_CHUNK, SHELL_COALESCE_WINDOW),
                Stream.mapEffect(coalesceRetainedInputs),
                Stream.flatMap((items) => Stream.fromIterable(items)),
              );

              const loadSnapshot = projectionSnapshotQuery.getShellSnapshot().pipe(
                Effect.tapError((cause) =>
                  Effect.logError("orchestration shell snapshot load failed", { cause }),
                ),
                Effect.mapError(
                  (cause) =>
                    new OrchestrationGetSnapshotError({
                      message: "Failed to load orchestration shell snapshot",
                      cause,
                    }),
                ),
              );

              // Offer the completion marker into the same queue as live events.
              // Anything buffered while snapshot/replay work was in flight is
              // therefore delivered before the client is told it is synchronized.
              const synchronizedThenLive = liveBudget.deliver(
                input.requestCompletionMarker === true
                  ? Stream.concat(
                      Stream.fromEffect(
                        liveBudget.retain({ kind: "synchronized" as const }).pipe(
                          Effect.flatMap((item) => Queue.offer(liveBuffer, item)),
                          Effect.uninterruptible,
                          Effect.andThen(Queue.takeAll(liveBuffer)),
                          Effect.flatMap(coalesceRetainedInputs),
                        ),
                      ).pipe(Stream.flatMap((items) => Stream.fromIterable(items))),
                      bufferedLiveStream,
                    )
                  : bufferedLiveStream,
              );

              // When the client already holds a shell snapshot (cached, or loaded
              // over HTTP) it passes that snapshot's sequence, and we resume by
              // replaying shell events after it instead of re-sending the whole
              // projects/threads list over the socket. If the client is too far
              // behind, we fall back to a fresh snapshot instead of an unbounded
              // replay (see below).
              if (input.afterSequence !== undefined) {
                const afterSequence = input.afterSequence;
                const headSequence = yield* orchestrationEngine.latestSequence;
                const replayGap = headSequence - afterSequence;
                // Gap too large: replaying every intervening event (each a shell
                // refetch) is far more expensive than a single O(active-threads)
                // snapshot. A cursor ahead of this engine's authoritative state
                // is also invalid, so reset it with a snapshot. Send the snapshot
                // followed by the buffered live tail, exactly as the
                // no-afterSequence path does.
                if (
                  !(yield* canReplayPersistedRange(
                    afterSequence,
                    headSequence,
                    SHELL_RESUME_MAX_GAP,
                  ))
                ) {
                  const snapshot = yield* loadSnapshot;
                  return Stream.concat(
                    Stream.make({ kind: "snapshot" as const, snapshot }),
                    synchronizedThenLive,
                  );
                }
                const catchUpStream = coalesceShellStream(
                  // Replay only through the head captured above. Newer events
                  // are already covered by the live subscription, so this bound
                  // cannot chase a moving event-store head or grow the live
                  // buffer indefinitely while waiting for an empty page.
                  orchestrationEngine.readEvents(afterSequence, replayGap),
                ).pipe(
                  Stream.mapError(
                    (cause) =>
                      new OrchestrationGetSnapshotError({
                        message: "Failed to replay orchestration shell events",
                        cause,
                      }),
                  ),
                );
                return Stream.concat(catchUpStream, synchronizedThenLive);
              }

              const snapshot = yield* loadSnapshot;
              return Stream.concat(
                Stream.make({
                  kind: "snapshot" as const,
                  snapshot,
                }),
                synchronizedThenLive,
              );
            }),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.getArchivedShellSnapshot]: (_input) =>
          observeRpcEffect(
            ORCHESTRATION_WS_METHODS.getArchivedShellSnapshot,
            projectionSnapshotQuery.getArchivedShellSnapshot().pipe(
              Effect.tapError((cause) =>
                Effect.logError("orchestration archived shell snapshot load failed", { cause }),
              ),
              Effect.mapError(
                (cause) =>
                  new OrchestrationGetSnapshotError({
                    message: "Failed to load archived orchestration shell snapshot",
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [ORCHESTRATION_WS_METHODS.subscribeThread]: (input) =>
          observeRpcStreamEffect(
            ORCHESTRATION_WS_METHODS.subscribeThread,
            Effect.gen(function* () {
              const isThisThreadDetailEvent = (event: OrchestrationEvent) =>
                event.aggregateKind === "thread" &&
                event.aggregateId === input.threadId &&
                isThreadDetailEvent(event) &&
                (event.type !== "thread.deleted" || input.threadDeletion === true);

              const liveStream = orchestrationEngine.streamDomainEvents.pipe(
                Stream.filter(isThisThreadDetailEvent),
                Stream.map((event) => ({
                  kind: "event" as const,
                  event: projectActivityEvent(event, input.reasoningMessages === true),
                })),
              );

              // Attach live delivery before reading either replay or snapshot state.
              // Otherwise an event published while the snapshot is loading is lost.
              const liveBuffer = yield* makeThreadLiveEventCoalescer();
              yield* Effect.forkScoped(
                liveStream.pipe(
                  Stream.runForEachArray(liveBuffer.offerAll),
                  Effect.raceFirst(liveBuffer.failed),
                  Effect.catchTags({ OrchestrationGetSnapshotError: () => Effect.void }),
                ),
                { startImmediately: true },
              );
              const bufferedLiveStream = liveBuffer.stream;
              let replayOnMissingSnapshot: typeof bufferedLiveStream | undefined;

              // When the client already loaded the snapshot over HTTP it passes
              // that snapshot's sequence, and we resume the live subscription by
              // replaying persisted events after it instead of re-sending the
              // (potentially multi-KB) snapshot frame over the socket.
              //
              // The live PubSub subscription must be attached *before* draining
              // the catch-up replay, otherwise events published during the replay
              // window are dropped (they are past the persisted tail the replay
              // read, but the live stream is not yet subscribed). So fork the
              // live stream into a buffer bound to this stream's scope, then emit
              // catch-up followed by the buffered/ongoing live events. Overlapping
              // events are deduped by sequence on the client.
              //
              // Measure only this thread's rows. Global sequence gaps can
              // contain unrelated or pruned streams. Keep an explicit upper
              // bound so events after the captured head stay in the live tail.
              if (input.afterSequence !== undefined) {
                const afterSequence = input.afterSequence;
                const headSequence = yield* orchestrationEngine.latestSequence;
                const range = {
                  threadId: input.threadId,
                  fromSequenceExclusive: afterSequence,
                  toSequenceInclusive: headSequence,
                };
                const replayStats =
                  afterSequence > headSequence
                    ? null
                    : yield* orchestrationEngine
                        .getThreadReplayStats({
                          ...range,
                          maxEvents: THREAD_RESUME_MAX_EVENTS,
                        })
                        .pipe(
                          Effect.mapError(
                            (cause) =>
                              new OrchestrationGetSnapshotError({
                                message: `Failed to measure thread ${input.threadId} replay range`,
                                cause,
                              }),
                          ),
                        );
                if (
                  replayStats !== null &&
                  replayStats.eventCount <= THREAD_RESUME_MAX_EVENTS &&
                  replayStats.payloadBytes <= ORCHESTRATION_REPLAY_PAYLOAD_BUDGET_BYTES
                ) {
                  const catchUpStream = orchestrationEngine
                    .readThreadEvents({ ...range, limit: THREAD_RESUME_MAX_EVENTS })
                    .pipe(
                      Stream.filter(isThisThreadDetailEvent),
                      Stream.map((event) => ({
                        kind: "event" as const,
                        event: projectActivityEvent(event, input.reasoningMessages === true),
                      })),
                      Stream.mapError(
                        (cause) =>
                          new OrchestrationGetSnapshotError({
                            message: `Failed to replay thread ${input.threadId} events`,
                            cause,
                          }),
                      ),
                    );
                  const afterCatchUp =
                    input.requestCompletionMarker === true
                      ? Stream.unwrap(
                          readLegacyCrewMember(sql, input.threadId).pipe(
                            Effect.mapError(
                              (cause) =>
                                new OrchestrationGetSnapshotError({
                                  message: `Failed to read thread ${input.threadId} crew membership`,
                                  cause,
                                }),
                            ),
                            Effect.flatMap((legacyCrewMember) =>
                              liveBuffer.offer({
                                kind: "synchronized",
                                ...(legacyCrewMember ? { createdAsCrewMember: true } : {}),
                              }),
                            ),
                            Effect.as(bufferedLiveStream),
                          ),
                        )
                      : bufferedLiveStream;
                  const replay = Stream.concat(catchUpStream, afterCatchUp);
                  if (!replayStats.hasCreateEvent) {
                    return replay;
                  }
                  replayOnMissingSnapshot = replay;
                }
                // A recreated thread needs a fresh snapshot if it still exists.
                // Oversized replays and invalid cursors also use the snapshot path.
              }

              const snapshot = yield* projectionSnapshotQuery
                .getThreadDetailSnapshot(
                  input.threadId,
                  // Windowing the fallback snapshot is opt-in per subscription:
                  // clients that don't send turnLimit (including all
                  // pre-pagination clients) get the full thread, since they
                  // have no way to load older pages.
                  input.turnLimit === undefined ? undefined : { turnLimit: input.turnLimit },
                )
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new OrchestrationGetSnapshotError({
                        message: `Failed to load thread ${input.threadId}`,
                        cause,
                      }),
                  ),
                );

              if (Option.isNone(snapshot)) {
                // The recreated thread can already be deleted. Preserve the
                // bounded replay and shell removal instead of retrying a
                // snapshot that cannot exist. Oversized ranges still fail.
                if (replayOnMissingSnapshot !== undefined) {
                  return replayOnMissingSnapshot;
                }
                return yield* new OrchestrationGetSnapshotError({
                  message: `Thread ${input.threadId} was not found`,
                  cause: input.threadId,
                });
              }

              const afterSnapshot =
                input.requestCompletionMarker === true
                  ? Stream.unwrap(
                      liveBuffer
                        .offer({ kind: "synchronized" as const })
                        .pipe(Effect.as(bufferedLiveStream)),
                    )
                  : bufferedLiveStream;
              return Stream.concat(
                Stream.make({
                  kind: "snapshot" as const,
                  snapshot: projectThreadDetailSnapshot(
                    snapshot.value,
                    input.reasoningMessages === true,
                  ),
                }),
                afterSnapshot,
              );
            }),
            { "rpc.aggregate": "orchestration" },
          ),
        [WS_METHODS.serverProbe]: (_input) =>
          observeRpcEffect(WS_METHODS.serverProbe, Effect.succeed({}), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverGetConfig]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverGetConfig,
            loadServerConfig({ usageLimitsCommand: false }),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverRefreshProviders]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverRefreshProviders,
            Effect.gen(function* () {
              // A provider probe runs in the named directory.
              if (input.cwd !== undefined) yield* requireRegisteredWorkspaceForWork(input.cwd);
              // Only explicit catalog refreshes bypass T3's caches. Workspace
              // discovery and background status checks retain their timers.
              if (input.refreshModels) {
                yield* modelManifest.forceRefresh;
                const instances = yield* providerInstances.listInstances;
                yield* Effect.forEach(
                  instances.filter(
                    (instance) =>
                      input.instanceId === undefined || input.instanceId === instance.instanceId,
                  ),
                  (instance) =>
                    Effect.gen(function* () {
                      yield* instance.invalidateCaches ?? Effect.void;
                      const maintenance = yield* instance.snapshot.resolveMaintenance({
                        fresh: true,
                      });
                      if (maintenance.packageName)
                        providerVersionCache.delete(maintenance.packageName);
                    }),
                  { concurrency: "unbounded", discard: true },
                );
              }
              // An untargeted refresh is "re-read everything's status", which
              // includes quota from configured usage-limit sources. Awaited,
              // not forked: the RPC scope closes on return and would
              // interrupt a fork before the hub answered.
              if (input.instanceId === undefined) {
                yield* usageLimitSources.refresh;
              }
              let providers = yield* input.cwd !== undefined && input.instanceId !== undefined
                ? providerRegistry.refreshWorkspaceSnapshot({
                    instanceId: input.instanceId,
                    cwd: input.cwd,
                  })
                : input.instanceId !== undefined
                  ? providerRegistry.refreshInstance(input.instanceId)
                  : providerRegistry.refresh();
              if (input.refreshModels) {
                const instances = yield* providerInstances.listInstances;
                for (const instance of instances) {
                  if (
                    !instance.refreshModels ||
                    (input.instanceId !== undefined && input.instanceId !== instance.instanceId) ||
                    !providers.some(
                      (provider) =>
                        provider.instanceId === instance.instanceId &&
                        provider.enabled &&
                        provider.installed,
                    )
                  )
                    continue;
                  yield* instance.refreshModels().pipe(
                    Effect.mapError(
                      (error) =>
                        new ProviderSetupError({
                          instanceId: instance.instanceId,
                          operation: "refresh-models",
                          detail: error.detail,
                        }),
                    ),
                  );
                  providers = yield* providerRegistry.refreshInstance(instance.instanceId);
                }
              }
              return { providers };
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.threadSideQuestion]: (input) =>
          observeRpcEffect(
            WS_METHODS.threadSideQuestion,
            answerSideQuestion(input, {
              getThreadDetailSnapshot: projectionSnapshotQuery.getThreadDetailSnapshot,
              getMemoryEchoState: (threadId) => lookupMemoryEchoThreadState(sql, threadId),
              generateSideAnswer: textGeneration.generateSideAnswer,
            }),
          ),
        [WS_METHODS.providerContextBreakdown]: ({ threadId }) =>
          observeRpcEffect(
            WS_METHODS.providerContextBreakdown,
            providerService.getContextBreakdown?.(threadId) ??
              Effect.succeed({ status: "unavailable" } as const),
            { "rpc.aggregate": "provider" },
          ),
        [WS_METHODS.providerUploadFeedback]: (input) =>
          observeRpcEffect(
            WS_METHODS.providerUploadFeedback,
            providerService.uploadFeedback(input).pipe(
              Effect.mapError(
                (cause) =>
                  new ProviderUploadFeedbackError({
                    threadId: input.threadId,
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "provider" },
          ),
        [WS_METHODS.serverUpdateProvider]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverUpdateProvider,
            providerMaintenanceRunner.updateProvider(input),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.providerConsumeResetCredit]: (input) =>
          observeRpcEffect(
            WS_METHODS.providerConsumeResetCredit,
            Effect.gen(function* () {
              if ("sourceId" in input) return yield* usageLimitSources.consumeResetCredit(input);
              const instance = yield* providerInstances.getInstance(input.instanceId);
              // A disabled instance must not spend anything on its account.
              if (instance === undefined || !instance.enabled) {
                return yield* new ProviderSetupError({
                  instanceId: input.instanceId,
                  operation: "consume-reset-credit",
                  detail: instance ? "This provider is disabled." : "Provider instance not found.",
                });
              }
              if (instance.consumeResetCredit === undefined) {
                return yield* new ProviderSetupError({
                  instanceId: input.instanceId,
                  operation: "consume-reset-credit",
                  detail: "This provider does not bank reset credits.",
                });
              }
              const outcome = yield* instance.consumeResetCredit().pipe(
                Effect.mapError(
                  (error) =>
                    new ProviderSetupError({
                      instanceId: input.instanceId,
                      operation: "consume-reset-credit",
                      detail: error.detail,
                      cause: error,
                    }),
                ),
              );
              return { outcome };
            }),
            { "rpc.aggregate": "provider" },
          ),
        [WS_METHODS.providerAuthStart]: (input) =>
          observeRpcEffect(
            WS_METHODS.providerAuthStart,
            providerAuth.start(input, currentSessionId),
            { "rpc.aggregate": "provider" },
          ),
        [WS_METHODS.providerAuthRespond]: (input) =>
          observeRpcEffect(
            WS_METHODS.providerAuthRespond,
            providerAuth.respond(input, currentSessionId),
            {
              "rpc.aggregate": "provider",
              instanceId: input.instanceId,
            },
          ),
        [WS_METHODS.providerAuthComplete]: (input) =>
          observeRpcEffect(
            WS_METHODS.providerAuthComplete,
            providerAuth.complete(input, currentSessionId),
            { "rpc.aggregate": "provider" },
          ),
        [WS_METHODS.chatGptReconnectProfile]: (input) =>
          observeRpcEffect(
            WS_METHODS.chatGptReconnectProfile,
            providerAuth.reconnectProfile(input),
            { "rpc.aggregate": "provider" },
          ),
        [WS_METHODS.chatGptImportProfile]: (input) =>
          observeRpcEffect(WS_METHODS.chatGptImportProfile, providerAuth.importProfile(input), {
            "rpc.aggregate": "provider",
          }),
        [WS_METHODS.chatGptHandoffSubscribe]: (input) =>
          observeRpcStream(
            WS_METHODS.chatGptHandoffSubscribe,
            subscribeChatGptHandoff(input, currentSessionId),
            { "rpc.aggregate": "provider" },
          ),
        [WS_METHODS.codexAuthCallbackSubscribe]: (input) =>
          observeRpcStream(
            WS_METHODS.codexAuthCallbackSubscribe,
            subscribeCodexAuthCallback(input),
            {
              "rpc.aggregate": "provider",
            },
          ),
        [WS_METHODS.providerAuthCancel]: (input) =>
          observeRpcEffect(
            WS_METHODS.providerAuthCancel,
            providerAuth.cancel(input, currentSessionId),
            { "rpc.aggregate": "provider" },
          ),
        [WS_METHODS.providerAuthLogout]: (input) =>
          observeRpcEffect(WS_METHODS.providerAuthLogout, providerAuth.logout(input), {
            "rpc.aggregate": "provider",
          }),
        [WS_METHODS.providerAuthSubscribe]: (input) =>
          observeRpcStream(
            WS_METHODS.providerAuthSubscribe,
            providerAuth.subscribe(input, currentSessionId),
            { "rpc.aggregate": "provider" },
          ),
        [WS_METHODS.providerInstallStart]: (input) =>
          observeRpcEffect(WS_METHODS.providerInstallStart, providerInstallation.start(input), {
            "rpc.aggregate": "provider",
          }),
        [WS_METHODS.providerInstallCancel]: (input) =>
          observeRpcEffect(WS_METHODS.providerInstallCancel, providerInstallation.cancel(input), {
            "rpc.aggregate": "provider",
          }),
        [WS_METHODS.providerInstallSubscribe]: (input) =>
          observeRpcStream(
            WS_METHODS.providerInstallSubscribe,
            providerInstallation
              .subscribe(input)
              .pipe(
                Stream.map((state) =>
                  workspaceOnly ? projectProviderInstallStateForReadOnlyClient(state) : state,
                ),
              ),
            { "rpc.aggregate": "provider" },
          ),
        [WS_METHODS.providerInstallRemove]: (input) =>
          observeRpcEffect(WS_METHODS.providerInstallRemove, providerInstallation.remove(input), {
            "rpc.aggregate": "provider",
          }),
        [WS_METHODS.serverListBundledSkills]: () =>
          observeRpcEffect(
            WS_METHODS.serverListBundledSkills,
            BundledSkills.listBundledSkills(BundledSkills.processBundledSkillHost()).pipe(
              Effect.provide(normalizerContext),
            ),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverInstallBundledSkill]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverInstallBundledSkill,
            BundledSkills.installBundledSkill(BundledSkills.processBundledSkillHost(), input).pipe(
              Effect.provide(normalizerContext),
              Effect.provideService(Crypto.Crypto, crypto),
            ),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverUpdateServer]: (input) =>
          observeRpcEffect(WS_METHODS.serverUpdateServer, serverUpdate.update(input), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverUpdateServerWithProgress]: (input) =>
          observeRpcStream(
            WS_METHODS.serverUpdateServerWithProgress,
            Stream.callback<ServerSelfUpdateProgressEvent, ServerSelfUpdateError>((queue) =>
              serverUpdate
                .update(input, (stage) =>
                  Queue.offer(queue, {
                    type: "progress",
                    stage,
                  }).pipe(Effect.asVoid),
                )
                .pipe(
                  Effect.flatMap((result) =>
                    Queue.offer(queue, {
                      type: "complete",
                      result,
                    }),
                  ),
                  Effect.catchTags({
                    ServerSelfUpdateError: (error) => Queue.fail(queue, error),
                  }),
                  Effect.andThen(Queue.end(queue)),
                  Effect.forkScoped,
                ),
            ),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverCommitDesktopUpdate]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverCommitDesktopUpdate,
            serverUpdate.commitDesktopUpdate(input.requestId),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverUpsertKeybinding]: (rule) =>
          observeRpcEffect(
            WS_METHODS.serverUpsertKeybinding,
            Effect.gen(function* () {
              const keybindingsConfig = yield* keybindings.upsertKeybindingRule(rule);
              return { keybindings: keybindingsConfig, issues: [] };
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverRemoveKeybinding]: (rule) =>
          observeRpcEffect(
            WS_METHODS.serverRemoveKeybinding,
            Effect.gen(function* () {
              const keybindingsConfig = yield* keybindings.removeKeybindingRule(rule);
              return { keybindings: keybindingsConfig, issues: [] };
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverGetSettings]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverGetSettings,
            serverSettings.getSettings.pipe(Effect.map(settingsForClient)),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverUpdateSettings]: ({ patch }) =>
          observeRpcEffect(
            WS_METHODS.serverUpdateSettings,
            Effect.gen(function* () {
              const deviceHosts = patch.deviceHosts
                ? yield* remoteSshDeviceHosts(patch.deviceHosts).pipe(
                    Effect.provide(deviceHostContext),
                  )
                : undefined;
              // Settings can set the mode new threads start in, schedule unattended prompts,
              // and have the server continue threads by itself. For a session with a ceiling
              // those stay within it, and scripts the server would run need terminal access.
              const allowedPatch =
                runtimeModeCeiling === undefined
                  ? patch
                  : yield* Effect.gen(function* () {
                      const plan = planSettingsPatchForCeiling(
                        patch,
                        runtimeModeCeiling,
                        yield* serverSettings.getSettings,
                      );
                      if (plan instanceof ScheduledPromptAboveCeilingError) {
                        return yield* new RuntimeModeCeilingError({
                          message: `This device may only change scheduled prompts that run up to ${runtimeModeCeiling}. '${plan.promptId}' runs in ${plan.mode}.`,
                          ceiling: runtimeModeCeiling,
                          requestedMode: plan.mode,
                        });
                      }
                      if (
                        plan.changesScripts &&
                        !currentSession.scopes.includes(AuthTerminalOperateScope)
                      ) {
                        return yield* authorizationError(AuthTerminalOperateScope);
                      }
                      yield* assertThreadsWithinSessionCeiling(plan.scheduledThreadIds);
                      return plan.patch;
                    });
              const settings = yield* serverSettings.updateSettings({
                ...allowedPatch,
                ...(deviceHosts ? { deviceHosts } : {}),
              });
              return ServerSettings.redactServerSettingsForClient(settings);
            }),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverDiscoverSourceControl]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverDiscoverSourceControl,
            sourceControlDiscovery.discover.pipe(
              Effect.map((discovery) =>
                workspaceOnly
                  ? projectSourceControlDiscoveryForReadOnlyClient(discovery)
                  : discovery,
              ),
            ),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverGetTraceDiagnostics]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverGetTraceDiagnostics,
            TraceDiagnostics.readTraceDiagnostics({
              traceFilePath: config.serverTracePath,
              maxFiles: config.traceMaxFiles,
            }).pipe(
              // Failure causes and log messages can quote git or gh stderr (remote URLs with
              // tokens); a session without operate gets the names, times and counts only.
              Effect.map((result) =>
                workspaceOnly
                  ? {
                      ...withholdTraceDiagnosticsPathsForReadOnlyClient(result),
                      commonFailures: result.commonFailures.map((failure) => ({
                        ...failure,
                        cause: REDACTED_DIAGNOSTIC_TEXT,
                      })),
                      latestFailures: result.latestFailures.map((failure) => ({
                        ...failure,
                        cause: REDACTED_DIAGNOSTIC_TEXT,
                      })),
                      latestWarningAndErrorLogs: result.latestWarningAndErrorLogs.map((log) => ({
                        ...log,
                        message: REDACTED_DIAGNOSTIC_TEXT,
                      })),
                      error: Option.map(result.error, (error) => ({
                        ...error,
                        message: REDACTED_DIAGNOSTIC_TEXT,
                      })),
                    }
                  : result,
              ),
            ),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverGetProcessDiagnostics]: (_input) =>
          observeRpcEffect(
            WS_METHODS.serverGetProcessDiagnostics,
            processDiagnostics.read.pipe(
              Effect.map((result) =>
                workspaceOnly
                  ? { ...result, processes: result.processes.map(withExecutableNameOnly) }
                  : result,
              ),
            ),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverGetHostResources]: (_input) =>
          observeRpcEffect(WS_METHODS.serverGetHostResources, hostResources.read, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverGetProcessResourceHistory]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverGetProcessResourceHistory,
            processResourceMonitor
              .readHistory(input)
              .pipe(
                Effect.map((history) =>
                  workspaceOnly
                    ? { ...history, topProcesses: history.topProcesses.map(withExecutableNameOnly) }
                    : history,
                ),
              ),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverGetResourceTelemetryHistory]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverGetResourceTelemetryHistory,
            resourceTelemetry
              .readHistory(input)
              .pipe(
                Effect.map((history) =>
                  workspaceOnly
                    ? { ...history, topProcesses: history.topProcesses.map(withExecutableNameOnly) }
                    : history,
                ),
              ),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.serverGetUsageSummary]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverGetUsageSummary,
            usage
              .readSummary(input)
              .pipe(
                Effect.map((summary) =>
                  workspaceOnly ? projectUsageSummaryForReadOnlyClient(summary) : summary,
                ),
              ),
            {
              "rpc.aggregate": "server",
            },
          ),
        [WS_METHODS.usageGetThreadResults]: (input) =>
          observeRpcEffect(
            WS_METHODS.usageGetThreadResults,
            readOwnedResultUsage(input.threadId).pipe(
              Effect.provideService(OrchestrationEventStore, orchestrationEventStore),
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.catchCause((cause) =>
                Effect.failCause(toOwnedResultUsageReadErrorCause(cause)),
              ),
            ),
            { "rpc.aggregate": "usage" },
          ),
        [WS_METHODS.threadUsageSummary]: (input) =>
          observeRpcEffect(
            WS_METHODS.threadUsageSummary,
            readThreadUsageSummary(input.threadId, input.turnId).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.provideService(UsageService.UsageService, usage),
              Effect.catchCause((cause) =>
                Effect.failCause(toOwnedResultUsageReadErrorCause(cause)),
              ),
            ),
            { "rpc.aggregate": "usage" },
          ),
        [WS_METHODS.crewRetryTask]: (input) =>
          observeRpcEffect(
            WS_METHODS.crewRetryTask,
            // A retried task runs again at the lead thread's runtime mode.
            assertThreadsWithinSessionCeiling([input.leadThreadId]).pipe(
              Effect.andThen(
                crew.retryTask({ threadId: input.leadThreadId, taskId: input.taskId }).pipe(
                  Effect.map(({ taskId }) => ({ taskId })),
                  Effect.mapError((error) => new CrewRetryTaskError({ reason: error.reason })),
                ),
              ),
            ),
            { "rpc.aggregate": "crew" },
          ),
        [WS_METHODS.crewScorecard]: (_input) =>
          observeRpcEffect(
            WS_METHODS.crewScorecard,
            readCrewScorecard.pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.mapError(
                () => new CrewScorecardReadError({ reason: "Crew history could not be read." }),
              ),
            ),
            { "rpc.aggregate": "crew" },
          ),
        [WS_METHODS.crewStopTasks]: (input) =>
          observeRpcEffect(
            WS_METHODS.crewStopTasks,
            crew.stop({ threadId: input.leadThreadId, taskId: input.taskId }).pipe(
              Effect.map(({ stopped, stopping }) => ({ stopped, stopping })),
              Effect.mapError((error) => new CrewStopTasksError({ reason: error.reason })),
            ),
            { "rpc.aggregate": "crew" },
          ),
        [WS_METHODS.serverRefreshUsageRates]: (_input) =>
          observeRpcEffect(WS_METHODS.serverRefreshUsageRates, usage.refreshRates, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverRetryResourceTelemetry]: (_input) =>
          observeRpcEffect(WS_METHODS.serverRetryResourceTelemetry, resourceTelemetry.retry, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverSignalProcess]: (input) =>
          observeRpcEffect(WS_METHODS.serverSignalProcess, processDiagnostics.signal(input), {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.serverReportClientActivity]: (input, metadata) =>
          Ref.update(rpcClientIds, (clientIds) => {
            const next = new Set(clientIds);
            next.add(RpcClientId.make(metadata.client.id));
            return next;
          }).pipe(
            Effect.andThen(
              observeRpcEffect(
                WS_METHODS.serverReportClientActivity,
                backgroundPolicy.reportClientActivity(
                  currentSessionId,
                  RpcClientId.make(metadata.client.id),
                  input,
                ),
                { "rpc.aggregate": "server" },
              ),
            ),
          ),
        [WS_METHODS.serverReportHostPowerState]: (input) =>
          observeRpcEffect(
            WS_METHODS.serverReportHostPowerState,
            backgroundPolicy.reportHostPowerState(input),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.serverGetBackgroundPolicy]: (_input) =>
          observeRpcEffect(WS_METHODS.serverGetBackgroundPolicy, backgroundPolicy.snapshot, {
            "rpc.aggregate": "server",
          }),
        [WS_METHODS.cloudGetRelayClientStatus]: (_input) =>
          observeRpcEffect(WS_METHODS.cloudGetRelayClientStatus, relayClient.resolve, {
            "rpc.aggregate": "cloud",
          }),
        [WS_METHODS.cloudInstallRelayClient]: (_input) =>
          observeRpcStream(
            WS_METHODS.cloudInstallRelayClient,
            Stream.callback<RelayClientInstallProgressEvent, RelayClientInstallFailedError>(
              (queue) =>
                relayClient
                  .installWithProgress((event) => Queue.offer(queue, event).pipe(Effect.asVoid))
                  .pipe(
                    Effect.flatMap((status) =>
                      Queue.offer(queue, {
                        type: "complete",
                        status,
                      }),
                    ),
                    Effect.catchTag("RelayClientInstallError", (error) =>
                      Queue.fail(
                        queue,
                        new RelayClientInstallFailedError({
                          reason: error.reason,
                          message: error.message,
                        }),
                      ),
                    ),
                    Effect.andThen(Queue.end(queue)),
                    Effect.forkScoped,
                  ),
            ),
            { "rpc.aggregate": "cloud" },
          ),
        [WS_METHODS.pullRequestsList]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsList, pullRequests.list(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsListStats]: (input) =>
          observeRpcEffect(WS_METHODS.pullRequestsListStats, pullRequests.listStats(input), {
            "rpc.aggregate": "pull-requests",
          }),
        [WS_METHODS.pullRequestsRoutingIdentity]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsRoutingIdentity,
            pullRequests
              .routingIdentity(input)
              .pipe(
                Effect.map((identity) =>
                  workspaceOnly
                    ? projectPullRequestRoutingIdentityForReadOnlyClient(identity)
                    : identity,
                ),
              ),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsRouting]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsRouting,
            pullRequests
              .routing(input)
              .pipe(
                Effect.map((routing) =>
                  workspaceOnly ? projectPullRequestRoutingForReadOnlyClient(routing) : routing,
                ),
              ),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsSummary]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsSummary,
            withPullRequestViewer(input, pullRequests.summary(input)),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsStack]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsStack,
            withPullRequestViewer(input, pullRequests.stack(input)),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsLinkedThreads]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsLinkedThreads,
            resolvePullRequestSyncKey(input).pipe(
              Effect.flatMap((key) =>
                key === null
                  ? Effect.succeed({ threads: [] })
                  : listLinkedPullRequestThreads(key).pipe(
                      Effect.provideService(SqlClient.SqlClient, sql),
                    ),
              ),
            ),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsDetail]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsDetail,
            withPullRequestViewer(input, pullRequests.detail(input)),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsPreview]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsPreview,
            withPullRequestViewer(input, pullRequests.preview(input)),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsActivity]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsActivity,
            withPullRequestViewer(input, pullRequests.activity(input)),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsThreadComments]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsThreadComments,
            withPullRequestViewer(input, pullRequests.threadComments(input)),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsDiffFileContents]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsDiffFileContents,
            withPullRequestViewer(input, pullRequests.diffFileContents(input)),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsFilesViewed]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsFilesViewed,
            withPullRequestViewer(input, pullRequests.filesViewed(input)),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsSetFilesViewed]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsSetFilesViewed,
            withPullRequestViewer(input, pullRequests.setFilesViewed(input)),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsRunAction]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsRunAction,
            withPullRequestViewer(input, pullRequests.runAction(input)).pipe(
              Effect.tap(() =>
                resolvePullRequestSyncKey(input).pipe(
                  Effect.flatMap((key) =>
                    key === null ? Effect.void : pullRequestSync.requestSync(key),
                  ),
                ),
              ),
            ),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsUpdate]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsUpdate,
            withPullRequestViewer(input, pullRequests.update(input)),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsComment]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsComment,
            withPullRequestViewer(input, pullRequests.comment(input)),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsUpdateComment]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsUpdateComment,
            withPullRequestViewer(input, pullRequests.updateComment(input)),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsSubmitReview]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsSubmitReview,
            withPullRequestViewer(input, pullRequests.submitReview(input)),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsReplyToThread]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsReplyToThread,
            withPullRequestViewer(input, pullRequests.replyToThread(input)),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsSetThreadResolution]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsSetThreadResolution,
            withPullRequestViewer(input, pullRequests.setThreadResolution(input)),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsSetReaction]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsSetReaction,
            withPullRequestViewer(input, pullRequests.setReaction(input)),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.pullRequestsInvalidate]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsInvalidate,
            pullRequests.invalidate(input, { notifyReaders: true }).pipe(
              // A reader asking for fresh host state also wants the thread badges it feeds to
              // catch up, including a merged link the sweep would otherwise never revisit.
              Effect.andThen(
                input.reference === undefined || input.filesViewedOnly === true
                  ? Effect.void
                  : resolvePullRequestSyncKey(input.reference).pipe(
                      Effect.flatMap((key) =>
                        key === null ? Effect.void : pullRequestSync.requestSync(key),
                      ),
                    ),
              ),
            ),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsSubscribeRefreshes]: () =>
          observeRpcStream(
            WS_METHODS.pullRequestsSubscribeRefreshes,
            pullRequests.subscribeRefreshes,
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsReviewerCandidates]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsReviewerCandidates,
            withPullRequestViewer(input, pullRequests.reviewerCandidates(input)),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsRequestReviewers]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsRequestReviewers,
            withPullRequestViewer(input, pullRequests.requestReviewers(input)),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsLabelCandidates]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsLabelCandidates,
            withPullRequestViewer(input, pullRequests.labelCandidates(input)),
            { "rpc.aggregate": "pull-requests" },
          ),
        [WS_METHODS.pullRequestsSetLabels]: (input) =>
          observeRpcEffect(
            WS_METHODS.pullRequestsSetLabels,
            withPullRequestViewer(input, pullRequests.setLabels(input)),
            {
              "rpc.aggregate": "pull-requests",
            },
          ),
        [WS_METHODS.sourceControlLookupRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlLookupRepository,
            Effect.andThen(
              input.cwd === undefined ? Effect.void : requireRegisteredWorkspaceForWork(input.cwd),
              sourceControlRepositories.lookupRepository(input),
            ),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.sourceControlCloneRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlCloneRepository,
            requireProjectLocationWithinCeiling(input.destinationPath).pipe(
              Effect.andThen(sourceControlRepositories.cloneRepository(input)),
            ),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.projectCloneStart]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectCloneStart,
            requireProjectLocationWithinCeiling(input.destinationPath).pipe(
              Effect.andThen(
                projectCloneTracker.start(input, {
                  createProject: (project) =>
                    Effect.gen(function* () {
                      const normalizedCommand = yield* normalizeDispatchCommand({
                        type: "project.create",
                        commandId: yield* serverCommandId("project-clone-create"),
                        projectId: project.projectId,
                        title: project.title,
                        workspaceRoot: project.workspaceRoot,
                        createWorkspaceRootIfMissing: true,
                        createdAt: project.createdAt,
                      });
                      yield* dispatchNormalizedCommand(normalizedCommand);
                      yield* recordClientCommandAnalytics(normalizedCommand);
                    }).pipe(Effect.provideContext(normalizerContext)),
                  onCloned: (project) =>
                    // The project was created against an empty directory, so its
                    // cached identity is "not a repository" until this refresh.
                    // Re-emitting the project shell carries the new identity to
                    // every client without a round trip.
                    repositoryIdentityResolver
                      .resolve(project.workspaceRoot, { refresh: true })
                      .pipe(
                        Effect.andThen(
                          Effect.gen(function* () {
                            const command = yield* normalizeDispatchCommand({
                              type: "project.meta.update",
                              commandId: yield* serverCommandId("project-clone-done"),
                              projectId: project.projectId,
                            });
                            yield* dispatchNormalizedCommand(command);
                          }),
                        ),
                        Effect.andThen(refreshGitStatus(project.workspaceRoot)),
                        Effect.ignoreCause({ log: true }),
                        Effect.provideContext(normalizerContext),
                      ),
                }),
              ),
            ),
            { "rpc.aggregate": "source-control" },
          ),
        [WS_METHODS.projectCloneCancel]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectCloneCancel,
            projectCloneTracker
              .cancel(input.projectId)
              .pipe(Effect.map((applied) => ({ applied }))),
            { "rpc.aggregate": "source-control" },
          ),
        [WS_METHODS.projectCloneRetry]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectCloneRetry,
            projectCloneTracker.retry(input.projectId).pipe(Effect.map((applied) => ({ applied }))),
            { "rpc.aggregate": "source-control" },
          ),
        [WS_METHODS.subscribeProjectClones]: () =>
          observeRpcStream(WS_METHODS.subscribeProjectClones, projectCloneTracker.stream, {
            "rpc.aggregate": "source-control",
          }),
        [WS_METHODS.sourceControlPublishRepository]: (input) =>
          observeRpcEffect(
            WS_METHODS.sourceControlPublishRepository,
            requireRegisteredWorkspaceForWork(input.cwd)
              .pipe(Effect.andThen(sourceControlRepositories.publishRepository(input)))
              .pipe(
                // A new remote can change the cached identity. Only the `cwd` entry
                // refreshes, so after a publish from a linked worktree the project
                // root entry waits for its TTL.
                Effect.tap(() => repositoryIdentityResolver.resolve(input.cwd, { refresh: true })),
                Effect.tap(() => refreshGitStatus(input.cwd)),
              ),
            {
              "rpc.aggregate": "source-control",
            },
          ),
        [WS_METHODS.projectsSearchEntries]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsSearchEntries,
            Effect.andThen(
              requireRegisteredWorkspace(input.cwd),
              workspaceEntries.search(input, readOnlySessionOptions).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProjectSearchEntriesError({
                      cwd: input.cwd,
                      queryLength: input.query.length,
                      limit: input.limit,
                      ...projectEntriesFailureContext(cause),
                      cause,
                    }),
                ),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsSearchContents]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsSearchContents,
            Effect.andThen(
              requireRegisteredWorkspace(input.cwd),
              workspaceEntries.searchContents(input, readOnlySessionOptions).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProjectSearchContentsError({
                      cwd: input.cwd,
                      queryLength: input.query.length,
                      limit: input.limit,
                      ...projectEntriesFailureContext(cause),
                      cause,
                    }),
                ),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsListEntries]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsListEntries,
            Effect.andThen(
              requireRegisteredWorkspace(input.cwd),
              workspaceEntries.list(input, readOnlySessionOptions).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProjectListEntriesError({
                      ...input,
                      ...projectEntriesFailureContext(cause),
                      cause,
                    }),
                ),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsReadFile]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsReadFile,
            requireRegisteredWorkspace(input.cwd).pipe(
              Effect.andThen(
                workspaceFileSystem
                  .readFile(input, {
                    workspaceOnly,
                    ...(readOnlySessionPolicy === undefined
                      ? {}
                      : { readOnlySession: readOnlySessionPolicy }),
                  })
                  .pipe(
                    Effect.mapError((cause) =>
                      workspaceOnly &&
                      (cause._tag === "WorkspaceFilePathEscapeError" ||
                        cause._tag === "WorkspacePathOutsideRootError")
                        ? authorizationError(AuthOrchestrationOperateScope)
                        : new ProjectReadFileError({
                            ...input,
                            ...projectFileFailureContext(cause),
                            cause,
                          }),
                    ),
                  ),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectsWriteFile]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectsWriteFile,
            requireRegisteredWorkspaceForWork(input.cwd).pipe(
              Effect.andThen(
                // A repository's hooks and config run commands: with a ceiling, never write them.
                workspaceFileSystem
                  .writeFile(
                    input,
                    runtimeModeCeiling === undefined ? undefined : { denyGitMetadata: true },
                  )
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new ProjectWriteFileError({
                          cwd: input.cwd,
                          relativePath: input.relativePath,
                          ...projectFileFailureContext(cause),
                          cause,
                        }),
                    ),
                  ),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.projectMemoryList]: (input) =>
          observeRpcEffect(WS_METHODS.projectMemoryList, projectMemory.list(input), {
            "rpc.aggregate": "memory",
          }),
        [WS_METHODS.projectMemorySearch]: (input) =>
          observeRpcEffect(WS_METHODS.projectMemorySearch, projectMemory.search(input), {
            "rpc.aggregate": "memory",
          }),
        [WS_METHODS.projectMemoryGet]: (input) =>
          observeRpcEffect(WS_METHODS.projectMemoryGet, projectMemory.get(input), {
            "rpc.aggregate": "memory",
          }),
        [WS_METHODS.projectMemoryCreate]: (input) =>
          observeRpcEffect(WS_METHODS.projectMemoryCreate, projectMemory.create(input), {
            "rpc.aggregate": "memory",
          }),
        [WS_METHODS.projectMemoryUpdate]: (input) =>
          observeRpcEffect(WS_METHODS.projectMemoryUpdate, projectMemory.update(input), {
            "rpc.aggregate": "memory",
          }),
        [WS_METHODS.projectMemoryDelete]: (input) =>
          observeRpcEffect(WS_METHODS.projectMemoryDelete, projectMemory.delete(input), {
            "rpc.aggregate": "memory",
          }),
        [WS_METHODS.projectMemoryThreadState]: (input) =>
          observeRpcEffect(WS_METHODS.projectMemoryThreadState, projectMemory.threadState(input), {
            "rpc.aggregate": "memory",
          }),
        [WS_METHODS.projectMemorySentToThread]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectMemorySentToThread,
            projectMemory.sentToThread(input),
            {
              "rpc.aggregate": "memory",
            },
          ),
        [WS_METHODS.projectMemoryAcknowledgeThread]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectMemoryAcknowledgeThread,
            projectMemory.acknowledgeThread(input),
            { "rpc.aggregate": "memory" },
          ),
        [WS_METHODS.projectMemoryListTidy]: (input) =>
          observeRpcEffect(WS_METHODS.projectMemoryListTidy, projectMemory.listTidy(input), {
            "rpc.aggregate": "memory",
          }),
        [WS_METHODS.projectMemoryApplyTidy]: (input) =>
          observeRpcEffect(WS_METHODS.projectMemoryApplyTidy, projectMemory.applyTidy(input), {
            "rpc.aggregate": "memory",
          }),
        [WS_METHODS.projectMemoryDismissTidy]: (input) =>
          observeRpcEffect(WS_METHODS.projectMemoryDismissTidy, projectMemory.dismissTidy(input), {
            "rpc.aggregate": "memory",
          }),
        [WS_METHODS.projectMemoryListProposals]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectMemoryListProposals,
            projectMemory.listProposals(input),
            { "rpc.aggregate": "memory" },
          ),
        [WS_METHODS.projectMemoryApproveProposal]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectMemoryApproveProposal,
            projectMemory.approveProposal(input),
            { "rpc.aggregate": "memory" },
          ),
        [WS_METHODS.projectMemoryRejectProposal]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectMemoryRejectProposal,
            projectMemory.rejectProposal(input),
            { "rpc.aggregate": "memory" },
          ),
        [WS_METHODS.projectMemoryAnalyse]: (input) =>
          observeRpcEffect(WS_METHODS.projectMemoryAnalyse, projectMemoryAnalyser.analyse(input), {
            "rpc.aggregate": "memory",
          }),
        [WS_METHODS.projectSkillList]: (input) =>
          observeRpcEffect(WS_METHODS.projectSkillList, projectSkills.listSkills(input), {
            "rpc.aggregate": "skills",
          }),
        [WS_METHODS.projectSkillGet]: (input) =>
          observeRpcEffect(WS_METHODS.projectSkillGet, projectSkills.get(input), {
            "rpc.aggregate": "skills",
          }),
        [WS_METHODS.projectSkillDeriveDraft]: (input) =>
          observeRpcEffect(WS_METHODS.projectSkillDeriveDraft, projectSkills.deriveDraft(input), {
            "rpc.aggregate": "skills",
          }),
        [WS_METHODS.projectSkillCreateCandidate]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectSkillCreateCandidate,
            projectSkills.createCandidate(input),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.projectSkillRevise]: (input) =>
          observeRpcEffect(WS_METHODS.projectSkillRevise, projectSkills.revise(input), {
            "rpc.aggregate": "skills",
          }),
        [WS_METHODS.projectSkillRecordJudgment]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectSkillRecordJudgment,
            projectSkills.recordJudgment(input),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.projectSkillWithdrawJudgment]: (input) =>
          observeRpcEffect(
            WS_METHODS.projectSkillWithdrawJudgment,
            projectSkills.withdrawJudgment(input),
            { "rpc.aggregate": "skills" },
          ),
        [WS_METHODS.projectSkillDelete]: (input) =>
          observeRpcEffect(WS_METHODS.projectSkillDelete, projectSkills.deleteSkill(input), {
            "rpc.aggregate": "skills",
          }),
        [WS_METHODS.projectSkillActivate]: (input) =>
          observeRpcEffect(WS_METHODS.projectSkillActivate, projectSkills.activate(input), {
            "rpc.aggregate": "skills",
          }),
        [WS_METHODS.projectSkillRetire]: (input) =>
          observeRpcEffect(WS_METHODS.projectSkillRetire, projectSkills.retire(input), {
            "rpc.aggregate": "skills",
          }),
        [WS_METHODS.selectedChecksGet]: (input) =>
          observeRpcEffect(
            WS_METHODS.selectedChecksGet,
            selectedChecks
              .get(input.threadId)
              .pipe(
                Effect.catchCause((cause) => Effect.failCause(toSelectedChecksGetRpcCause(cause))),
              ),
            { "rpc.aggregate": "selectedChecks" },
          ),
        [WS_METHODS.selectedChecksRun]: (input) =>
          observeRpcEffect(WS_METHODS.selectedChecksRun, selectedChecks.run(input), {
            "rpc.aggregate": "selectedChecks",
          }),
        [WS_METHODS.selectedChecksCancel]: (input) =>
          observeRpcEffect(WS_METHODS.selectedChecksCancel, selectedChecks.cancel(input), {
            "rpc.aggregate": "selectedChecks",
          }),
        [WS_METHODS.selectedChecksResolveOwnership]: (input) =>
          observeRpcEffect(
            WS_METHODS.selectedChecksResolveOwnership,
            selectedChecks.resolveOwnership(input),
            { "rpc.aggregate": "selectedChecks" },
          ),
        [WS_METHODS.taskResultGet]: (input) =>
          observeRpcEffect(
            WS_METHODS.taskResultGet,
            taskResult
              .get(input)
              .pipe(Effect.catchCause((cause) => Effect.failCause(toTaskResultGetRpcCause(cause)))),
            { "rpc.aggregate": "taskResult" },
          ),
        [WS_METHODS.taskResultSetRequirements]: (input) =>
          observeRpcEffect(
            WS_METHODS.taskResultSetRequirements,
            taskResult
              .setRequirements(input)
              .pipe(
                Effect.catchCause((cause) => Effect.failCause(toTaskResultMutationRpcCause(cause))),
              ),
            { "rpc.aggregate": "taskResult" },
          ),
        [WS_METHODS.taskResultAccept]: (input) =>
          observeRpcEffect(
            WS_METHODS.taskResultAccept,
            taskResult
              .accept(input)
              .pipe(
                Effect.catchCause((cause) => Effect.failCause(toTaskResultMutationRpcCause(cause))),
              ),
            { "rpc.aggregate": "taskResult" },
          ),
        [WS_METHODS.taskResultWithdraw]: (input) =>
          observeRpcEffect(
            WS_METHODS.taskResultWithdraw,
            taskResult
              .withdraw(input)
              .pipe(
                Effect.catchCause((cause) => Effect.failCause(toTaskResultMutationRpcCause(cause))),
              ),
            { "rpc.aggregate": "taskResult" },
          ),
        [WS_METHODS.shellOpenInEditor]: (input) =>
          observeRpcEffect(
            WS_METHODS.shellOpenInEditor,
            requireRegisteredWorkspaceForWork(input.cwd).pipe(
              Effect.andThen(externalLauncher.launchEditor(input)),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.filesystemBrowse]: (input) =>
          observeRpcEffect(
            WS_METHODS.filesystemBrowse,
            workspaceEntries.browse(input).pipe(
              Effect.mapError(
                (cause) =>
                  new FilesystemBrowseError({
                    ...input,
                    ...filesystemBrowseFailureContext(cause),
                    cause,
                  }),
              ),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.attachmentsCreateUploadUrl]: (input) =>
          observeRpcEffect(WS_METHODS.attachmentsCreateUploadUrl, issueAttachmentUploadUrl(input), {
            "rpc.aggregate": "workspace",
          }),
        [WS_METHODS.attachmentsDelete]: (input) =>
          observeRpcEffect(
            WS_METHODS.attachmentsDelete,
            deletePendingAttachment(input.attachmentId),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.agentSessionsScan]: () =>
          observeRpcEffect(WS_METHODS.agentSessionsScan, agentSessionScanner.scan, {
            "rpc.aggregate": "workspace",
          }),
        [WS_METHODS.agentSessionsImport]: (input) =>
          observeRpcEffect(
            WS_METHODS.agentSessionsImport,
            importRecentAgentThreads(
              input,
              runtimeModeCeiling === undefined ? undefined : { runtimeModeCeiling },
            ).pipe(
              Effect.provideService(AgentSessionScanner.AgentSessionScanner, agentSessionScanner),
              Effect.provideService(
                OrchestrationEngine.OrchestrationEngineService,
                orchestrationEngine,
              ),
              Effect.provideService(
                ProjectionSnapshotQuery.ProjectionSnapshotQuery,
                projectionSnapshotQuery,
              ),
              Effect.provideService(Crypto.Crypto, crypto),
              Effect.provideService(
                ProviderSessionDirectory.ProviderSessionDirectory,
                providerSessionDirectory,
              ),
              Effect.catchCause((cause) => Effect.failCause(toAgentSessionImportRpcCause(cause))),
            ),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.assetsCreateUrl]: (input) =>
          observeRpcEffect(
            WS_METHODS.assetsCreateUrl,
            Effect.gen(function* () {
              const path = yield* Path.Path;
              const resource = input.resource;
              const containment = workspaceOnly
                ? { authorizeCanonicalFile: requireCanonicalWorkspaceFile }
                : {};
              if (resource._tag === "github-media" || resource._tag === "draft-workspace-file") {
                yield* requireRegisteredWorkspace(resource.cwd);
              }
              // The server fetches GitHub media with the credential of the repository at `cwd`.
              // A session that cannot operate may only have it fetch that repository's own media,
              // never another repository the owner's token happens to reach.
              if (workspaceOnly && resource._tag === "github-media") {
                const fetchUrl = githubMediaFetchUrl(resource.url);
                if (fetchUrl !== null) {
                  const identity = yield* repositoryIdentityResolver.resolve(resource.cwd);
                  const ownRepository = parseGitHubRepositoryNameWithOwnerFromRemoteUrl(
                    identity?.locator.remoteUrl ?? null,
                  );
                  const mediaRepository = githubMediaRepository(fetchUrl);
                  if (
                    ownRepository === null ||
                    mediaRepository === null ||
                    ownRepository.toLowerCase() !== mediaRepository.toLowerCase()
                  ) {
                    return yield* authorizationError(AuthOrchestrationOperateScope);
                  }
                }
              }
              // An absolute media path can be linked from a thread on another environment.
              if (
                input.resource._tag === "attachment" ||
                input.resource._tag === "native-app-icon" ||
                // GitHub media names the repository it authenticates through itself.
                input.resource._tag === "github-media" ||
                (input.resource._tag === "media-file" && path.isAbsolute(input.resource.path))
              ) {
                return yield* issueAssetUrl({ resource, ...containment });
              }
              if (input.resource._tag === "draft-workspace-file") {
                // A project draft names its workspace directly; there is no
                // thread to resolve one from.
                return yield* issueAssetUrl({
                  resource: input.resource,
                  workspaceRoot: input.resource.cwd,
                  ...containment,
                });
              }
              if (input.resource._tag === "project-favicon") {
                const project = yield* projectionSnapshotQuery
                  .getActiveProjectByWorkspaceRoot(input.resource.cwd)
                  .pipe(
                    Effect.mapError(
                      (cause) =>
                        new AssetWorkspaceContextResolutionError({
                          resource: input.resource,
                          cause,
                        }),
                    ),
                  );
                if (Option.isNone(project)) {
                  return yield* new AssetWorkspaceContextNotFoundError({
                    resource: input.resource,
                  });
                }
                return yield* issueAssetUrl({
                  resource: input.resource,
                  ...containment,
                  ...(project.value.faviconPath
                    ? { projectFaviconPath: project.value.faviconPath }
                    : {}),
                });
              }
              const thread = yield* projectionSnapshotQuery
                .getThreadShellById(input.resource.threadId)
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new AssetWorkspaceContextResolutionError({
                        resource: input.resource,
                        cause,
                      }),
                  ),
                );
              if (Option.isNone(thread)) {
                return yield* new AssetWorkspaceContextNotFoundError({
                  resource: input.resource,
                });
              }
              const project = yield* projectionSnapshotQuery
                .getProjectShellById(thread.value.projectId)
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new AssetWorkspaceContextResolutionError({
                        resource: input.resource,
                        cause,
                      }),
                  ),
                );
              if (Option.isNone(project)) {
                return yield* new AssetWorkspaceContextNotFoundError({
                  resource: input.resource,
                });
              }
              const workspaceRoot = thread.value.worktreePath ?? project.value.workspaceRoot;
              yield* requireRegisteredWorkspace(workspaceRoot);
              return yield* issueAssetUrl({ resource, workspaceRoot, ...containment });
            }),
            { "rpc.aggregate": "workspace" },
          ),
        [WS_METHODS.subscribeVcsStatus]: (input) =>
          observeRpcStream(
            WS_METHODS.subscribeVcsStatus,
            Stream.unwrap(
              requireVcsWorkspace(input.cwd).pipe(
                Effect.map(() =>
                  vcsStatusBroadcaster.streamStatus(input, {
                    automaticRemoteRefreshInterval: automaticGitFetchInterval,
                  }),
                ),
              ),
            ),
            {
              "rpc.aggregate": "vcs",
            },
          ),
        [WS_METHODS.subscribeWorktreeSetup]: (input) =>
          observeRpcStream(
            WS_METHODS.subscribeWorktreeSetup,
            worktreeSetupTracker.stream(input.threadId),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.worktreeSetupCancel]: (input) =>
          observeRpcEffect(
            WS_METHODS.worktreeSetupCancel,
            worktreeSetupTracker
              .cancel(input.threadId)
              .pipe(Effect.map((cancelled) => ({ cancelled }))),
            { "rpc.aggregate": "vcs" },
          ),
        // The client names a thread only. The server finds the build, runs the
        // checks, and is the only writer of the record.
        [WS_METHODS.releaseVerificationGet]: (input) =>
          observeRpcEffect(
            WS_METHODS.releaseVerificationGet,
            releaseVerification.get(input.threadId),
            { "rpc.aggregate": "releaseVerification" },
          ),
        [WS_METHODS.releaseVerificationRun]: (input) =>
          observeRpcEffect(
            WS_METHODS.releaseVerificationRun,
            releaseVerification.run(input.threadId),
            { "rpc.aggregate": "releaseVerification" },
          ),
        [WS_METHODS.releaseVerificationCancel]: (input) =>
          observeRpcEffect(
            WS_METHODS.releaseVerificationCancel,
            releaseVerification
              .cancel(input.threadId)
              .pipe(Effect.map((cancelled) => ({ cancelled }))),
            { "rpc.aggregate": "releaseVerification" },
          ),
        [WS_METHODS.vcsRefreshStatus]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsRefreshStatus,
            Effect.andThen(
              requireVcsWorkspace(input.cwd),
              vcsStatusBroadcaster.refreshStatus(input.cwd),
            ),
            {
              "rpc.aggregate": "vcs",
            },
          ),
        [WS_METHODS.vcsPull]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsPull,
            requireRegisteredWorkspaceForWork(input.cwd).pipe(
              Effect.andThen(
                gitWorkflow.pullCurrentBranch(input.cwd).pipe(
                  Effect.matchCauseEffect({
                    onFailure: (cause) => Effect.failCause(cause),
                    onSuccess: (result) =>
                      refreshGitStatus(input.cwd).pipe(
                        Effect.ignore({ log: true }),
                        Effect.as(result),
                      ),
                  }),
                ),
              ),
            ),
            { "rpc.aggregate": "git" },
          ),
        [WS_METHODS.gitRunStackedAction]: (input) =>
          observeRpcStream(
            WS_METHODS.gitRunStackedAction,
            Stream.unwrap(
              requireRegisteredWorkspaceForWork(input.cwd).pipe(
                Effect.as(
                  Stream.callback<GitActionProgressEvent, GitManagerServiceError>((queue) =>
                    gitWorkflow
                      .runStackedAction(input, {
                        actionId: input.actionId,
                        progressReporter: {
                          publish: (event) => Queue.offer(queue, event).pipe(Effect.asVoid),
                        },
                      })
                      .pipe(
                        Effect.matchCauseEffect({
                          onFailure: (cause) => Queue.failCause(queue, cause),
                          onSuccess: (result) =>
                            (input.threadId === undefined
                              ? Effect.void
                              : linkCreatedPullRequest({
                                  threadId: input.threadId,
                                  result,
                                  commandId: serverCommandId("pr-created-link"),
                                }).pipe(
                                  Effect.provideService(
                                    OrchestrationEngine.OrchestrationEngineService,
                                    orchestrationEngine,
                                  ),
                                  Effect.provideService(
                                    ProjectionSnapshotQuery.ProjectionSnapshotQuery,
                                    projectionSnapshotQuery,
                                  ),
                                )
                            ).pipe(
                              Effect.andThen(refreshGitStatus(input.cwd)),
                              Effect.andThen(Queue.end(queue).pipe(Effect.asVoid)),
                            ),
                        }),
                      ),
                  ),
                ),
              ),
            ),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.gitResolvePullRequest]: (input) =>
          observeRpcEffect(
            WS_METHODS.gitResolvePullRequest,
            requireRegisteredWorkspaceForWork(input.cwd).pipe(
              Effect.andThen(gitWorkflow.resolvePullRequest(input)),
            ),
            {
              "rpc.aggregate": "git",
            },
          ),
        [WS_METHODS.gitPreparePullRequestThread]: (input) =>
          observeRpcEffect(
            WS_METHODS.gitPreparePullRequestThread,
            requireRegisteredWorkspaceForWork(input.cwd).pipe(
              Effect.andThen(
                gitWorkflow
                  .preparePullRequestThread(input)
                  .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
              ),
            ),
            { "rpc.aggregate": "git" },
          ),
        [WS_METHODS.vcsListRefs]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsListRefs,
            Effect.andThen(requireVcsWorkspace(input.cwd), gitWorkflow.listRefs(input)),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsCreateWorktree]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsCreateWorktree,
            Effect.gen(function* () {
              yield* requireRegisteredWorkspaceForWork(input.cwd);
              // The server picks where a worktree goes; a ceiling session may not name a place.
              if (runtimeModeCeiling !== undefined && input.path !== null) {
                return yield* new EnvironmentAuthorizationError({
                  message: "This device may not choose where a worktree is created.",
                  requiredScope: AuthOrchestrationOperateScope,
                });
              }
              return yield* gitWorkflow
                .createWorktree(input)
                .pipe(Effect.tap(() => refreshGitStatus(input.cwd)));
            }),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsRemoveWorktree]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsRemoveWorktree,
            requireRegisteredWorkspaceForWork(input.cwd).pipe(
              Effect.andThen(
                gitWorkflow
                  .removeWorktree(input)
                  .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
              ),
            ),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsCreateRef]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsCreateRef,
            requireRegisteredWorkspaceForWork(input.cwd).pipe(
              Effect.andThen(
                gitWorkflow.createRef(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
              ),
            ),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsSwitchRef]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsSwitchRef,
            requireRegisteredWorkspaceForWork(input.cwd).pipe(
              Effect.andThen(
                gitWorkflow.switchRef(input).pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
              ),
            ),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.vcsInit]: (input) =>
          observeRpcEffect(
            WS_METHODS.vcsInit,
            requireRegisteredWorkspaceForWork(input.cwd).pipe(
              Effect.andThen(
                vcsProvisioning
                  .initRepository(input)
                  .pipe(Effect.tap(() => refreshGitStatus(input.cwd))),
              ),
            ),
            { "rpc.aggregate": "vcs" },
          ),
        [WS_METHODS.reviewGetDiffPreview]: (input) =>
          observeRpcEffect(
            WS_METHODS.reviewGetDiffPreview,
            review.getDiffPreview(input, reviewReadOptions),
            { "rpc.aggregate": "review" },
          ),
        [WS_METHODS.reviewGetDiffFileContents]: (input) =>
          observeRpcEffect(
            WS_METHODS.reviewGetDiffFileContents,
            review.getDiffFileContents(input, reviewReadOptions),
            { "rpc.aggregate": "review" },
          ),
        [WS_METHODS.terminalOpen]: (input) =>
          observeRpcEffect(WS_METHODS.terminalOpen, terminalManager.open(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalAttach]: (input) =>
          observeRpcStream(
            WS_METHODS.terminalAttach,
            Stream.callback<TerminalAttachStreamEvent, TerminalError>((queue) =>
              Effect.acquireRelease(
                terminalManager.attachStream(input, (event) => Queue.offer(queue, event)),
                (unsubscribe) => Effect.sync(unsubscribe),
              ),
            ),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.terminalWrite]: (input) =>
          observeRpcEffect(WS_METHODS.terminalWrite, terminalManager.write(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalResize]: (input) =>
          observeRpcEffect(WS_METHODS.terminalResize, terminalManager.resize(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalClear]: (input) =>
          observeRpcEffect(WS_METHODS.terminalClear, terminalManager.clear(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalRestart]: (input) =>
          observeRpcEffect(WS_METHODS.terminalRestart, terminalManager.restart(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.terminalClose]: (input) =>
          observeRpcEffect(WS_METHODS.terminalClose, terminalManager.close(input), {
            "rpc.aggregate": "terminal",
          }),
        [WS_METHODS.subscribeTerminalEvents]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeTerminalEvents,
            Stream.callback<TerminalEvent>((queue) =>
              Effect.acquireRelease(
                terminalManager.subscribe((event) => Queue.offer(queue, event)),
                (unsubscribe) => Effect.sync(unsubscribe),
              ),
            ),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.subscribeTerminalMetadata]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeTerminalMetadata,
            Stream.callback<TerminalMetadataStreamEvent>((queue) =>
              Effect.acquireRelease(
                terminalManager.subscribeMetadata((event) => Queue.offer(queue, event)),
                (unsubscribe) => Effect.sync(unsubscribe),
              ),
            ),
            { "rpc.aggregate": "terminal" },
          ),
        [WS_METHODS.previewOpen]: (input) =>
          observeRpcEffect(WS_METHODS.previewOpen, previewManager.open(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewNavigate]: (input) =>
          observeRpcEffect(WS_METHODS.previewNavigate, previewManager.navigate(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewResize]: (input) =>
          observeRpcEffect(WS_METHODS.previewResize, previewManager.resize(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewRefresh]: (input) =>
          observeRpcEffect(WS_METHODS.previewRefresh, previewManager.refresh(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewClose]: (input) =>
          observeRpcEffect(WS_METHODS.previewClose, previewManager.close(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewList]: (input) =>
          observeRpcEffect(WS_METHODS.previewList, previewManager.list(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewReportStatus]: (input) =>
          observeRpcEffect(WS_METHODS.previewReportStatus, previewManager.reportStatus(input), {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.previewAutomationConnect]: (input) =>
          observeRpcStreamEffect(
            WS_METHODS.previewAutomationConnect,
            previewAutomationBroker.connect(input),
            { "rpc.aggregate": "preview-automation" },
          ),
        [WS_METHODS.previewAutomationRespond]: (input) =>
          observeRpcEffect(
            WS_METHODS.previewAutomationRespond,
            previewAutomationBroker.respond(input),
            { "rpc.aggregate": "preview-automation" },
          ),
        [WS_METHODS.previewAutomationFocusHost]: (input) =>
          observeRpcEffect(
            WS_METHODS.previewAutomationFocusHost,
            previewAutomationBroker.focusHost(input),
            { "rpc.aggregate": "preview-automation" },
          ),
        [WS_METHODS.subscribePreviewEvents]: (_input) =>
          observeRpcStream(WS_METHODS.subscribePreviewEvents, previewManager.events, {
            "rpc.aggregate": "preview",
          }),
        [WS_METHODS.assistantInboxStatus]: () =>
          inboxRpc(
            WS_METHODS.assistantInboxStatus,
            Effect.succeed({ enabled: assistantInbox.enabled }),
          ),
        [WS_METHODS.assistantInboxSubscribe]: (input) =>
          observeRpcStream(
            WS_METHODS.assistantInboxSubscribe,
            assistantInbox.subscribe(input).pipe(Stream.mapError(inboxRpcError)),
          ),
        [WS_METHODS.assistantInboxSend]: (input) =>
          inboxRpc(
            WS_METHODS.assistantInboxSend,
            assertInboxExchangeWithinCeiling(input.accountKey).pipe(
              Effect.andThen(assistantInbox.panelSend(input)),
            ),
          ),
        [WS_METHODS.assistantRoomStart]: (input) =>
          inboxRpc(
            WS_METHODS.assistantRoomStart,
            // The room's reactor later sends turns to the thread targets at their own modes, so
            // the request that schedules them answers for them.
            Effect.gen(function* () {
              const allowed = yield* threadsWithinSessionCeiling(
                input.targets.flatMap((target) =>
                  target.kind === "thread" ? [target.threadId] : [],
                ),
              );
              if (!allowed) {
                return { result: "rejected" as const, reason: "runtime-mode-ceiling" };
              }
              return yield* startAssistantRoom(input).pipe(
                Effect.ensuring(
                  Option.isSome(assistantRoom) ? assistantRoom.value.sweep : Effect.void,
                ),
                Effect.provideService(AssistantInbox, assistantInbox),
                Effect.provideService(
                  ProjectionSnapshotQuery.ProjectionSnapshotQuery,
                  projectionSnapshotQuery,
                ),
                Effect.provideService(SqlClient.SqlClient, sql),
              );
            }),
          ),
        [WS_METHODS.assistantRoomStop]: (input) =>
          inboxRpc(
            WS_METHODS.assistantRoomStop,
            makeRoomRepository.pipe(
              Effect.flatMap((repo) => repo.stop(input.anchorThreadId, input.rootId)),
              Effect.ensuring(
                Option.isSome(assistantRoom) ? assistantRoom.value.sweep : Effect.void,
              ),
              Effect.provideService(SqlClient.SqlClient, sql),
            ),
          ),
        [WS_METHODS.assistantRoomForward]: (input) =>
          inboxRpc(
            WS_METHODS.assistantRoomForward,
            // Forwarding sends a turn to the target thread, which runs at its own mode.
            Effect.gen(function* () {
              if (!(yield* threadsWithinSessionCeiling([input.targetThreadId]))) {
                return { result: "rejected" as const };
              }
              return yield* forwardFromAssistantRoom(input, dispatchFromClient).pipe(
                Effect.provideService(AssistantInbox, assistantInbox),
                Effect.provideService(
                  ProjectionSnapshotQuery.ProjectionSnapshotQuery,
                  projectionSnapshotQuery,
                ),
                Effect.provide(ProjectionTurnRepositoryLive),
                Effect.provideService(SqlClient.SqlClient, sql),
              );
            }),
          ),
        [WS_METHODS.assistantRoomTimeline]: (input) =>
          inboxRpc(
            WS_METHODS.assistantRoomTimeline,
            Effect.gen(function* () {
              const repo = yield* makeRoomRepository;
              const timeline = yield* readAssistantRoomTimeline(input.anchorThreadId);
              return { ...timeline, roots: yield* repo.recent(input.anchorThreadId) };
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
          ),
        [WS_METHODS.assistantInboxAnswer]: (input) =>
          inboxRpc(
            WS_METHODS.assistantInboxAnswer,
            assertInboxExchangeWithinCeiling(input.accountKey).pipe(
              Effect.andThen(assistantInbox.panelAnswer(input)),
            ),
          ),
        [WS_METHODS.assistantInboxCancel]: (input) =>
          inboxRpc(WS_METHODS.assistantInboxCancel, assistantInbox.panelCancel(input.exchangeId)),
        [WS_METHODS.assistantInboxAccountsList]: () =>
          inboxRpc(WS_METHODS.assistantInboxAccountsList, assistantInbox.panelAccounts()),
        [WS_METHODS.assistantInboxAccountsAdd]: (input) =>
          inboxRpc(WS_METHODS.assistantInboxAccountsAdd, assistantInbox.accountAdd(input)),
        [WS_METHODS.assistantInboxAccountsRemove]: (input) =>
          inboxRpc(WS_METHODS.assistantInboxAccountsRemove, assistantInbox.accountRemove(input)),
        [WS_METHODS.assistantInboxAccountsSetDefault]: (input) =>
          inboxRpc(
            WS_METHODS.assistantInboxAccountsSetDefault,
            assistantInbox.accountSetDefault(input.accountKey),
          ),
        [WS_METHODS.assistantInboxAccountsLoginStart]: (input) =>
          inboxRpc(
            WS_METHODS.assistantInboxAccountsLoginStart,
            assistantInbox.accountLoginStart(input),
          ),
        [WS_METHODS.assistantInboxAccountsLoginFinish]: (input) =>
          inboxRpc(
            WS_METHODS.assistantInboxAccountsLoginFinish,
            assistantInbox.accountLoginFinish(input),
          ),
        [WS_METHODS.assistantInboxAccountsLogout]: (input) =>
          inboxRpc(
            WS_METHODS.assistantInboxAccountsLogout,
            assistantInbox.accountLogout(input.accountKey),
          ),
        [WS_METHODS.deviceConfigure]: (input) =>
          observeRpcEffect(
            WS_METHODS.deviceConfigure,
            // Device support and agent device access are settings a limited device may not
            // change (see the settings patch rules); this request writes them directly.
            Effect.gen(function* () {
              if (
                runtimeModeCeiling !== undefined &&
                !currentSession.scopes.includes(AuthTerminalOperateScope) &&
                (input.enabled !== undefined || input.agentAccessEnabled !== undefined)
              ) {
                const current = yield* serverSettings.getSettings.pipe(
                  Effect.mapError(
                    (cause) =>
                      new DeviceOperationError({
                        operation: "configure",
                        reason: "settings_failed",
                        cause,
                      }),
                  ),
                );
                if (deviceConfigureGuardedChanges(input, current).length > 0) {
                  return yield* authorizationError(AuthTerminalOperateScope);
                }
              }
              return yield* deviceService.configure(input);
            }),
            { "rpc.aggregate": "device" },
          ),
        [WS_METHODS.deviceTestHost]: (input) =>
          observeRpcEffect(WS_METHODS.deviceTestHost, deviceService.testHost(input), {
            "rpc.aggregate": "device",
          }),
        [WS_METHODS.deviceList]: (input) =>
          observeRpcEffect(
            WS_METHODS.deviceList,
            input.updateTool
              ? deviceService.updateTool(input.updateTool)
              : input.retryHostId
                ? deviceService.retryHost(input.retryHostId)
                : input.inspectOnly
                  ? deviceService.inspect
                  : deviceService.list,
            {
              "rpc.aggregate": "device",
            },
          ),
        [WS_METHODS.deviceOpen]: (input) =>
          observeRpcEffect(WS_METHODS.deviceOpen, deviceService.open(input), {
            "rpc.aggregate": "device",
          }),
        [WS_METHODS.deviceClose]: (input) =>
          observeRpcEffect(WS_METHODS.deviceClose, deviceService.close(input), {
            "rpc.aggregate": "device",
          }),
        [WS_METHODS.deviceShutdown]: (input) =>
          observeRpcEffect(WS_METHODS.deviceShutdown, deviceService.shutdown(input), {
            "rpc.aggregate": "device",
          }),
        [WS_METHODS.deviceDetail]: (input) =>
          observeRpcEffect(WS_METHODS.deviceDetail, deviceService.detail(input), {
            "rpc.aggregate": "device",
          }),
        [WS_METHODS.deviceAction]: (input) =>
          observeRpcEffect(WS_METHODS.deviceAction, deviceService.action(input), {
            "rpc.aggregate": "device",
          }),
        [WS_METHODS.subscribeDeviceState]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeDeviceState,
            DeviceService.stateStream(deviceService),
            { "rpc.aggregate": "device" },
          ),
        [WS_METHODS.subscribeDiscoveredLocalServers]: (input) =>
          observeRpcStream(
            WS_METHODS.subscribeDiscoveredLocalServers,
            Stream.callback<DiscoveredLocalServerList>((queue) =>
              Effect.gen(function* () {
                // The server fetches every configured URL, path and query included, from this
                // machine, so a session that cannot operate does not get to name any.
                const configuredUrls = workspaceOnly ? [] : (input.configuredUrls ?? []);
                yield* portDiscovery.retain;
                const initial = yield* portDiscovery.scan(configuredUrls);
                const initialScannedAt = DateTime.formatIso(yield* DateTime.now);
                yield* Queue.offer(queue, {
                  servers: initial,
                  scannedAt: initialScannedAt,
                  configuredUrlProbing: true,
                });
                yield* portDiscovery.subscribe(
                  { configuredUrls, initialSnapshot: initial },
                  (servers) =>
                    Effect.gen(function* () {
                      const scannedAt = DateTime.formatIso(yield* DateTime.now);
                      yield* Queue.offer(queue, {
                        servers,
                        scannedAt,
                        configuredUrlProbing: true,
                      });
                    }),
                );
              }),
            ),
            { "rpc.aggregate": "preview" },
          ),
        [WS_METHODS.subscribeServerConfig]: (input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeServerConfig,
            Effect.gen(function* () {
              const usageLimitsCommand = input.usageLimitsCommand === true;
              const config = yield* loadServerConfig({ usageLimitsCommand });
              const keybindingsUpdates = keybindings.streamChanges.pipe(
                Stream.map((event) => ({
                  version: 1 as const,
                  type: "keybindingsUpdated" as const,
                  payload: {
                    keybindings: event.keybindings,
                    issues: event.issues,
                  },
                })),
              );
              const providerLists = Stream.zipLatestWith(
                // The registry stream carries changes only. Seed it with the current
                // providers so a source refresh that lands before any provider change
                // still pairs up and reaches the client.
                Stream.concat(
                  Stream.fromEffect(providerRegistry.getProviders),
                  providerRegistry.streamChanges,
                ),
                usageLimitSources.streamChanges.pipe(
                  // Quota updates already have their own stream. Republish the model
                  // catalog only when the set of providers offered the command changes.
                  Stream.changesWith(
                    usageLimitsCommand ? sameUsageLimitCommandCoverage : () => true,
                  ),
                ),
                (providers, sources) =>
                  providersForClient(
                    usageLimitsCommand ? withUsageLimitsCommands(providers, sources) : providers,
                  ),
              ).pipe(
                // Both sides replay their current value, so the first pairing normally
                // repeats the snapshot the client already holds. Compare against that
                // snapshot rather than dropping blindly: a refresh that landed between
                // the snapshot and the subscription still goes out.
                (updates) => Stream.concat(Stream.make(config.providers), updates),
                Stream.changesWith(
                  (previous, next) => JSON.stringify(previous) === JSON.stringify(next),
                ),
                Stream.drop(1),
                Stream.debounce(Duration.millis(PROVIDER_STATUS_DEBOUNCE_MS)),
              );
              const providerStatuses =
                input.providerStatusPatches === true
                  ? providerLists.pipe(
                      Stream.mapAccum(
                        () => config.providers,
                        (previous, next) => {
                          const previousById = new Map(previous.map((p) => [p.instanceId, p]));
                          const changed = next.filter(
                            (p) =>
                              JSON.stringify(p) !== JSON.stringify(previousById.get(p.instanceId)),
                          );
                          const instanceIds = next.map((p) => p.instanceId);
                          if (
                            changed.length === 0 &&
                            previous.length === instanceIds.length &&
                            instanceIds.every((id, i) => id === previous[i]?.instanceId)
                          ) {
                            return [previous, []];
                          }
                          const patch: ServerConfigStreamEvent = {
                            version: 1,
                            type: "providerStatusesPatched",
                            payload: { instanceIds, changed },
                          };
                          return [next, [patch]];
                        },
                      ),
                    )
                  : providerLists.pipe(
                      Stream.map((providers): ServerConfigStreamEvent => ({
                        version: 1,
                        type: "providerStatuses",
                        payload: { providers },
                      })),
                    );
              // The only source of published themes: the stream emits the
              // current set before any change, so the snapshot carrying it too
              // would just send every client the same array twice per connect.
              // Gated on the subscriber's capability flag because an
              // already-shipped client decodes this stream against the old
              // event union and its whole config subscription dies on an
              // unknown member.
              const environmentThemeUpdates =
                input.environmentThemes === true
                  ? environmentTheme.streamChanges.pipe(
                      Stream.map((themes) => ({
                        version: 1 as const,
                        type: "environmentThemesUpdated" as const,
                        payload: { themes },
                      })),
                    )
                  : Stream.empty;
              // Same gate as themes: an older client dies on an unknown event.
              const usageLimitSourceUpdates =
                input.usageLimitSources === true
                  ? usageLimitSources.streamChanges.pipe(
                      Stream.map((sources) => ({
                        version: 1 as const,
                        type: "usageLimitSourcesUpdated" as const,
                        payload: {
                          sources: workspaceOnly
                            ? projectUsageLimitSourcesForReadOnlyClient(sources)
                            : sources,
                        },
                      })),
                    )
                  : Stream.empty;
              const settingsUpdates = serverSettings.streamChanges.pipe(
                Stream.map((settings) => settingsForClient(settings)),
                Stream.map((settings) => ({
                  version: 1 as const,
                  type: "settingsUpdated" as const,
                  payload: { settings },
                })),
              );

              const liveUpdates = Stream.merge(
                keybindingsUpdates,
                Stream.merge(
                  providerStatuses,
                  Stream.merge(
                    settingsUpdates,
                    Stream.merge(environmentThemeUpdates, usageLimitSourceUpdates),
                  ),
                ),
              );

              return Stream.concat(
                Stream.make({ version: 1 as const, type: "snapshot" as const, config }),
                liveUpdates,
              );
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.subscribeServerLifecycle]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeServerLifecycle,
            Effect.gen(function* () {
              const liveBuffer = yield* Queue.unbounded<ServerLifecycleStreamEvent>();
              yield* Effect.forkScoped(
                lifecycleEvents.stream.pipe(
                  Stream.runForEach((event) => Queue.offer(liveBuffer, event)),
                ),
                { startImmediately: true },
              );
              const snapshot = yield* lifecycleEvents.snapshot;
              const snapshotEvents = Array.from(snapshot.events).toSorted(
                (left, right) => left.sequence - right.sequence,
              );
              const liveEvents = Stream.fromQueue(liveBuffer).pipe(
                Stream.filter((event) => event.sequence > snapshot.sequence),
              );
              const events = Stream.concat(Stream.fromIterable(snapshotEvents), liveEvents);
              return workspaceOnly
                ? events.pipe(Stream.map(projectServerLifecycleEventForReadOnlyClient))
                : events;
            }),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.threadProposalSubmit]: (input) =>
          observeRpcEffect(
            WS_METHODS.threadProposalSubmit,
            proposalRpc(
              Effect.gen(function* () {
                const text = normalizeProposalText(input.text);
                const validation = validateProposalText(text);
                if (!validation.ok) {
                  return yield* proposalError(
                    "invalid_text",
                    "The suggestion text is not allowed.",
                    validation.reason,
                  );
                }
                // A link to project memory would be rewritten when the turn starts.
                if (!resolveProjectMemoryReferences({ text, records: [] }).ok) {
                  return yield* proposalError(
                    "invalid_text",
                    "The suggestion text is not allowed.",
                    "memory-reference",
                  );
                }
                yield* loadProposalThread(proposalReaders, input.threadId);
                const self = (yield* sessions.listActive()).find(
                  (candidate) => candidate.sessionId === currentSessionId,
                );
                const label = self?.client.label;
                if (self === undefined || label === undefined) {
                  return yield* proposalError(
                    "unavailable",
                    "This device has no name on its pairing link.",
                  );
                }
                const proposalId = ThreadProposalId.make(yield* crypto.randomUUIDv4);
                const result = yield* threadProposals.submit({
                  proposalId,
                  threadId: input.threadId,
                  text,
                  sessionId: currentSessionId,
                  label,
                  pairedAt: DateTime.formatIso(self.issuedAt),
                });
                if (result._tag === "limit") {
                  return yield* result.limit === "pending"
                    ? proposalError("pending_limit", "Too many suggestions are waiting.")
                    : proposalError("rate_limit", "Too many suggestions in the last hour.");
                }
                return toProposalView(result.proposal);
              }),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [WS_METHODS.threadProposalWithdraw]: (input) =>
          observeRpcEffect(
            WS_METHODS.threadProposalWithdraw,
            proposalRpc(
              threadProposals
                .withdraw({ proposalId: input.proposalId, sessionId: currentSessionId })
                .pipe(
                  Effect.flatMap((result) => {
                    switch (result._tag) {
                      case "withdrawn":
                        return Effect.void;
                      case "not-found":
                        return Effect.fail(proposalError("not_found", "No such suggestion."));
                      case "not-yours":
                        return Effect.fail(
                          proposalError(
                            "not_yours",
                            "Only the device that suggested it can withdraw it.",
                          ),
                        );
                      case "not-pending":
                        return Effect.fail(
                          proposalError("already_resolved", "The suggestion was already decided."),
                        );
                    }
                  }),
                ),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [WS_METHODS.threadProposalResolve]: (input) =>
          observeRpcEffect(
            WS_METHODS.threadProposalResolve,
            proposalRpc(
              Effect.gen(function* () {
                const found = yield* threadProposals.get(input.proposalId);
                if (Option.isNone(found)) {
                  return yield* proposalError("not_found", "No such suggestion.");
                }
                const record = found.value;
                if (record.threadId !== input.threadId) {
                  return yield* proposalError(
                    "thread_mismatch",
                    "The suggestion is for another thread.",
                  );
                }
                if (record.status !== "pending") {
                  return yield* proposalError(
                    "already_resolved",
                    "The suggestion was already decided.",
                  );
                }
                if (input.decision === "reject") {
                  const rejected = yield* threadProposals.reject({
                    proposalId: record.proposalId,
                    threadId: record.threadId,
                    resolvedBySessionId: currentSessionId,
                  });
                  // Declined replies are marked settled on the exchange, so the same reply is not
                  // offered again; it stays in the inbox, and a later reply is a new question.
                  if (
                    Option.isSome(rejected) &&
                    record.source === "assistant" &&
                    record.exchangeId !== null &&
                    record.replyN !== null
                  ) {
                    yield* assistantInbox.repository.settleWake(record.exchangeId, record.replyN);
                  }
                  return yield* Option.match(rejected, {
                    onNone: () =>
                      Effect.fail(
                        proposalError("already_resolved", "The suggestion was already decided."),
                      ),
                    onSome: (row) => Effect.succeed(toProposalView(row)),
                  });
                }
                return yield* record.source === "assistant"
                  ? acceptAssistantProposal(record, input)
                  : acceptProposal(record, input);
              }),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [WS_METHODS.subscribeThreadProposals]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeThreadProposals,
            threadProposals.subscribe.pipe(
              // A proposal whose device was revoked or expired is not offered for approval.
              Effect.flatMap(({ snapshot, changes }) =>
                Effect.forEach(
                  [
                    ...new Set(
                      snapshot
                        .filter((record) => record.source === "device")
                        .map((record) => record.submittedBySessionId),
                    ),
                  ],
                  (sessionId) =>
                    sessions.isLive(AuthSessionId.make(sessionId)).pipe(
                      Effect.orElseSucceed(() => false),
                      Effect.map((live) => [sessionId, live] as const),
                    ),
                ).pipe(
                  Effect.map((liveness) => {
                    const dead = new Set(liveness.flatMap(([id, live]) => (live ? [] : [id])));
                    return {
                      snapshot: snapshot.filter(
                        (record) =>
                          proposalVisible(record) &&
                          (record.source === "assistant" || !dead.has(record.submittedBySessionId)),
                      ),
                      changes: changes.pipe(Stream.filter(proposalVisible)),
                    };
                  }),
                ),
              ),
              Effect.map(({ snapshot, changes }) =>
                Stream.concat(
                  Stream.make({
                    type: "snapshot" as const,
                    proposals: snapshot.map(toProposalView),
                  }),
                  changes.pipe(
                    Stream.map((record) => ({
                      type: "upserted" as const,
                      proposal: toProposalView(record),
                    })),
                  ),
                ),
              ),
              Effect.mapError(() => proposalError("unavailable", "Suggestions are unavailable.")),
            ),
            { "rpc.aggregate": "orchestration" },
          ),
        [WS_METHODS.subscribeAuthAccess]: (_input) =>
          observeRpcStreamEffect(
            WS_METHODS.subscribeAuthAccess,
            Effect.gen(function* () {
              const initialSnapshot = yield* loadAuthAccessSnapshot();
              const revisionRef = yield* Ref.make(1);
              const accessChanges: Stream.Stream<
                PairingGrantStore.BootstrapCredentialChange | SessionStore.SessionCredentialChange
              > = Stream.merge(bootstrapCredentials.streamChanges, sessions.streamChanges);

              const liveEvents: Stream.Stream<AuthAccessStreamEvent> = accessChanges.pipe(
                Stream.mapEffect((change) =>
                  Ref.updateAndGet(revisionRef, (revision) => revision + 1).pipe(
                    Effect.map((revision) =>
                      toAuthAccessStreamEvent(change, revision, currentSessionId),
                    ),
                  ),
                ),
              );

              return Stream.concat(
                Stream.make({
                  version: 1 as const,
                  revision: 1,
                  type: "snapshot" as const,
                  payload: initialSnapshot,
                }),
                liveEvents,
              );
            }),
            { "rpc.aggregate": "auth" },
          ),
        [WS_METHODS.subscribeBackgroundPolicy]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeBackgroundPolicy,
            Stream.unwrap(
              Effect.map(backgroundPolicy.subscribe, ({ latest, changes }) =>
                Stream.concat(Stream.make(latest), changes),
              ),
            ),
            { "rpc.aggregate": "server" },
          ),
        [WS_METHODS.subscribeResourceTelemetry]: (_input) =>
          observeRpcStream(
            WS_METHODS.subscribeResourceTelemetry,
            Stream.unwrap(
              Effect.map(resourceTelemetry.subscribe, ({ latest, changes }) =>
                Stream.concat(Stream.make(latest), changes).pipe(
                  Stream.map((snapshot) =>
                    workspaceOnly
                      ? { ...snapshot, processes: snapshot.processes.map(withExecutableNameOnly) }
                      : snapshot,
                  ),
                ),
              ),
            ),
            { "rpc.aggregate": "server" },
          ),
      });
      return authorizeWsRpcHandlers(currentSession.scopes, handlers);
    }),
  );

export const websocketRpcRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const previewAutomationBroker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const baseServerSelfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
    const config = yield* ServerConfig.ServerConfig;
    const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
    const serverSelfUpdate = yield* ServerSelfUpdate.withRunningThreadContinuation({
      mode: config.mode,
      selfUpdate: baseServerSelfUpdate,
      prepare: startup.markRunningProviderSessionsForContinuation.pipe(
        Effect.mapError(
          (cause) =>
            new ServerSelfUpdateError({
              reason: "Could not prepare running threads to continue after the update.",
              cause,
            }),
        ),
      ),
      clear: (threadIds) =>
        startup.clearProviderSessionContinuationMarkers(threadIds).pipe(
          Effect.mapError(
            (cause) =>
              new ServerSelfUpdateError({
                reason: "Could not clear thread continuation markers after the update failed.",
                cause,
              }),
          ),
        ),
    });
    const pullRequests = yield* PullRequestService.PullRequestService;
    const crew = yield* CrewService.CrewService;
    const projectMemoryAnalyser = yield* ProjectMemoryAnalyser.ProjectMemoryAnalyser;
    const sql = yield* SqlClient.SqlClient;
    const orchestrationEventStore = yield* OrchestrationEventStore;
    return HttpRouter.add(
      "GET",
      "/ws",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const analytics = yield* AnalyticsService.AnalyticsService;
        const session = yield* serverAuth.authenticateWebSocketUpgrade(request).pipe(
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(
              EnvironmentAuth.serverAuthCredentialReason(error),
              EnvironmentAuth.serverAuthDpopFailureReason(error),
            ),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("internal_error", error),
          ),
        );
        const clientOrigin = readClientConnectionOrigin(request);
        const clientAnalyticsProps = readClientAnalyticsProps(request);
        yield* sessions.recordClientConnection(session.sessionId, clientOrigin);
        yield* analytics.record("client.connected", clientAnalyticsProps);
        const rpcWebSocketHttpEffect = yield* Effect.gen(function* () {
          const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
          yield* RpcServer.make(WsRpcGroup, { disableTracing: true }).pipe(
            Effect.provideService(RpcServer.Protocol, withTerminalOutputWindow(protocol)),
            Effect.forkScoped,
          );
          // @effect-diagnostics-next-line returnEffectInGen:off
          return httpEffect;
        }).pipe(
          Effect.provide(
            makeWsRpcLayer(
              session,
              clientOrigin,
              clientAnalyticsProps,
              previewAutomationBroker,
            ).pipe(
              Layer.provideMerge(RpcSerialization.layerJson),
              Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
              Layer.provide(Layer.succeed(OrchestrationEventStore, orchestrationEventStore)),
              Layer.provide(AgentSessionScanner.layer),
              Layer.provide(ProviderMaintenanceRunner.layer),
              Layer.provide(npmCliLayer),
              Layer.provide(Layer.succeed(ServerSelfUpdate.ServerSelfUpdate, serverSelfUpdate)),
              // One server-lifetime service means clients share the same PR caches, and a WS
              // mutation invalidates the HTTP diff cache that every client reads from.
              Layer.provide(Layer.succeed(PullRequestService.PullRequestService, pullRequests)),
              // The crew service owns the running tasks, so every connection uses the one the MCP tools use.
              Layer.provide(Layer.succeed(CrewService.CrewService, crew)),
              // One analyser per server, so overlapping runs from different clients queue.
              Layer.provide(
                Layer.succeed(ProjectMemoryAnalyser.ProjectMemoryAnalyser, projectMemoryAnalyser),
              ),
              Layer.provide(
                SourceControlDiscovery.layer.pipe(
                  Layer.provide(
                    SourceControlProviderRegistry.layer.pipe(
                      Layer.provide(
                        Layer.mergeAll(
                          AzureDevOpsCli.layer,
                          BitbucketApi.layer,
                          GitHubCli.layer,
                          GitLabCli.layer,
                          ForgejoCli.layer,
                        ),
                      ),
                      Layer.provideMerge(GitVcsDriver.layer),
                      Layer.provide(
                        VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer)),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
        return yield* Effect.acquireUseRelease(
          sessions.markConnected(session.sessionId),
          () => rpcWebSocketHttpEffect,
          () => sessions.markDisconnected(session.sessionId),
        );
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
        }),
      ),
    );
  }),
);
