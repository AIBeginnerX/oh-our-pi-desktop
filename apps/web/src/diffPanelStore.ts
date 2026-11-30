import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ReviewDiffPreviewSource, ScopedThreadRef, TurnId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { withViewedDiffMark } from "./lib/diffReview";
import { resolveStorage } from "./lib/storage";

export type DiffPanelSelection =
  | { kind: "branch"; baseRef: string | null }
  | { kind: "unstaged"; explicit?: true }
  | { kind: "turn"; turnId: TurnId; filePath: string | null; revealRequestId: number };

const DEFAULT_SELECTION: DiffPanelSelection = { kind: "unstaged" };
const EXPLICIT_WORKING_TREE_SELECTION: DiffPanelSelection = { kind: "unstaged", explicit: true };
const EMPTY_VIEWED_MARKS: ReadonlyArray<string> = [];

function hasPreviewChanges(source: ReviewDiffPreviewSource): boolean {
  return source.truncated || (source.files?.length ?? 0) > 0 || source.diff.length > 0;
}

export function resolveDiffPanelGitScope(
  selection: DiffPanelSelection,
  sources: readonly ReviewDiffPreviewSource[] | undefined,
): "branch" | "unstaged" {
  if (selection.kind !== "unstaged") return "branch";
  if (selection.explicit || !sources) return "unstaged";
  if (sources.some((source) => source.kind === "working-tree" && hasPreviewChanges(source))) {
    return "unstaged";
  }
  return sources.some((source) => source.kind === "branch-range" && hasPreviewChanges(source))
    ? "branch"
    : "unstaged";
}

interface DiffPanelStoreState {
  byThreadKey: Record<string, DiffPanelSelection>;
  branchBaseRefByThreadKey: Record<string, string | null>;
  /** Marks of the files the reader ticked "Viewed", per thread. See `viewedDiffMark`. */
  viewedMarksByThreadKey: Record<string, ReadonlyArray<string>>;
  selectGitScope: (ref: ScopedThreadRef, scope: "branch" | "unstaged", source?: "menu") => void;
  selectBranchBaseRef: (ref: ScopedThreadRef, baseRef: string | null) => void;
  selectTurn: (ref: ScopedThreadRef, turnId: TurnId, filePath?: string) => void;
  setDiffFileViewed: (ref: ScopedThreadRef, mark: string, viewed: boolean) => void;
  reconcileTurnSelection: (ref: ScopedThreadRef, availableTurnIds: ReadonlyArray<TurnId>) => void;
  removeThread: (ref: ScopedThreadRef) => void;
}

function normalizeBaseRef(baseRef: string | null): string | null {
  const normalized = baseRef?.trim();
  return normalized ? normalized : null;
}

export const useDiffPanelStore = create<DiffPanelStoreState>()(
  persist(
    (set) => ({
      byThreadKey: {},
      branchBaseRefByThreadKey: {},
      viewedMarksByThreadKey: {},
      selectGitScope: (ref, scope, source) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const previous = state.byThreadKey[threadKey];
          const previousBaseRef =
            previous?.kind === "branch"
              ? previous.baseRef
              : (state.branchBaseRefByThreadKey[threadKey] ?? null);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]:
                scope === "branch"
                  ? { kind: "branch", baseRef: previousBaseRef }
                  : source === "menu"
                    ? EXPLICIT_WORKING_TREE_SELECTION
                    : DEFAULT_SELECTION,
            },
            branchBaseRefByThreadKey:
              previous?.kind === "branch"
                ? { ...state.branchBaseRefByThreadKey, [threadKey]: previous.baseRef }
                : state.branchBaseRefByThreadKey,
          };
        }),
      selectBranchBaseRef: (ref, baseRef) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const normalizedBaseRef = normalizeBaseRef(baseRef);
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: { kind: "branch", baseRef: normalizedBaseRef },
            },
            branchBaseRefByThreadKey: {
              ...state.branchBaseRefByThreadKey,
              [threadKey]: normalizedBaseRef,
            },
          };
        }),
      selectTurn: (ref, turnId, filePath) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const previous = state.byThreadKey[threadKey];
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: {
                kind: "turn",
                turnId,
                filePath: filePath?.trim() || null,
                revealRequestId: previous?.kind === "turn" ? previous.revealRequestId + 1 : 1,
              },
            },
          };
        }),
      setDiffFileViewed: (ref, mark, viewed) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const marks = state.viewedMarksByThreadKey[threadKey] ?? EMPTY_VIEWED_MARKS;
          const next = withViewedDiffMark(marks, mark, viewed);
          if (
            next.length === marks.length &&
            next.every((value, index) => value === marks[index])
          ) {
            return state;
          }
          return {
            viewedMarksByThreadKey: { ...state.viewedMarksByThreadKey, [threadKey]: next },
          };
        }),
      reconcileTurnSelection: (ref, availableTurnIds) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          const previous = state.byThreadKey[threadKey];
          const latestTurnId = availableTurnIds[0];
          if (
            previous?.kind !== "turn" ||
            latestTurnId === undefined ||
            availableTurnIds.includes(previous.turnId)
          ) {
            return state;
          }
          return {
            byThreadKey: {
              ...state.byThreadKey,
              [threadKey]: { ...previous, turnId: latestTurnId },
            },
          };
        }),
      removeThread: (ref) =>
        set((state) => {
          const threadKey = scopedThreadKey(ref);
          if (
            !(threadKey in state.byThreadKey) &&
            !(threadKey in state.branchBaseRefByThreadKey) &&
            !(threadKey in state.viewedMarksByThreadKey)
          ) {
            return state;
          }
          const { [threadKey]: _removed, ...byThreadKey } = state.byThreadKey;
          const { [threadKey]: _removedBaseRef, ...branchBaseRefByThreadKey } =
            state.branchBaseRefByThreadKey;
          const { [threadKey]: _removedMarks, ...viewedMarksByThreadKey } =
            state.viewedMarksByThreadKey;
          return { byThreadKey, branchBaseRefByThreadKey, viewedMarksByThreadKey };
        }),
    }),
    {
      name: "t3code:diff-panel-state:v1",
      version: 1,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        byThreadKey: state.byThreadKey,
        branchBaseRefByThreadKey: state.branchBaseRefByThreadKey,
        viewedMarksByThreadKey: state.viewedMarksByThreadKey,
      }),
    },
  ),
);

export function selectThreadDiffPanelSelection(
  byThreadKey: Record<string, DiffPanelSelection>,
  ref: ScopedThreadRef | null | undefined,
): DiffPanelSelection {
  if (!ref) return DEFAULT_SELECTION;
  return byThreadKey[scopedThreadKey(ref)] ?? DEFAULT_SELECTION;
}

export function selectThreadViewedDiffMarks(
  viewedMarksByThreadKey: Record<string, ReadonlyArray<string>>,
  ref: ScopedThreadRef | null | undefined,
): ReadonlyArray<string> {
  if (!ref) return EMPTY_VIEWED_MARKS;
  return viewedMarksByThreadKey[scopedThreadKey(ref)] ?? EMPTY_VIEWED_MARKS;
}
