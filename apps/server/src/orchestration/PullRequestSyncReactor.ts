import { siblingPullRequestUrl } from "@t3tools/shared/changeRequestUrl";
import {
  CommandId,
  PullRequestUnavailableError,
  type PullRequestSummary,
  type ThreadPullRequestKey,
  type ThreadPullRequestLink,
  type ThreadPullRequestSnapshot,
  type ThreadPullRequestStack,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import {
  threadPullRequestKeyOf,
  normalizeThreadPullRequestKey,
  threadPullRequestKeysEqual,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import { isPermanentPullRequestFailure } from "../pullRequest/pullRequestServiceSupport.ts";
import { forkParked } from "../serverActivation.ts";
import * as OrchestrationEngine from "./Services/OrchestrationEngine.ts";
import * as ProjectionSnapshotQuery from "./Services/ProjectionSnapshotQuery.ts";

// An hourly probe still discovers host-side recovery while bounding persistent failure work.
const MAX_FAILURE_DELAY_MS = 60 * 60 * 1_000;
const INITIAL_FAILURE_DELAY_MS = 60 * 1_000;

// A missing or refused pull request rarely comes back, so a repeated answer is checked daily.
const PERMANENT_FAILURE_LIMIT = 3;
const PERMANENT_FAILURE_DELAY_MS = 24 * 60 * 60 * 1_000;

const SLOW_SYNC_INTERVAL_MS = 15 * 60 * 1_000;

type SnapshotFields = Omit<ThreadPullRequestSnapshot, "syncedAt">;

interface SyncFailure {
  readonly fingerprint: string;
  readonly delay: number;
  readonly retryAt: number;
  /** How many times in a row this same permanent failure was the answer. */
  readonly permanentCount: number;
}

interface LinkEntry {
  readonly thread: ProjectionSnapshotQuery.ProjectionThreadPullRequests;
  readonly link: ThreadPullRequestLink;
}

function snapshotFieldsOf(summary: PullRequestSummary): SnapshotFields {
  return {
    state: summary.state,
    title: summary.title,
    headBranch: summary.headBranch,
    baseBranch: summary.baseBranch,
    isDraft: summary.isDraft ?? false,
    updatedAt: summary.updatedAt,
    closedAt: summary.closedAt ?? null,
    mergedAt: summary.mergedAt ?? null,
    ...(summary.author === undefined ? {} : { author: summary.author }),
    ...(summary.additions === undefined ? {} : { additions: summary.additions }),
    ...(summary.deletions === undefined ? {} : { deletions: summary.deletions }),
    ...(summary.changedFiles === undefined ? {} : { changedFiles: summary.changedFiles }),
    ...(summary.reviewDecision === undefined ? {} : { reviewDecision: summary.reviewDecision }),
    ...(summary.checksState === undefined ? {} : { checksState: summary.checksState }),
    ...(summary.mergeability === undefined ? {} : { mergeability: summary.mergeability }),
  };
}

function snapshotFieldsEqual(left: SnapshotFields, right: SnapshotFields): boolean {
  return (
    left.state === right.state &&
    left.title === right.title &&
    left.headBranch === right.headBranch &&
    left.baseBranch === right.baseBranch &&
    left.isDraft === right.isDraft &&
    left.updatedAt === right.updatedAt &&
    (left.closedAt ?? null) === (right.closedAt ?? null) &&
    (left.mergedAt ?? null) === (right.mergedAt ?? null) &&
    (left.author?.login ?? null) === (right.author?.login ?? null) &&
    (left.author?.avatarUrl ?? null) === (right.author?.avatarUrl ?? null) &&
    left.additions === right.additions &&
    left.deletions === right.deletions &&
    left.changedFiles === right.changedFiles &&
    (left.reviewDecision ?? null) === (right.reviewDecision ?? null) &&
    (left.checksState ?? null) === (right.checksState ?? null) &&
    left.mergeability === right.mergeability
  );
}

function stacksEqual(
  left: ThreadPullRequestStack | null,
  right: ThreadPullRequestStack | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.kind === right.kind &&
    left.id === right.id &&
    left.number === right.number &&
    left.url === right.url &&
    left.base === right.base &&
    left.layers.length === right.layers.length &&
    left.layers.every((layer, index) => {
      const other = right.layers[index]!;
      return (
        layer.number === other.number &&
        layer.headBranch === other.headBranch &&
        layer.state === other.state
      );
    })
  );
}

function isUnsettled(thread: ProjectionSnapshotQuery.ProjectionThreadPullRequests): boolean {
  return thread.settledOverride !== "settled" && thread.settledAt === null;
}

/**
 * Keeps every thread ↔ pull request link's host snapshot current. One sweep a minute reads
 * only the active threads that have links, groups visible links by pull request so the host
 * is asked once per PR no matter how many threads share it, and writes back only what
 * changed. Native stacks the host reports are auto-linked to the thread as `source: "stack"`.
 */
export class PullRequestSyncReactor extends Context.Service<
  PullRequestSyncReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly drain: Effect.Effect<void>;
    /** Force the next sweep to re-read this pull request, even when its snapshot is terminal. */
    readonly requestSync: (key: ThreadPullRequestKey) => Effect.Effect<void>;
  }
>()("t3/orchestration/PullRequestSyncReactor") {}

/** @public Service construction is part of the canonical Effect module API. */
export const make = Effect.gen(function* () {
  const engine = yield* OrchestrationEngine.OrchestrationEngineService;
  const snapshots = yield* ProjectionSnapshotQuery.ProjectionSnapshotQuery;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const crypto = yield* Crypto.Crypto;

  const lastSyncedAt = new Map<string, number>();
  const failures = new Map<string, SyncFailure>();
  const stackFailures = new Map<string, SyncFailure>();
  const keyProjects = new Map<string, ReadonlySet<string>>();
  const linkIdentities = new Map<string, string>();
  const isUnavailable = Schema.is(PullRequestUnavailableError);
  const recordFailure = <E>(key: string, cause: Cause.Cause<E>, target = failures) =>
    Effect.gen(function* () {
      if (Cause.hasInterruptsOnly(cause)) return yield* Effect.failCause(cause);
      const error = Cause.squash(cause);
      // Error messages identify the cause without including trace locations that change per call.
      const fingerprint = error instanceof Error ? `${error.name}:${error.message}` : String(error);
      const previous = target.get(key);
      const delay =
        isUnavailable(error) && error.reason === "provider-unsupported"
          ? MAX_FAILURE_DELAY_MS
          : Math.min(
              MAX_FAILURE_DELAY_MS,
              previous === undefined ? INITIAL_FAILURE_DELAY_MS : previous.delay * 2,
            );
      // Only the pull request's own read: a stack read can be refused while the summary works.
      const permanentCount =
        target === failures && isPermanentPullRequestFailure(error)
          ? (previous?.fingerprint === fingerprint ? previous.permanentCount : 0) + 1
          : 0;
      // `delay` keeps its usual growth, so a later transient failure backs off as it always has.
      const wait = permanentCount >= PERMANENT_FAILURE_LIMIT ? PERMANENT_FAILURE_DELAY_MS : delay;
      const now = yield* DateTime.now;
      target.set(key, {
        fingerprint,
        delay,
        retryAt: DateTime.toEpochMillis(now) + wait,
        permanentCount,
      });
      yield* (previous?.fingerprint === fingerprint ? Effect.logDebug : Effect.logWarning)(
        "pull request sync skipped",
        { key, reason: fingerprint },
      );
    });
  const requested = new Map<string, number>();
  let requestGeneration = 0;
  const retryStacks = new Set<string>();

  const isDue = (key: string, entries: ReadonlyArray<LinkEntry>, nowMs: number): boolean => {
    // An explicit refresh skips the failure backoff; the periodic sweep honors it.
    if (requested.has(key)) return true;
    const failure = failures.get(key);
    if (failure !== undefined && nowMs < failure.retryAt) return false;
    if (retryStacks.has(key) && nowMs >= (stackFailures.get(key)?.retryAt ?? 0)) return true;
    if (entries.some((entry) => entry.link.snapshot === null)) return true;
    if (entries.every((entry) => entry.link.snapshot?.state === "merged")) return false;
    if (entries.some((entry) => entry.link.snapshot?.state === "open" && isUnsettled(entry.thread)))
      return true;
    // Closed requests can reopen on the host, including after the thread settles.
    const last = lastSyncedAt.get(key);
    return last === undefined || nowMs - last >= SLOW_SYNC_INTERVAL_MS;
  };

  const logSkipped =
    (message: string, fields: Record<string, unknown>) =>
    <E>(cause: Cause.Cause<E>): Effect.Effect<void, E> =>
      Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.logWarning(message, fields);

  const sweep = Effect.fn("PullRequestSyncReactor.sweep")(function* (requestedKey?: string) {
    const threads = yield* snapshots.listThreadsWithPullRequests();
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const nowIso = DateTime.formatIso(now);

    const groups = new Map<string, Array<LinkEntry>>();
    for (const thread of threads) {
      for (const link of visibleThreadPullRequests(thread.pullRequests)) {
        const key = threadPullRequestKeyOf(link);
        const entries = groups.get(key) ?? [];
        entries.push({ thread, link });
        groups.set(key, entries);
      }
    }

    for (const [key, entries] of groups) {
      const identity = entries
        .map(({ thread, link }) =>
          [thread.id, thread.projectId, link.url, link.source, link.linkedAt].join("\u0000"),
        )
        .sort()
        .join("\n");
      if (linkIdentities.get(key) !== identity) {
        failures.delete(key);
        stackFailures.delete(key);
      }
      linkIdentities.set(key, identity);
      keyProjects.set(key, new Set(entries.map(({ thread }) => thread.projectId)));
    }
    for (const key of linkIdentities.keys())
      if (!groups.has(key)) {
        linkIdentities.delete(key);
        keyProjects.delete(key);
        failures.delete(key);
        stackFailures.delete(key);
      }
    for (const key of lastSyncedAt.keys()) if (!groups.has(key)) lastSyncedAt.delete(key);
    for (const key of retryStacks) if (!groups.has(key)) retryStacks.delete(key);
    for (const key of requested.keys()) if (!groups.has(key)) requested.delete(key);

    // Layers auto-linked this sweep, so two links of one thread that share a
    // stack do not both try to add the same sibling.
    const linkedThisSweep = new Set<string>();
    const persistence = yield* Semaphore.make(1);

    const syncEntry = Effect.fn("PullRequestSyncReactor.syncEntry")(function* (
      entry: LinkEntry,
      fields: SnapshotFields,
      fetchedStack: { readonly stack: ThreadPullRequestStack | null } | null,
    ) {
      const { thread, link } = entry;
      const nextStack = fetchedStack === null ? link.stack : fetchedStack.stack;
      const changed =
        link.snapshot === null ||
        !snapshotFieldsEqual(link.snapshot, fields) ||
        !stacksEqual(link.stack, nextStack);
      // Persist discovered siblings before a terminal snapshot can trigger settlement.
      for (const layer of fetchedStack?.stack?.layers ?? []) {
        const layerKey = {
          host: normalizeThreadPullRequestKey(link).host,
          repository: link.repository,
          number: layer.number,
        };
        const dedupeKey = `${thread.id}:${threadPullRequestKeyOf(layerKey)}`;
        if (linkedThisSweep.has(dedupeKey)) continue;
        // Tombstones count as present: a dismissed layer is never re-added.
        if (
          thread.pullRequests.some((existing) => threadPullRequestKeysEqual(existing, layerKey))
        ) {
          continue;
        }
        const url = siblingPullRequestUrl(link.url, layer.number);
        if (url === null) continue;
        const uuid = yield* crypto.randomUUIDv4;
        yield* engine.dispatch({
          type: "thread.pull-request.link",
          commandId: CommandId.make(`server:pr-stack-link:${thread.id}:${uuid}`),
          threadId: thread.id,
          ...layerKey,
          url,
          source: "stack",
        });
        linkedThisSweep.add(dedupeKey);
      }
      if (changed) {
        const uuid = yield* crypto.randomUUIDv4;
        yield* engine.dispatch({
          type: "thread.pull-request-link.sync",
          commandId: CommandId.make(`server:pr-sync:${thread.id}:${uuid}`),
          threadId: thread.id,
          host: normalizeThreadPullRequestKey(link).host,
          repository: link.repository,
          number: link.number,
          snapshot: { ...fields, syncedAt: nowIso },
          stack: nextStack,
        });
      }
    });

    const syncGroup = Effect.fn("PullRequestSyncReactor.syncGroup")(function* (
      key: string,
      entries: ReadonlyArray<LinkEntry>,
    ) {
      const first = entries[0]!;
      const ref = {
        projectId: first.thread.projectId,
        host: normalizeThreadPullRequestKey(first.link).host,
        repository: first.link.repository,
        number: first.link.number,
      };
      const generation = requested.get(key);
      if (generation !== undefined) {
        // This attempt answers the refresh even if a read fails, so a failing key goes back to
        // its backoff. A refresh requested while the reads are in flight gets a new generation.
        requested.delete(key);
        yield* pullRequests.invalidate({ reference: ref });
      }
      const summary = yield* pullRequests.summary(ref, { recoverTransientFailure: false });
      const fields = snapshotFieldsOf(summary);
      const needsStack =
        generation !== undefined ||
        retryStacks.has(key) ||
        entries.some(
          (entry) =>
            entry.link.snapshot === null || !snapshotFieldsEqual(entry.link.snapshot, fields),
        );
      const fetchedStack =
        needsStack && (generation !== undefined || nowMs >= (stackFailures.get(key)?.retryAt ?? 0))
          ? yield* pullRequests.stack(ref, { includeDetails: false }).pipe(
              Effect.map((stack) => ({
                stack: stack === null ? null : ({ kind: "native", ...stack } as const),
              })),
              // A failing stack read backs off like any other failed read of this key.
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) => recordFailure(key, cause, stackFailures).pipe(Effect.as(null)),
              ),
            )
          : null;
      if (needsStack) {
        if (fetchedStack === null) {
          retryStacks.add(key);
          // Terminal snapshots wait until siblings are linked before settlement.
          if (fields.state !== "open") {
            const failure = stackFailures.get(key);
            if (failure !== undefined) failures.set(key, failure);
            return;
          }
        } else {
          retryStacks.delete(key);
          stackFailures.delete(key);
        }
      }
      // The host answered, so the cadence clock ticks even if a dispatch below is rejected.
      lastSyncedAt.set(key, nowMs);
      // One failed sweep backs the key off once, however many of its links failed.
      let persistenceFailure: Cause.Cause<Effect.Error<ReturnType<typeof syncEntry>>> | undefined;
      yield* Effect.forEach(
        entries,
        (entry) =>
          syncEntry(entry, fields, fetchedStack).pipe(
            persistence.withPermits(1),
            Effect.catchCause((cause) => {
              if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
              retryStacks.add(key);
              persistenceFailure ??= cause;
              return Effect.void;
            }),
          ),
        { discard: true },
      );
      if (persistenceFailure === undefined) failures.delete(key);
      else yield* recordFailure(key, persistenceFailure);
    });

    yield* Effect.forEach(
      groups,
      ([key, entries]) =>
        (requestedKey === undefined || requestedKey === key) && isDue(key, entries, nowMs)
          ? syncGroup(key, entries).pipe(Effect.catchCause((cause) => recordFailure(key, cause)))
          : Effect.void,
      // As wide as one batched summary read, so the sweep's reads on a host arrive together and
      // GitHub answers them in one request rather than one `gh pr view` apiece.
      { concurrency: 25, discard: true },
    );
  });

  const worker = yield* makeDrainableWorker((key: string | undefined) =>
    sweep(key).pipe(Effect.catchCause(logSkipped("pull request sync sweep failed", {}))),
  );

  const start: PullRequestSyncReactor["Service"]["start"] = Effect.fn(
    "PullRequestSyncReactor.start",
  )(function* () {
    const events = yield* engine.subscribeDomainEvents;
    yield* forkParked(
      Stream.runForEach(events, (event) => {
        if (event.type === "thread.pull-request-linked") {
          failures.delete(threadPullRequestKeyOf(event.payload.link));
          stackFailures.delete(threadPullRequestKeyOf(event.payload.link));
          return requestSync(event.payload.link);
        }
        if (
          event.type === "project.meta-updated" &&
          (event.payload.workspaceRoot !== undefined ||
            event.payload.repositoryIdentity !== undefined)
        ) {
          for (const [key, projects] of keyProjects) {
            if (projects.has(event.payload.projectId)) {
              failures.delete(key);
              stackFailures.delete(key);
            }
          }
        }
        return Effect.void;
      }),
    );
    yield* forkParked(
      Effect.gen(function* () {
        yield* worker.enqueue(undefined);
        yield* worker.drain;
      }).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.asVoid),
    );
  });

  const requestSync: PullRequestSyncReactor["Service"]["requestSync"] = (key) =>
    Effect.suspend(() => {
      const syncKey = threadPullRequestKeyOf(key);
      requested.set(syncKey, ++requestGeneration);
      return worker.enqueue(syncKey);
    });

  return { start, drain: worker.drain, requestSync } satisfies PullRequestSyncReactor["Service"];
});

export const layer = Layer.effect(PullRequestSyncReactor, make);
