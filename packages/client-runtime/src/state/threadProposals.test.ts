import type { ThreadProposal } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  RESOLVED_PROPOSALS_KEPT,
  applyThreadProposalEvent,
  type ThreadProposalsState,
} from "./threadProposals.ts";

function proposal(id: string, overrides: Partial<ThreadProposal> = {}): ThreadProposal {
  return {
    proposalId: id,
    threadId: "thread-1",
    text: `text ${id}`,
    submittedByLabel: "Living room iPad",
    submittedByPairedAt: "2026-12-01T00:00:00.000Z",
    submittedAt: "2026-12-09T10:00:00.000Z",
    status: "pending",
    resolvedAt: null,
    mine: false,
    ...overrides,
  } as ThreadProposal;
}

describe("applyThreadProposalEvent", () => {
  it("replaces everything with a snapshot", () => {
    const current: ThreadProposalsState = [proposal("a"), proposal("b")];
    const next = applyThreadProposalEvent(current, {
      type: "snapshot",
      proposals: [proposal("c")],
    });
    expect(next.map((entry) => entry.proposalId)).toEqual(["c"]);
  });

  it("merges an upsert by proposal id and keeps its place", () => {
    const current: ThreadProposalsState = [proposal("a"), proposal("b")];
    const next = applyThreadProposalEvent(current, {
      type: "upserted",
      proposal: proposal("a", { status: "accepted", resolvedAt: "2026-12-09T10:01:00.000Z" }),
    });
    expect(next.map((entry) => [entry.proposalId, entry.status])).toEqual([
      ["a", "accepted"],
      ["b", "pending"],
    ]);
  });

  it("adds an unknown proposal, also before any snapshot", () => {
    const next = applyThreadProposalEvent(null, { type: "upserted", proposal: proposal("a") });
    expect(next.map((entry) => entry.proposalId)).toEqual(["a"]);
  });

  it("keeps only the newest resolved proposals and every waiting one", () => {
    let state: ThreadProposalsState = [proposal("waiting")];
    for (let index = 0; index < RESOLVED_PROPOSALS_KEPT + 5; index += 1) {
      state = applyThreadProposalEvent(state, {
        type: "upserted",
        proposal: proposal(`done-${index}`, {
          status: "rejected",
          resolvedAt: `2026-12-09T11:${String(index).padStart(2, "0")}:00.000Z`,
        }),
      });
    }
    const resolved = state.filter((entry) => entry.status === "rejected");
    expect(resolved).toHaveLength(RESOLVED_PROPOSALS_KEPT);
    expect(resolved.some((entry) => entry.proposalId === "done-0")).toBe(false);
    expect(state.some((entry) => entry.proposalId === "waiting")).toBe(true);
  });
});
