import { projectScriptIdFromCommand } from "~/projectScripts";
import { tierCanOperate, type AccessTier } from "./chat/runtimeModeCeiling.logic";

/** The tier of each environment, `null` while that environment's session is still loading. */
export type EnvironmentAccessTiers = Readonly<Record<string, AccessTier | null | undefined>>;

/**
 * Whether a control that needs `orchestration:operate` on this environment may show. A tier that is
 * not known yet counts as operating, so the screen does not flash read-only while it loads; only a
 * tier that is known not to operate hides the control. The server decides either way.
 */
export function environmentCanOperate(
  tiers: EnvironmentAccessTiers,
  environmentId: string,
): boolean {
  const tier = tiers[environmentId];
  return tier == null || tierCanOperate(tier);
}

/**
 * Whether a global control that works on whichever environment the user picks (new thread, new
 * project) may show: at least one environment can operate, or none is known yet.
 */
export function anyEnvironmentCanOperate(
  tiers: EnvironmentAccessTiers,
  environmentIds: ReadonlyArray<string>,
): boolean {
  return (
    environmentIds.length === 0 ||
    environmentIds.some((environmentId) => environmentCanOperate(tiers, environmentId))
  );
}

/** The items that belong to an environment where this device may operate. */
export function filterToOperableEnvironments<T extends { readonly environmentId: string }>(
  items: ReadonlyArray<T>,
  tiers: EnvironmentAccessTiers,
): T[] {
  return items.filter((item) => environmentCanOperate(tiers, item.environmentId));
}

/**
 * Projects the palette may offer to open. Opening one goes to its latest thread, or else starts a
 * new thread, so a project on an environment that cannot operate stays only while one of its
 * threads exists. `memberKeys` lists every `environmentId:projectId` the project stands for.
 */
export function filterOpenableProjects<
  T extends { readonly environmentId: string; readonly id: string },
>(input: {
  readonly projects: ReadonlyArray<T>;
  readonly tiers: EnvironmentAccessTiers;
  readonly memberKeys: (project: T) => ReadonlyArray<string>;
  readonly projectKeysWithThreads: ReadonlySet<string>;
}): T[] {
  return input.projects.filter(
    (project) =>
      environmentCanOperate(input.tiers, project.environmentId) ||
      input.memberKeys(project).some((key) => input.projectKeysWithThreads.has(key)),
  );
}

const OPERATE_SHORTCUT_COMMANDS: ReadonlySet<string> = new Set([
  "thread.settle",
  "thread.pin",
  "thread.stop",
  "thread.steerQueuedMessage",
  "terminal.toggle",
  "terminal.split",
  "terminal.splitVertical",
  "terminal.new",
]);

/**
 * Whether a thread-screen shortcut ends in a server command that needs operate scope: settling,
 * pinning, stopping or steering, opening terminals, running a project script. A device without
 * it ignores these keys rather than showing the server's refusal.
 */
export function shortcutCommandNeedsOperate(command: string): boolean {
  return OPERATE_SHORTCUT_COMMANDS.has(command) || projectScriptIdFromCommand(command) !== null;
}
