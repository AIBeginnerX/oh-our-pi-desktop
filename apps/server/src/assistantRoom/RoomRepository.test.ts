import { ThreadId, ProjectId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import inboxMigration from "../persistence/Migrations/077_AssistantInbox.ts";
import migration from "../persistence/Migrations/078_AssistantRoom.ts";
import { makeRoomRepository } from "./RoomRepository.ts";

it.effect("reuses the original delivery IDs and rejects conflicting input", () =>
  Effect.gen(function* () {
    yield* inboxMigration;
    yield* migration;
    const repo = yield* makeRoomRepository;
    const input = {
      anchorThreadId: ThreadId.make("anchor"),
      clientRequestId: "retry",
      targets: [{ kind: "thread", threadId: ThreadId.make("target") }] as const,
      text: "original",
      autoReview: false,
    };
    const project = ProjectId.make("project");
    const first = yield* repo.create(input, project, "original");
    expect(first.result).toBe("started");
    expect(yield* repo.create(input, project, "changed quote")).toEqual(first);
    expect(yield* repo.create({ ...input, text: "other" }, project, "other")).toEqual({
      result: "rejected",
      reason: "conflict",
    });
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "charges UTF-8 bytes atomically under concurrent claims and expires at the boundary",
  () =>
    Effect.gen(function* () {
      yield* inboxMigration;
      yield* migration;
      const repo = yield* makeRoomRepository;
      const input = {
        anchorThreadId: ThreadId.make("anchor"),
        clientRequestId: "budget",
        targets: ["one", "two", "three"].map((id) => ({
          kind: "thread" as const,
          threadId: ThreadId.make(id),
        })),
        text: "문자",
        autoReview: false,
      };
      const result = yield* repo.create(input, ProjectId.make("project"), "한".repeat(10_000));
      if (result.result !== "started") throw new Error("Missing root");
      const deliveries = yield* repo.deliveries(result.rootId);
      const claims = yield* Effect.forEach(deliveries, repo.reserve, { concurrency: "unbounded" });
      expect(claims.filter(Boolean)).toHaveLength(1);
      const [root] = yield* repo.active;
      if (!root) throw new Error("Missing active root");
      yield* repo.expire(root.expires_at);
      const stopped = yield* repo.deliveries(root.id);
      expect(stopped.every((delivery) => delivery.reason === "expired")).toBe(true);
      expect(yield* repo.reserve(deliveries[0]!)).toBe(false);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
