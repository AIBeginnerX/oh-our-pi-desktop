import { describe, expect, it } from "vite-plus/test";

import {
  anyEnvironmentCanOperate,
  environmentCanOperate,
  filterOpenableProjects,
  filterToOperableEnvironments,
  shortcutCommandNeedsOperate,
} from "./environmentOperate.logic";

describe("environmentCanOperate", () => {
  it("treats an environment whose session is still loading as operating", () => {
    expect(environmentCanOperate({ a: null }, "a")).toBe(true);
    expect(environmentCanOperate({}, "a")).toBe(true);
  });

  it("allows full and limited tiers and hides suggest and view", () => {
    expect(environmentCanOperate({ a: "full" }, "a")).toBe(true);
    expect(environmentCanOperate({ a: "limited" }, "a")).toBe(true);
    expect(environmentCanOperate({ a: "suggest" }, "a")).toBe(false);
    expect(environmentCanOperate({ a: "view" }, "a")).toBe(false);
  });
});

describe("anyEnvironmentCanOperate", () => {
  it("is true while there are no environments to judge", () => {
    expect(anyEnvironmentCanOperate({}, [])).toBe(true);
  });

  it("is false only when every environment is known not to operate", () => {
    expect(anyEnvironmentCanOperate({ a: "view", b: "suggest" }, ["a", "b"])).toBe(false);
  });

  it("is true when one environment can operate or is still loading", () => {
    expect(anyEnvironmentCanOperate({ a: "view", b: "full" }, ["a", "b"])).toBe(true);
    expect(anyEnvironmentCanOperate({ a: "view", b: null }, ["a", "b"])).toBe(true);
  });
});

describe("filterToOperableEnvironments", () => {
  it("drops items on environments known not to operate", () => {
    const items = [{ environmentId: "a" }, { environmentId: "b" }, { environmentId: "c" }];
    expect(filterToOperableEnvironments(items, { a: "view", b: "limited", c: null })).toEqual([
      { environmentId: "b" },
      { environmentId: "c" },
    ]);
  });
});

describe("filterOpenableProjects", () => {
  const projects = [
    { environmentId: "a", id: "p1" },
    { environmentId: "a", id: "p2" },
    { environmentId: "b", id: "p3" },
  ];
  it("keeps a read-only project only while it has a thread to open", () => {
    expect(
      filterOpenableProjects({
        projects,
        tiers: { a: "view", b: "full" },
        memberKeys: (project) => [`${project.environmentId}:${project.id}`],
        projectKeysWithThreads: new Set(["a:p1"]),
      }),
    ).toEqual([
      { environmentId: "a", id: "p1" },
      { environmentId: "b", id: "p3" },
    ]);
  });

  it("counts a thread on any member of a grouped project", () => {
    expect(
      filterOpenableProjects({
        projects: [projects[1]!],
        tiers: { a: "suggest" },
        memberKeys: () => ["a:p2", "b:p3"],
        projectKeysWithThreads: new Set(["b:p3"]),
      }),
    ).toEqual([{ environmentId: "a", id: "p2" }]);
  });
});

describe("shortcutCommandNeedsOperate", () => {
  it("flags shortcuts that settle, pin, stop, open terminals or run a project script", () => {
    for (const command of [
      "thread.settle",
      "thread.pin",
      "thread.stop",
      "terminal.toggle",
      "terminal.new",
      "script.test.run",
    ]) {
      expect(shortcutCommandNeedsOperate(command)).toBe(true);
    }
  });

  it("leaves reading and local shortcuts alone", () => {
    for (const command of [
      "diff.toggle",
      "rightPanel.toggle",
      "thread.copyReference",
      "terminal.close",
      "chat.cycleTranscriptView",
    ]) {
      expect(shortcutCommandNeedsOperate(command)).toBe(false);
    }
  });
});
