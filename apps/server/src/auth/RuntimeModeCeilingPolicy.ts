import {
  AuthTerminalOperateScope,
  EnvironmentAuthorizationError,
  RuntimeModeCeilingError,
  capRuntimeMode,
  exceedsRuntimeModeCeiling,
  type ClientOrchestrationCommand,
  type ProjectId,
  type ProviderInstanceId,
  type RuntimeMode,
  type ScheduledPrompt,
  type ScheduledPromptOperation,
  type ServerSettings,
  type ServerSettingsPatch,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

/**
 * A session paired without full access carries a runtime mode ceiling. These helpers apply the
 * one rule the ceiling means everywhere a client request can make an agent act:
 *
 * - something the request *creates or sets* is lowered to the ceiling (as MCP clients already are);
 * - something the request would *move* that already runs above the ceiling is refused, never
 *   silently lowered, because the thread belongs to a device that may hold more authority.
 *
 * Commands the server issues for itself (reactors, the scheduler, recovery) are never passed
 * through here; the request that scheduled them is.
 */

const sameJson = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

// ---------------------------------------------------------------------------------------------
// Thread lookups
// ---------------------------------------------------------------------------------------------

export interface CeilingQueries<E> {
  readonly getThreadShell: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<{ readonly runtimeMode: RuntimeMode }>, E>;
  readonly getProjectShell: (
    projectId: ProjectId,
  ) => Effect.Effect<Option.Option<{ readonly scripts: ReadonlyArray<unknown> }>, E>;
}

const ceilingError = (
  ceiling: RuntimeMode,
  message: string,
  extra?: { readonly requestedMode?: RuntimeMode; readonly threadId?: ThreadId },
) =>
  new RuntimeModeCeilingError({
    message,
    ceiling,
    ...(extra?.requestedMode ? { requestedMode: extra.requestedMode } : {}),
    ...(extra?.threadId ? { threadId: extra.threadId } : {}),
  });

/**
 * Refuses when any of the threads runs above the ceiling. A thread that cannot be read is
 * refused too: the check fails closed. A thread that does not exist is left to the command.
 */
export const assertThreadsWithinCeiling = <E>(
  threadIds: ReadonlyArray<ThreadId>,
  ceiling: RuntimeMode,
  queries: Pick<CeilingQueries<E>, "getThreadShell">,
): Effect.Effect<void, RuntimeModeCeilingError> =>
  Effect.forEach(
    Array.from(new Set(threadIds)),
    (threadId) =>
      queries.getThreadShell(threadId).pipe(
        Effect.mapError(() =>
          ceilingError(ceiling, "Could not verify the thread's runtime mode.", { threadId }),
        ),
        Effect.flatMap((shell) =>
          Option.isSome(shell) && exceedsRuntimeModeCeiling(shell.value.runtimeMode, ceiling)
            ? Effect.fail(
                ceilingError(
                  ceiling,
                  `This device may only run threads up to ${ceiling}. The thread runs in ${shell.value.runtimeMode}.`,
                  { requestedMode: shell.value.runtimeMode, threadId },
                ),
              )
            : Effect.void,
        ),
      ),
    { discard: true },
  );

// ---------------------------------------------------------------------------------------------
// Orchestration commands
// ---------------------------------------------------------------------------------------------

/**
 * The command with every runtime mode it carries lowered to the ceiling, and the existing thread
 * whose agent it would move (a turn, or an answer to the agent's question), if any.
 */
export const planCommandForCeiling = (
  command: ClientOrchestrationCommand,
  ceiling: RuntimeMode,
): {
  readonly command: ClientOrchestrationCommand;
  readonly movesAgentOf: ThreadId | null;
  /** Set for a command kind this policy does not know: it is refused, never passed through. */
  readonly refusedType?: string;
} => {
  switch (command.type) {
    case "thread.create":
      return {
        command: { ...command, runtimeMode: capRuntimeMode(command.runtimeMode, ceiling) },
        movesAgentOf: null,
      };
    case "thread.runtime-mode.set":
      return {
        command: { ...command, runtimeMode: capRuntimeMode(command.runtimeMode, ceiling) },
        movesAgentOf: null,
      };
    case "thread.turn.start": {
      const createThread = command.bootstrap?.createThread;
      const bootstrap = command.bootstrap;
      return {
        command: {
          ...command,
          runtimeMode: capRuntimeMode(command.runtimeMode, ceiling),
          ...(bootstrap && createThread
            ? {
                bootstrap: {
                  ...bootstrap,
                  createThread: {
                    ...createThread,
                    runtimeMode: capRuntimeMode(createThread.runtimeMode, ceiling),
                  },
                },
              }
            : {}),
        },
        // A bootstrap that creates the thread starts it at the lowered mode; otherwise the
        // thread already exists and its own mode, not the one in the command, decides.
        movesAgentOf: createThread ? null : command.threadId,
      };
    }
    case "thread.user-input.respond":
      return { command, movesAgentOf: command.threadId };
    // Every kind below carries no runtime mode and starts no agent turn, so it passes as sent:
    // project and thread bookkeeping, organization (pin, snooze, settle, archive), metadata and
    // pull-request links, the interaction mode (plan or default, not a permission level), the
    // crew of a thread (crew tasks run at their lead thread's mode), interrupting or stopping,
    // dismissing a question (the agent is not messaged), approval decisions (the owner's
    // remote-approval feature), and reverting a thread's history or files.
    case "project.create":
    case "project.meta.update":
    case "project.delete":
    case "thread.delete":
    case "thread.archive":
    case "thread.unarchive":
    case "thread.settle":
    case "thread.unsettle":
    case "thread.snooze":
    case "thread.unsnooze":
    case "thread.pin":
    case "thread.unpin":
    case "thread.pin.reorder":
    case "thread.auto-settle.set":
    case "thread.active.reorder":
    case "thread.meta.update":
    case "thread.pull-request.link":
    case "thread.pull-request.unlink":
    case "thread.crew.set":
    case "thread.interaction-mode.set":
    case "thread.turn.interrupt":
    case "thread.approval.respond":
    case "thread.user-input.dismiss":
    case "thread.checkpoint.revert":
    case "thread.conversation.revert":
    case "thread.session.stop":
      return { command, movesAgentOf: null };
    default: {
      // A kind added to the contract's command union stops compiling here until it is judged.
      const unlisted: never = command;
      return {
        command,
        movesAgentOf: null,
        refusedType: String((unlisted as { readonly type?: unknown }).type),
      };
    }
  }
};

/**
 * The places on disk a client command points the server at. A session with a ceiling may only
 * name places the owner already registered, so `registered` workspaces are judged by the caller
 * against the projects and thread worktrees it knows.
 */
export interface CommandWorkspacePaths {
  /** A project's root, set or moved by the command: it becomes a registered workspace. */
  readonly projectRoots: ReadonlyArray<string>;
  /** A thread's working directory, set by the command: it becomes a registered workspace. */
  readonly worktreePaths: ReadonlyArray<string>;
  /** The repository a bootstrap turn runs git in to prepare a worktree. */
  readonly bootstrapProjectCwds: ReadonlyArray<string>;
}

export const workspacePathsOfCommand = (
  command: ClientOrchestrationCommand,
): CommandWorkspacePaths => {
  const projectRoots: Array<string> = [];
  const worktreePaths: Array<string> = [];
  const bootstrapProjectCwds: Array<string> = [];
  switch (command.type) {
    case "project.create":
      projectRoots.push(command.workspaceRoot);
      break;
    case "project.meta.update":
      if (command.workspaceRoot !== undefined) projectRoots.push(command.workspaceRoot);
      break;
    case "thread.create":
      if (command.worktreePath !== null) worktreePaths.push(command.worktreePath);
      break;
    case "thread.meta.update":
      if (command.worktreePath !== undefined && command.worktreePath !== null) {
        worktreePaths.push(command.worktreePath);
      }
      break;
    case "thread.turn.start": {
      const created = command.bootstrap?.createThread?.worktreePath;
      if (created !== undefined && created !== null) worktreePaths.push(created);
      const prepare = command.bootstrap?.prepareWorktree;
      if (prepare !== undefined) bootstrapProjectCwds.push(prepare.projectCwd);
      break;
    }
    default:
      break;
  }
  return { projectRoots, worktreePaths, bootstrapProjectCwds };
};

export interface CeilingSession {
  readonly runtimeModeCeiling?: RuntimeMode | undefined;
  readonly hasTerminalScope: boolean;
}

/**
 * Lowers or refuses a client command for a session. Sessions without a ceiling pass unchanged.
 * Editing a project's scripts also needs terminal access: a script is a command the server runs.
 */
export const enforceCommandCeiling = <E>(
  command: ClientOrchestrationCommand,
  session: CeilingSession,
  queries: CeilingQueries<E>,
): Effect.Effect<
  ClientOrchestrationCommand,
  RuntimeModeCeilingError | EnvironmentAuthorizationError
> => {
  const ceiling = session.runtimeModeCeiling;
  if (ceiling === undefined) return Effect.succeed(command);
  const plan = planCommandForCeiling(command, ceiling);
  return Effect.gen(function* () {
    if (plan.refusedType !== undefined) {
      return yield* ceilingError(
        ceiling,
        `This device may not send '${plan.refusedType}': the server cannot tell what runtime mode it needs.`,
      );
    }
    if (
      command.type === "project.meta.update" &&
      command.scripts !== undefined &&
      !session.hasTerminalScope
    ) {
      const project = yield* queries
        .getProjectShell(command.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(project) || !sameJson(project.value.scripts, command.scripts)) {
        return yield* new EnvironmentAuthorizationError({
          message: `Changing project scripts needs the ${AuthTerminalOperateScope} scope, which this device was not paired with.`,
          requiredScope: AuthTerminalOperateScope,
        });
      }
    }
    if (plan.movesAgentOf !== null) {
      yield* assertThreadsWithinCeiling([plan.movesAgentOf], ceiling, queries);
    }
    return plan.command;
  });
};

// ---------------------------------------------------------------------------------------------
// Server settings
// ---------------------------------------------------------------------------------------------

export interface SettingsPatchPlan {
  readonly patch: ServerSettingsPatch;
  /** Existing threads a setting in the patch would make the server drive on its own. */
  readonly scheduledThreadIds: ReadonlyArray<ThreadId>;
  /** The patch edits something the server will run as a command, including a provider executable. */
  readonly changesScripts: boolean;
}

export class ScheduledPromptAboveCeilingError {
  readonly _tag = "ScheduledPromptAboveCeilingError";
  readonly promptId: string;
  readonly mode: RuntimeMode;
  constructor(promptId: string, mode: RuntimeMode) {
    this.promptId = promptId;
    this.mode = mode;
  }
}

const effectivePromptMode = (entry: ScheduledPrompt, settings: ServerSettings): RuntimeMode =>
  entry.runtimeMode ??
  resolveProjectSettings(settings, entry.projectId).settings.defaultRuntimeMode;

/** A new or changed prompt pins its mode: absent would inherit a default someone may raise later. */
const pinnedPrompt = (
  entry: ScheduledPrompt,
  settings: ServerSettings,
  ceiling: RuntimeMode,
): ScheduledPrompt => ({
  ...entry,
  runtimeMode: capRuntimeMode(effectivePromptMode(entry, settings), ceiling),
});

const capScheduledPromptOperations = (
  operations: ReadonlyArray<ScheduledPromptOperation>,
  settings: ServerSettings,
  ceiling: RuntimeMode,
): ReadonlyArray<ScheduledPromptOperation> | ScheduledPromptAboveCeilingError => {
  const result: Array<ScheduledPromptOperation> = [];
  for (const operation of operations) {
    if (operation.type === "remove" || operation.type === "removeProject") {
      result.push(operation);
      continue;
    }
    const id = operation.type === "upsert" ? operation.entry.id : operation.id;
    const existing = settings.scheduledPrompts.find((entry) => entry.id === id);
    if (existing && exceedsRuntimeModeCeiling(effectivePromptMode(existing, settings), ceiling)) {
      return new ScheduledPromptAboveCeilingError(id, effectivePromptMode(existing, settings));
    }
    if (operation.type === "upsert") {
      result.push({ type: "upsert", entry: pinnedPrompt(operation.entry, settings, ceiling) });
      continue;
    }
    const inherited =
      existing === undefined
        ? ceiling
        : capRuntimeMode(effectivePromptMode(existing, settings), ceiling);
    const clearsMode = operation.unset?.includes("runtimeMode") === true;
    const requested = clearsMode ? undefined : operation.changes.runtimeMode;
    result.push({
      ...operation,
      ...(operation.unset ? { unset: operation.unset.filter((key) => key !== "runtimeMode") } : {}),
      changes: {
        ...operation.changes,
        runtimeMode: requested === undefined ? inherited : capRuntimeMode(requested, ceiling),
      },
    });
  }
  return result;
};

const capPromptReplacement = (
  entries: ReadonlyArray<ScheduledPrompt>,
  settings: ServerSettings,
  ceiling: RuntimeMode,
): ReadonlyArray<ScheduledPrompt> | ScheduledPromptAboveCeilingError => {
  const result: Array<ScheduledPrompt> = [];
  for (const entry of entries) {
    const existing = settings.scheduledPrompts.find((candidate) => candidate.id === entry.id);
    if (existing && sameJson(existing, entry)) {
      result.push(entry);
      continue;
    }
    if (existing && exceedsRuntimeModeCeiling(effectivePromptMode(existing, settings), ceiling)) {
      return new ScheduledPromptAboveCeilingError(
        entry.id,
        effectivePromptMode(existing, settings),
      );
    }
    result.push(pinnedPrompt(entry, settings, ceiling));
  }
  return result;
};

const changedThreadKeys = <V>(
  next: Readonly<Record<string, V>> | undefined,
  current: Readonly<Record<string, V>>,
  isActive: (value: V) => boolean,
): ReadonlyArray<ThreadId> =>
  next === undefined
    ? []
    : Object.entries(next)
        .filter(([key, value]) => isActive(value) && !sameJson(value, current[key]))
        .map(([key]) => key as ThreadId);

/**
 * Lowers the runtime modes a settings patch sets and lists what else it would make the server do
 * on a session's behalf. `ScheduledPromptAboveCeilingError` means the patch edits a scheduled
 * prompt that runs above the ceiling.
 */

const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const canonicalJson = (value: unknown): string | undefined =>
  JSON.stringify(value, (_key, child) =>
    isPlainObject(child)
      ? Object.fromEntries(Object.entries(child).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : child,
  );

/** Whether everything the patch sets already holds in `current`: resending it changes nothing. */
const isAlreadyIn = (patchValue: unknown, current: unknown): boolean =>
  isPlainObject(patchValue)
    ? isPlainObject(current) &&
      Object.entries(patchValue).every(([key, child]) => isAlreadyIn(child, current[key]))
    : canonicalJson(patchValue) === canonicalJson(current);

/**
 * What a ceiling session may do with each key of a settings patch. Every key of the contract's
 * patch must be listed (the `satisfies` below), so a key added later fails to compile until it
 * is judged; a key unknown at runtime is treated as `unchanged`.
 *
 * - `allow`: cannot make the server run a program, reach a new endpoint, use a credential, widen
 *   what an agent may use, or continue threads by itself.
 * - `handled`: checked by its own code in `planSettingsPatchForCeiling`.
 * - `unchanged`: the patch may only resend what the setting already holds.
 * - `providers` / `providerInstances`: only the keys allowed there may change.
 */
type SettingsPatchRule = "allow" | "handled" | "unchanged" | "providers" | "providerInstances";

const SETTINGS_PATCH_RULES = {
  worktreeCleanup: "allow",
  storageCleanup: "allow",
  responseStreamingMode: "allow",
  enableProviderUpdateChecks: "allow",
  autoSelectProjectMemories: "allow",
  projectMemoryAnalyser: "allow",
  projectMemoryDreaming: "allow",
  projectMemoryDreamingHour: "allow",
  projectMemoryTidy: "allow",
  // The server resumes any thread, whatever its mode, after an update.
  continueThreadsAfterServerUpdate: "unchanged",
  // Agent tool access: widening it hands agents tools the owner withheld.
  enableAgentBrowserAccess: "unchanged",
  projectAgentBrowserAccessOverrides: "unchanged",
  defaultAutoPull: "allow",
  defaultProjectScripts: "handled",
  projectScriptOverrides: "handled",
  projectAutoPullOverrides: "allow",
  defaultModelSelection: "allow",
  defaultRuntimeMode: "handled",
  projectSettingsOverrides: "handled",
  projectSettingsOverridePatches: "handled",
  // Device helper processes, simulators and SSH hosts the server would run or connect to.
  enableAgentDeviceAccess: "unchanged",
  enableDeviceSupport: "unchanged",
  deviceOnboardingCompleted: "allow",
  deviceHosts: "unchanged",
  sidebarAutoSettleAfterDays: "allow",
  sidebarAutoSettleOnMerge: "allow",
  sidebarAutoArchiveAfterDays: "allow",
  backgroundActivity: "allow",
  automaticGitFetchInterval: "allow",
  providerHealthRefreshInterval: "allow",
  backgroundActivityProfile: "allow",
  environmentIcon: "allow",
  defaultThreadEnvMode: "allow",
  newWorktreesStartFromOrigin: "allow",
  worktreeSubmodules: "allow",
  // Projects may be registered, and repositories cloned, anywhere under this folder.
  addProjectBaseDirectory: "unchanged",
  textGenerationModelSelection: "allow",
  sourceControlWritingStyle: "allow",
  sourceControlWriterModelSelection: "allow",
  pullRequestMergeMethod: "allow",
  // Telemetry endpoints receive traces, and credentials for source control or usage sources.
  observability: "unchanged",
  bitbucket: "unchanged",
  providers: "providers",
  providerInstances: "providerInstances",
  usageLimitSources: "unchanged",
  // Lets the server read a macOS Keychain login.
  cursorKeychainUsageEnabled: "unchanged",
  // Standing instructions in the system prompt of every provider session, including the owner's.
  agentInstructions: "unchanged",
  usagePriceOverrides: "allow",
  crew: "allow",
  scheduledPrompts: "handled",
  scheduledPromptOperations: "handled",
  threadGoals: "handled",
  limitResumeThread: "handled",
  threadPullRequestAutoFix: "handled",
  // The server keeps unfinished plans going by itself, whatever the thread's mode.
  continueUnfinishedPlans: "unchanged",
  claudePromptSuggestionsEnabled: "allow",
  switchAccountOnLimit: "allow",
} as const satisfies Record<keyof ServerSettingsPatch, SettingsPatchRule>;

/**
 * Settings of a legacy provider that cannot point the server at a program, path, endpoint or
 * credential. `usageLimitsLookup` is not one: it makes the server read the provider's login and
 * send it to an external usage endpoint.
 */
const ALLOWED_PROVIDER_KEYS: ReadonlySet<string> = new Set([
  "enabled",
  "telemetry",
  "errorReporting",
  "autoCompactWindow",
  "customModels",
]);

/** The keys of a provider instance that are labels or a switch, not a program, path, environment or config blob. */
const FREE_PROVIDER_INSTANCE_KEYS: ReadonlySet<string> = new Set([
  "displayName",
  "accentColor",
  "enabled",
]);

/**
 * A project's overrides of these keys follow the `unchanged` rule of their environment-wide
 * counterpart. The same keys are read here from a project's override entry.
 */
const UNCHANGED_PROJECT_OVERRIDE_KEYS = [
  "enableAgentBrowserAccess",
  "enableAgentDeviceAccess",
  "continueThreadsAfterServerUpdate",
] as const;

/**
 * `partial` entries (a `set`/`unset` patch) only touch the keys they name; a whole replacement
 * entry (or `null`) also drops every key it leaves out.
 */
const projectOverrideKeepsGuardedKeys = (
  entry: object | null | undefined,
  current: object | undefined,
  options: { readonly partial: boolean; readonly unset?: ReadonlyArray<string> | undefined },
): boolean =>
  UNCHANGED_PROJECT_OVERRIDE_KEYS.every((key) => {
    if (options.unset?.includes(key)) {
      return (current as Readonly<Record<string, unknown>> | undefined)?.[key] === undefined;
    }
    const sent = (entry as Readonly<Record<string, unknown>> | null | undefined)?.[key];
    if (options.partial && sent === undefined) return true;
    return (
      canonicalJson(sent) ===
      canonicalJson((current as Readonly<Record<string, unknown>> | undefined)?.[key])
    );
  });

/** A sensitive variable keeps the value the server stores: a patch cannot carry a new one. */
const environmentOf = (
  environment: unknown,
): ReadonlyArray<{ name: unknown; sensitive: unknown; value: unknown }> | null =>
  environment === undefined
    ? []
    : Array.isArray(environment)
      ? environment.map((variable) => ({
          name: variable?.name,
          sensitive: variable?.sensitive === true,
          value: variable?.sensitive === true ? "" : variable?.value,
        }))
      : null;

const providerInstanceKeepsGuardedKeys = (patched: unknown, current: unknown): boolean => {
  if (!isPlainObject(patched) || !isPlainObject(current)) return false;
  const keys = new Set([...Object.keys(patched), ...Object.keys(current)]);
  for (const key of keys) {
    if (FREE_PROVIDER_INSTANCE_KEYS.has(key)) continue;
    if (key === "environment") {
      const sentVariables = Array.isArray(patched.environment) ? patched.environment : [];
      if (
        sentVariables.some((variable) => variable?.sensitive === true && variable?.value !== "")
      ) {
        return false;
      }
      if (
        canonicalJson(environmentOf(patched.environment)) !==
        canonicalJson(environmentOf(current.environment))
      ) {
        return false;
      }
      continue;
    }
    if (canonicalJson(patched[key]) !== canonicalJson(current[key])) return false;
  }
  return true;
};

/** Names of the patch's settings that a ceiling session may not change. */
const guardedSettingsChanged = (
  patch: ServerSettingsPatch,
  current: ServerSettings,
): ReadonlyArray<string> => {
  const changed: Array<string> = [];
  const currentRecord = current as unknown as Readonly<Record<string, unknown>>;
  for (const [key, value] of Object.entries(patch)) {
    const rule: SettingsPatchRule =
      (SETTINGS_PATCH_RULES as Readonly<Record<string, SettingsPatchRule | undefined>>)[key] ??
      "unchanged";
    switch (rule) {
      case "allow":
      case "handled":
        break;
      case "unchanged": {
        if (!isAlreadyIn(value, currentRecord[key])) changed.push(key);
        break;
      }
      case "providers": {
        for (const [driver, driverPatch] of Object.entries(
          (value ?? {}) as Readonly<Record<string, Readonly<Record<string, unknown>>>>,
        )) {
          const currentDriver = current.providers[driver as keyof ServerSettings["providers"]];
          for (const [setting, settingValue] of Object.entries(driverPatch ?? {})) {
            if (ALLOWED_PROVIDER_KEYS.has(setting)) continue;
            if (!isAlreadyIn(settingValue, (currentDriver as Record<string, unknown>)?.[setting])) {
              changed.push(`providers.${driver}.${setting}`);
            }
          }
        }
        break;
      }
      case "providerInstances": {
        for (const [instanceId, instance] of Object.entries(
          (value ?? {}) as Readonly<Record<string, unknown>>,
        )) {
          const existing = current.providerInstances[instanceId as ProviderInstanceId];
          if (existing === undefined) {
            changed.push(`providerInstances.${instanceId} (new instance)`);
          } else if (!providerInstanceKeepsGuardedKeys(instance, existing)) {
            changed.push(`providerInstances.${instanceId}`);
          }
        }
        // The patch replaces the whole record: an instance it leaves out is deleted.
        for (const instanceId of Object.keys(current.providerInstances)) {
          if (!isPlainObject(value) || !(instanceId in value)) {
            changed.push(`providerInstances.${instanceId} (removed)`);
          }
        }
        break;
      }
    }
  }
  return changed;
};

export const planSettingsPatchForCeiling = (
  patch: ServerSettingsPatch,
  ceiling: RuntimeMode,
  current: ServerSettings,
): SettingsPatchPlan | ScheduledPromptAboveCeilingError => {
  let next: ServerSettingsPatch = patch;
  let changesScripts = false;

  if (patch.defaultRuntimeMode !== undefined) {
    next = { ...next, defaultRuntimeMode: capRuntimeMode(patch.defaultRuntimeMode, ceiling) };
  }

  if (patch.projectSettingsOverrides !== undefined) {
    const overrides: Record<string, unknown> = {};
    for (const [projectId, entry] of Object.entries(patch.projectSettingsOverrides)) {
      if (
        !projectOverrideKeepsGuardedKeys(
          entry,
          current.projectSettingsOverrides[projectId as ProjectId],
          {
            partial: false,
          },
        )
      ) {
        changesScripts = true;
      }
      if (entry === null) {
        overrides[projectId] = entry;
        continue;
      }
      if (
        entry.defaultProjectScripts !== undefined &&
        !sameJson(
          entry.defaultProjectScripts,
          current.projectSettingsOverrides[projectId as ProjectId]?.defaultProjectScripts,
        )
      ) {
        changesScripts = true;
      }
      overrides[projectId] =
        entry.defaultRuntimeMode === undefined
          ? entry
          : { ...entry, defaultRuntimeMode: capRuntimeMode(entry.defaultRuntimeMode, ceiling) };
    }
    next = {
      ...next,
      projectSettingsOverrides: overrides as NonNullable<
        ServerSettingsPatch["projectSettingsOverrides"]
      >,
    };
  }

  if (patch.projectSettingsOverridePatches !== undefined) {
    const patches: Record<string, unknown> = {};
    for (const [projectId, entry] of Object.entries(patch.projectSettingsOverridePatches)) {
      const set = entry.set;
      if (
        !projectOverrideKeepsGuardedKeys(
          set,
          current.projectSettingsOverrides[projectId as ProjectId],
          {
            partial: true,
            unset: entry.unset,
          },
        )
      ) {
        changesScripts = true;
      }
      if (
        set?.defaultProjectScripts !== undefined &&
        !sameJson(
          set.defaultProjectScripts,
          current.projectSettingsOverrides[projectId as ProjectId]?.defaultProjectScripts,
        )
      ) {
        changesScripts = true;
      }
      patches[projectId] =
        set?.defaultRuntimeMode === undefined
          ? entry
          : {
              ...entry,
              set: { ...set, defaultRuntimeMode: capRuntimeMode(set.defaultRuntimeMode, ceiling) },
            };
    }
    next = {
      ...next,
      projectSettingsOverridePatches: patches as NonNullable<
        ServerSettingsPatch["projectSettingsOverridePatches"]
      >,
    };
  }

  // Everything outside the allow list (programs, paths, environments, credentials, endpoints,
  // device hosts, agent tool access, unattended continuation) needs the owner's terminal scope.
  if (guardedSettingsChanged(patch, current).length > 0) {
    changesScripts = true;
  }
  if (
    patch.defaultProjectScripts !== undefined &&
    !sameJson(patch.defaultProjectScripts, current.defaultProjectScripts)
  ) {
    changesScripts = true;
  }
  if (patch.projectScriptOverrides !== undefined) {
    for (const [projectId, scripts] of Object.entries(patch.projectScriptOverrides)) {
      if (!sameJson(scripts, current.projectScriptOverrides[projectId as ProjectId])) {
        changesScripts = true;
      }
    }
  }

  if (patch.scheduledPromptOperations !== undefined) {
    const operations = capScheduledPromptOperations(
      patch.scheduledPromptOperations,
      current,
      ceiling,
    );
    if (operations instanceof ScheduledPromptAboveCeilingError) return operations;
    next = { ...next, scheduledPromptOperations: operations };
  }
  if (patch.scheduledPrompts !== undefined) {
    const entries = capPromptReplacement(patch.scheduledPrompts, current, ceiling);
    if (entries instanceof ScheduledPromptAboveCeilingError) return entries;
    next = { ...next, scheduledPrompts: entries };
  }

  const scheduledThreadIds = [
    ...changedThreadKeys(patch.threadGoals, current.threadGoals, (goal) => goal.active),
    ...changedThreadKeys(
      patch.threadPullRequestAutoFix,
      current.threadPullRequestAutoFix,
      (autoFix) => autoFix.enabled,
    ),
    ...(patch.limitResumeThread?.enabled ? [patch.limitResumeThread.threadId] : []),
  ];

  return { patch: next, scheduledThreadIds, changesScripts };
};

/**
 * Names of the device settings a `device.configure` request would change. They are the same
 * `unchanged` settings `SETTINGS_PATCH_RULES` guards (`enableDeviceSupport`,
 * `enableAgentDeviceAccess`); that RPC writes them without going through a settings patch.
 */
export const deviceConfigureGuardedChanges = (
  input: {
    readonly enabled?: boolean | undefined;
    readonly agentAccessEnabled?: boolean | undefined;
  },
  current: Pick<ServerSettings, "enableDeviceSupport" | "enableAgentDeviceAccess">,
): ReadonlyArray<string> => [
  ...(input.enabled !== undefined && input.enabled !== current.enableDeviceSupport
    ? ["enableDeviceSupport"]
    : []),
  ...(input.agentAccessEnabled !== undefined &&
  input.agentAccessEnabled !== current.enableAgentDeviceAccess
    ? ["enableAgentDeviceAccess"]
    : []),
];
