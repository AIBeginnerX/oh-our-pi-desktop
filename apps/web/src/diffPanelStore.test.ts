import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, TurnId, type ReviewDiffPreviewSource } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  resolveDiffPanelGitScope,
  selectThreadDiffPanelSelection,
  selectThreadViewedDiffMarks,
  useDiffPanelStore,
} from "./diffPanelStore";

const THREAD_REF = scopeThreadRef(EnvironmentId.make("environment-1"), ThreadId.make("thread-1"));

function previewSource(
  kind: ReviewDiffPreviewSource["kind"],
  diff: string,
): ReviewDiffPreviewSource {
  return {
    id: kind,
    kind,
    title: kind,
    baseRef: kind === "working-tree" ? "HEAD" : "main",
    headRef: kind === "working-tree" ? null : "feature",
    diff,
    diffHash: kind,
    truncated: false,
  };
}

describe("diffPanelStore", () => {
  beforeEach(() =>
    useDiffPanelStore.setState({
      byThreadKey: {},
      branchBaseRefByThreadKey: {},
      viewedMarksByThreadKey: {},
    }),
  );

  it("defaults each thread to working tree changes without requiring git status", () => {
    expect(
      selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, THREAD_REF),
    ).toEqual({ kind: "unstaged" });
  });

  it("defaults to working tree changes before a thread is selected", () => {
    expect(selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, null)).toEqual({
      kind: "unstaged",
    });
  });

  it("preserves an explicit branch selection", () => {
    useDiffPanelStore.getState().selectGitScope(THREAD_REF, "branch");

    expect(
      selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, THREAD_REF),
    ).toEqual({ kind: "branch", baseRef: null });
  });

  it("opens on branch changes when the working tree is clean", () => {
    const store = useDiffPanelStore.getState();
    store.selectTurn(THREAD_REF, TurnId.make("turn-1"));
    store.selectGitScope(THREAD_REF, "unstaged");
    const selection = selectThreadDiffPanelSelection(
      useDiffPanelStore.getState().byThreadKey,
      THREAD_REF,
    );

    expect(
      resolveDiffPanelGitScope(selection, [
        previewSource("working-tree", ""),
        previewSource("branch-range", "diff --git a/src/app.ts b/src/app.ts"),
      ]),
    ).toBe("branch");
  });

  it("keeps an explicitly selected working tree even when the branch has changes", () => {
    const store = useDiffPanelStore.getState();
    store.selectGitScope(THREAD_REF, "unstaged", "menu");
    const sources = [
      previewSource("working-tree", ""),
      previewSource("branch-range", "diff --git a/src/app.ts b/src/app.ts"),
    ];
    const selectedScope = () =>
      resolveDiffPanelGitScope(
        selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, THREAD_REF),
        sources,
      );

    expect(selectedScope()).toBe("unstaged");
    store.selectGitScope(THREAD_REF, "unstaged");
    expect(selectedScope()).toBe("branch");
  });

  it("prefers local changes when both diff sources have changes", () => {
    const selection = selectThreadDiffPanelSelection(
      useDiffPanelStore.getState().byThreadKey,
      THREAD_REF,
    );
    const branch = previewSource("branch-range", "diff --git a/src/app.ts b/src/app.ts");
    const workingTree = previewSource("working-tree", "diff --git a/README.md b/README.md");

    expect(resolveDiffPanelGitScope(selection, [workingTree, branch])).toBe("unstaged");
    expect(
      resolveDiffPanelGitScope(selection, [{ ...workingTree, diff: "", truncated: true }, branch]),
    ).toBe("unstaged");
  });

  it("clears incompatible selection fields when changing scopes", () => {
    const store = useDiffPanelStore.getState();
    store.selectTurn(THREAD_REF, TurnId.make("turn-1"), "src/app.ts");
    store.selectGitScope(THREAD_REF, "unstaged");

    expect(
      selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, THREAD_REF),
    ).toEqual({ kind: "unstaged" });

    useDiffPanelStore.getState().selectBranchBaseRef(THREAD_REF, " origin/main ");
    expect(
      selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, THREAD_REF),
    ).toEqual({ kind: "branch", baseRef: "origin/main" });
  });

  it("clears a thread's turn and file when selecting working tree without changing another thread's branch base", () => {
    const otherThreadRef = scopeThreadRef(
      EnvironmentId.make("environment-1"),
      ThreadId.make("thread-2"),
    );
    const store = useDiffPanelStore.getState();
    store.selectBranchBaseRef(THREAD_REF, "origin/release");
    store.selectTurn(THREAD_REF, TurnId.make("turn-1"), "src/app.ts");
    store.selectBranchBaseRef(otherThreadRef, "origin/main");

    store.selectGitScope(THREAD_REF, "unstaged");

    const { byThreadKey } = useDiffPanelStore.getState();
    expect(selectThreadDiffPanelSelection(byThreadKey, THREAD_REF)).toEqual({ kind: "unstaged" });
    expect(selectThreadDiffPanelSelection(byThreadKey, otherThreadRef)).toEqual({
      kind: "branch",
      baseRef: "origin/main",
    });

    store.selectGitScope(THREAD_REF, "branch");
    expect(
      selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, THREAD_REF),
    ).toEqual({ kind: "branch", baseRef: "origin/release" });
  });

  it("increments the reveal request when opening the same turn file again", () => {
    const turnId = TurnId.make("turn-1");
    useDiffPanelStore.getState().selectTurn(THREAD_REF, turnId, "src/app.ts");
    useDiffPanelStore.getState().selectTurn(THREAD_REF, turnId, "src/app.ts");

    expect(
      selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, THREAD_REF),
    ).toEqual({ kind: "turn", turnId, filePath: "src/app.ts", revealRequestId: 2 });
  });

  it("restores the selected branch base after visiting another scope", () => {
    useDiffPanelStore.getState().selectBranchBaseRef(THREAD_REF, "origin/main");
    useDiffPanelStore.getState().selectGitScope(THREAD_REF, "unstaged");
    useDiffPanelStore.getState().selectGitScope(THREAD_REF, "branch");

    expect(
      selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, THREAD_REF),
    ).toEqual({ kind: "branch", baseRef: "origin/main" });
  });

  it("reconciles a missing turn selection to the latest available turn", () => {
    const missingTurnId = TurnId.make("turn-missing");
    const latestTurnId = TurnId.make("turn-latest");
    useDiffPanelStore.getState().selectTurn(THREAD_REF, missingTurnId, "src/app.ts");
    useDiffPanelStore.getState().reconcileTurnSelection(THREAD_REF, [latestTurnId]);

    expect(
      selectThreadDiffPanelSelection(useDiffPanelStore.getState().byThreadKey, THREAD_REF),
    ).toEqual({
      kind: "turn",
      turnId: latestTurnId,
      filePath: "src/app.ts",
      revealRequestId: 1,
    });
  });

  it("remembers viewed marks per thread and forgets them with the thread", () => {
    const other = scopeThreadRef(EnvironmentId.make("environment-1"), ThreadId.make("thread-2"));
    const store = useDiffPanelStore.getState();
    store.setDiffFileViewed(THREAD_REF, "a:src/app.ts", true);
    store.setDiffFileViewed(THREAD_REF, "b:src/index.ts", true);
    store.setDiffFileViewed(THREAD_REF, "a:src/app.ts", false);

    const marks = (ref: typeof THREAD_REF) =>
      selectThreadViewedDiffMarks(useDiffPanelStore.getState().viewedMarksByThreadKey, ref);
    expect(marks(THREAD_REF)).toEqual(["b:src/index.ts"]);
    expect(marks(other)).toEqual([]);

    useDiffPanelStore.getState().removeThread(THREAD_REF);
    expect(marks(THREAD_REF)).toEqual([]);
  });
});
