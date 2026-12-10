import { describe, expect, it } from "vite-plus/test";

import { resolveIndexLanding } from "./chatIndexLanding.logic";

const project = (environmentId: string, id: string) => ({ environmentId, id, title: id });
const thread = (environmentId: string, id: string, projectId: string, updatedAt: string) => ({
  environmentId,
  id,
  projectId,
  archivedAt: null as string | null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt,
});

describe("resolveIndexLanding", () => {
  const projects = [project("e1", "p1"), project("e1", "p2")];
  const threads = [
    thread("e1", "t1", "p1", "2026-02-01T00:00:00.000Z"),
    thread("e1", "t2", "p2", "2026-03-01T00:00:00.000Z"),
  ];

  it("waits until shells are bootstrapped", () => {
    expect(
      resolveIndexLanding({ bootstrapped: false, projects, threads, tierByEnvironment: {} }),
    ).toEqual({ kind: "wait" });
  });

  it("reports no projects", () => {
    expect(
      resolveIndexLanding({ bootstrapped: true, projects: [], threads: [], tierByEnvironment: {} }),
    ).toEqual({ kind: "no-projects" });
  });

  it.each(["full", "limited"] as const)("drafts in the most recent project on %s", (tier) => {
    expect(
      resolveIndexLanding({
        bootstrapped: true,
        projects,
        threads,
        tierByEnvironment: { e1: tier },
      }),
    ).toEqual({ kind: "draft", project: projects[1] });
  });

  it("drafts when the tier is not tracked for the environment", () => {
    expect(
      resolveIndexLanding({ bootstrapped: true, projects, threads, tierByEnvironment: {} }).kind,
    ).toBe("draft");
  });

  it("waits while the picked project's session is loading", () => {
    expect(
      resolveIndexLanding({
        bootstrapped: true,
        projects,
        threads,
        tierByEnvironment: { e1: null },
      }),
    ).toEqual({ kind: "wait" });
  });

  it.each(["suggest", "view"] as const)("opens the latest thread on %s", (tier) => {
    expect(
      resolveIndexLanding({
        bootstrapped: true,
        projects,
        threads,
        tierByEnvironment: { e1: tier },
      }),
    ).toEqual({ kind: "thread", thread: threads[1] });
  });

  it("skips archived threads", () => {
    const archived = { ...threads[1]!, archivedAt: "2026-04-01T00:00:00.000Z" };
    expect(
      resolveIndexLanding({
        bootstrapped: true,
        projects,
        threads: [threads[0]!, archived],
        tierByEnvironment: { e1: "view" },
      }),
    ).toEqual({ kind: "thread", thread: threads[0] });
  });

  it("shows the empty state when a view-only device has no threads", () => {
    expect(
      resolveIndexLanding({
        bootstrapped: true,
        projects,
        threads: [],
        tierByEnvironment: { e1: "suggest" },
      }),
    ).toEqual({ kind: "view-only-empty" });
  });

  it("prefers a project on an environment that can operate", () => {
    const mixedProjects = [project("e1", "p1"), project("e2", "q1")];
    const mixedThreads = [
      thread("e1", "t1", "p1", "2026-03-01T00:00:00.000Z"),
      thread("e2", "t2", "q1", "2026-01-01T00:00:00.000Z"),
    ];
    expect(
      resolveIndexLanding({
        bootstrapped: true,
        projects: mixedProjects,
        threads: mixedThreads,
        tierByEnvironment: { e1: "view", e2: "full" },
      }),
    ).toEqual({ kind: "draft", project: mixedProjects[1] });
  });
});
