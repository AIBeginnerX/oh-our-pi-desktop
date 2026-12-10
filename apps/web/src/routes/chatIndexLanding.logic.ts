import { getThreadSortTimestamp } from "../lib/threadSort";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import { tierCanOperate, type AccessTier } from "../components/chat/runtimeModeCeiling.logic";

/** An environment's tier, or `null` while its session is still loading. */
export type EnvironmentTierMap = Readonly<Record<string, AccessTier | null | undefined>>;

interface LandingProject {
  readonly environmentId: string;
  readonly id: string;
  readonly title: string;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

interface LandingThread {
  readonly environmentId: string;
  readonly id: string;
  readonly projectId: string;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type IndexLandingDecision<P, T> =
  | { readonly kind: "wait" }
  | { readonly kind: "draft"; readonly project: P }
  | { readonly kind: "thread"; readonly thread: T }
  | { readonly kind: "no-projects" }
  | { readonly kind: "view-only-empty" };

/**
 * Where the index route sends the client. A device that can run threads lands in a draft for the
 * most recently active project, as before. A device that cannot start threads (suggest or view)
 * would land in a draft it cannot use, so it gets the most recently active thread instead, or an
 * empty state when there is none. An environment whose session is not known yet counts as able to
 * operate, like everywhere else, but the choice waits for the session of the project it would pick.
 */
export function resolveIndexLanding<P extends LandingProject, T extends LandingThread>(input: {
  readonly bootstrapped: boolean;
  readonly projects: readonly P[];
  readonly threads: readonly T[];
  readonly tierByEnvironment: EnvironmentTierMap;
}): IndexLandingDecision<P, T> {
  if (!input.bootstrapped) return { kind: "wait" };

  const mostRecent = sortScopedProjectsForSidebar(input.projects, input.threads, "updated_at")[0];
  if (mostRecent === undefined) return { kind: "no-projects" };

  const tier = input.tierByEnvironment[mostRecent.environmentId];
  if (tier === null) return { kind: "wait" };
  if (tier === undefined || tierCanOperate(tier)) return { kind: "draft", project: mostRecent };

  const operableProjects = input.projects.filter((project) => {
    const projectTier = input.tierByEnvironment[project.environmentId];
    return projectTier !== null && (projectTier === undefined || tierCanOperate(projectTier));
  });
  const operable = sortScopedProjectsForSidebar(operableProjects, input.threads, "updated_at")[0];
  if (operable !== undefined) return { kind: "draft", project: operable };

  let latest: T | null = null;
  let latestTimestamp = Number.NEGATIVE_INFINITY;
  for (const thread of input.threads) {
    if (thread.archivedAt !== null) continue;
    const timestamp = getThreadSortTimestamp(thread, "updated_at");
    if (latest === null || timestamp > latestTimestamp) {
      latest = thread;
      latestTimestamp = timestamp;
    }
  }
  return latest === null ? { kind: "view-only-empty" } : { kind: "thread", thread: latest };
}
