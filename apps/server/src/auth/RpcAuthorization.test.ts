import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationProposeScope,
  AuthOrchestrationReadScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Headers from "effect/unstable/http/Headers";
import { Rpc, RpcGroup, RpcMessage, RpcSchema, RpcServer } from "effect/unstable/rpc";

import {
  authorizeWsRpcHandlers,
  RPC_REQUIRED_SCOPES,
  requiredScopeForRpcMethod,
} from "./RpcAuthorization.ts";

describe("RPC authorization scopes", () => {
  it("declares exactly one scope for every RPC in the server group", () => {
    expect(new Set(Object.keys(RPC_REQUIRED_SCOPES))).toEqual(new Set(WsRpcGroup.requests.keys()));
  });

  it.effect("refuses every RPC above read scope even with unwrapped handlers", () => {
    type Rpcs = RpcGroup.Rpcs<typeof WsRpcGroup>;
    // The group's handler type with no service requirements, so the layer built from it has none.
    type FixtureHandlers = {
      readonly [Current in Rpcs as Current["_tag"]]: Rpc.ToHandlerFn<Current, never>;
    };
    // The fixtures have no request schema dependencies and do no work.
    const handlers = Object.fromEntries(
      Array.from(WsRpcGroup.requests, ([method, rpc]) => [
        method,
        RpcSchema.isStreamSchema(rpc.successSchema) ? () => Stream.empty : () => Effect.void,
      ]),
    ) as unknown as FixtureHandlers;
    const layer = WsRpcGroup.toLayer(
      authorizeWsRpcHandlers([AuthOrchestrationReadScope], handlers),
    );
    return Effect.gen(function* () {
      const replies = yield* Queue.unbounded<RpcMessage.ResponseExit<Rpcs>>();
      const server = yield* RpcServer.makeNoSerialization(WsRpcGroup, {
        onFromServer: (response) =>
          response._tag === "Exit"
            ? Queue.offer(replies, response).pipe(Effect.asVoid)
            : Effect.void,
      });
      for (const tag of WsRpcGroup.requests.keys()) {
        const requiredScope = RPC_REQUIRED_SCOPES[tag as Rpcs["_tag"]];
        if (requiredScope === AuthOrchestrationReadScope) continue;
        const id = RpcMessage.RequestId(tag);
        yield* server.write(0, {
          _tag: "Request",
          id,
          tag: tag as Rpcs["_tag"],
          payload: undefined as never,
          headers: Headers.empty,
        });
        const reply = yield* Queue.take(replies);
        expect(reply.requestId).toBe(id);
        expect(reply.exit._tag, tag).toBe("Failure");
        if (reply.exit._tag === "Failure") {
          const error = Cause.findErrorOption(reply.exit.cause);
          expect(error._tag === "Some" && error.value, tag).toMatchObject({
            _tag: "EnvironmentAuthorizationError",
            requiredScope,
          });
        }
      }
    }).pipe(Effect.scoped, Effect.provide(layer));
  });

  it("lets the propose scope call exactly the two proposal writes, and only operate decide", () => {
    expect(
      [...WsRpcGroup.requests.keys()]
        .filter((tag) => requiredScopeForRpcMethod(tag) === AuthOrchestrationProposeScope)
        .toSorted(),
    ).toEqual([WS_METHODS.threadProposalSubmit, WS_METHODS.threadProposalWithdraw].toSorted());
    expect(requiredScopeForRpcMethod(WS_METHODS.threadProposalResolve)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.subscribeThreadProposals)).toBe(
      AuthOrchestrationReadScope,
    );
  });

  it.effect(
    "refuses every RPC but the two proposal writes to a session holding only propose",
    () => {
      type Rpcs = RpcGroup.Rpcs<typeof WsRpcGroup>;
      type FixtureHandlers = {
        readonly [Current in Rpcs as Current["_tag"]]: (
          ...args: Parameters<RpcGroup.HandlerFrom<Rpcs, Current["_tag"]>>
        ) => Rpc.Success<Current> extends Stream.Stream<infer A, infer E>
          ? Stream.Stream<A, E>
          : Effect.Effect<Rpc.Success<Current>>;
      };
      const handlers = Object.fromEntries(
        Array.from(WsRpcGroup.requests, ([method, rpc]) => [
          method,
          RpcSchema.isStreamSchema(rpc.successSchema) ? () => Stream.empty : () => Effect.void,
        ]),
      ) as unknown as FixtureHandlers;
      const layer = WsRpcGroup.toLayer(
        authorizeWsRpcHandlers([AuthOrchestrationProposeScope], handlers),
      );
      return Effect.gen(function* () {
        const replies = yield* Queue.unbounded<RpcMessage.ResponseExit<Rpcs>>();
        const server = yield* RpcServer.makeNoSerialization(WsRpcGroup, {
          onFromServer: (response) =>
            response._tag === "Exit"
              ? Queue.offer(replies, response).pipe(Effect.asVoid)
              : Effect.void,
        });
        const allowed: Array<string> = [];
        for (const tag of WsRpcGroup.requests.keys()) {
          const id = RpcMessage.RequestId(tag);
          yield* server.write(0, {
            _tag: "Request",
            id,
            tag: tag as Rpcs["_tag"],
            payload: undefined as never,
            headers: Headers.empty,
          });
          const reply = yield* Queue.take(replies);
          const denied =
            reply.exit._tag === "Failure" &&
            Cause.findErrorOption(reply.exit.cause)._tag === "Some" &&
            (
              Cause.findErrorOption(reply.exit.cause) as {
                readonly value: { readonly _tag?: string };
              }
            ).value._tag === "EnvironmentAuthorizationError";
          if (!denied) allowed.push(tag);
        }
        expect(allowed.toSorted()).toEqual(
          [WS_METHODS.threadProposalSubmit, WS_METHODS.threadProposalWithdraw].toSorted(),
        );
      }).pipe(Effect.scoped, Effect.provide(layer));
    },
  );

  it("keeps the whole inbox and the room timeline behind operate, and credential management behind access", () => {
    const expected = {
      "assistantInbox.status": AuthOrchestrationOperateScope,
      "assistantInbox.subscribe": AuthOrchestrationOperateScope,
      "assistantInbox.accounts.list": AuthOrchestrationOperateScope,
      "assistantInbox.send": AuthOrchestrationOperateScope,
      "assistantInbox.answer": AuthOrchestrationOperateScope,
      "assistantInbox.cancel": AuthOrchestrationOperateScope,
      "assistantInbox.accounts.add": AuthAccessWriteScope,
      "assistantInbox.accounts.remove": AuthAccessWriteScope,
      "assistantInbox.accounts.setDefault": AuthAccessWriteScope,
      "assistantInbox.accounts.loginStart": AuthAccessWriteScope,
      "assistantInbox.accounts.loginFinish": AuthAccessWriteScope,
      "assistantInbox.accounts.logout": AuthAccessWriteScope,
    };
    expect(
      Object.fromEntries(
        [...WsRpcGroup.requests.keys()]
          .filter((tag) => tag.startsWith("assistantInbox."))
          .map((tag) => [tag, requiredScopeForRpcMethod(tag)]),
      ),
    ).toEqual(expected);
  });

  it("uses a fixed wire defect for malformed secret-bearing inbox requests", () => {
    for (const method of [
      WS_METHODS.assistantInboxAnswer,
      WS_METHODS.assistantInboxAccountsLoginStart,
      WS_METHODS.assistantInboxAccountsLoginFinish,
    ]) {
      const rpc = WsRpcGroup.requests.get(method)!;
      // RpcGroup erases the concrete schema. These defect codecs use no services.
      const defect = rpc.defectSchema as Schema.Codec<unknown>;
      const encode = Schema.encodeUnknownSync(Schema.toCodecJson(defect));
      expect(encode("Invalid payload containing submitted input")).toBe(
        "Invalid assistant inbox request.",
      );
    }
  });

  it("authorizes background policy reporting and observation deliberately", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverReportClientActivity)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverReportHostPowerState)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverGetBackgroundPolicy)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.subscribeBackgroundPolicy)).toBe(
      AuthOrchestrationReadScope,
    );
  });

  it("allows relay status reads without granting relay installation access", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.cloudGetRelayClientStatus)).toBe(
      AuthRelayReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.cloudInstallRelayClient)).toBe(AuthRelayWriteScope);
  });

  it("requires permission to operate on a thread before uploading feedback", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.providerUploadFeedback)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("requires operate access to scan or import agent session history", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.agentSessionsScan)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.agentSessionsImport)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("reads the reviewer menu under the same scope as the pull request it belongs to", () => {
    // The candidate list is a read like the detail beside it, and asking somebody for a review is
    // a write like every other pull request operation.
    expect(requiredScopeForRpcMethod(WS_METHODS.pullRequestsReviewerCandidates)).toBe(
      requiredScopeForRpcMethod(WS_METHODS.pullRequestsDetail),
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.pullRequestsRequestReviewers)).toBe(
      requiredScopeForRpcMethod(WS_METHODS.pullRequestsComment),
    );
  });

  it("lets a read-only token browse memories but keeps writes behind operate", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemoryList)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemorySearch)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemoryGet)).toBe(AuthOrchestrationReadScope);
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemoryCreate)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemoryUpdate)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemoryDelete)).toBe(
      AuthOrchestrationOperateScope,
    );
    // Inspecting held recovery state is a read; accepting a thread's memory
    // watermark is a user-fact write like the other memory mutations.
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemoryThreadState)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemorySentToThread)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemoryAcknowledgeThread)).toBe(
      AuthOrchestrationOperateScope,
    );
    // Agent proposals: reading the queue is a read; deciding one is a write.
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemoryListProposals)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemoryApproveProposal)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemoryRejectProposal)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectMemoryAnalyse)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("lets a read-only token list and read inactive skill candidates but keeps writes behind operate", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.projectSkillList)).toBe(AuthOrchestrationReadScope);
    expect(requiredScopeForRpcMethod(WS_METHODS.projectSkillGet)).toBe(AuthOrchestrationReadScope);
    // Deriving a review draft reads source history only; saving it stays a write.
    expect(requiredScopeForRpcMethod(WS_METHODS.projectSkillDeriveDraft)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectSkillCreateCandidate)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectSkillRevise)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectSkillRecordJudgment)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectSkillWithdrawJudgment)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectSkillDelete)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectSkillActivate)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.projectSkillRetire)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("exposes lifecycle operate methods alongside inactive candidate reads and writes", () => {
    expect(
      Object.values(WS_METHODS)
        .filter((method) => method.startsWith("projectSkill."))
        .sort(),
    ).toEqual([
      "projectSkill.activate",
      "projectSkill.createCandidate",
      "projectSkill.delete",
      "projectSkill.deriveDraft",
      "projectSkill.get",
      "projectSkill.list",
      "projectSkill.recordJudgment",
      "projectSkill.retire",
      "projectSkill.revise",
      "projectSkill.withdrawJudgment",
    ]);
  });

  it("lets a read-only token read release verification but not run or cancel it", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.releaseVerificationGet)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.releaseVerificationRun)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.releaseVerificationCancel)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("lets a read-only token read owned thread result usage", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.usageGetThreadResults)).toBe(
      AuthOrchestrationReadScope,
    );
  });

  it("maps every selected-checks websocket method to read or operate scope", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.selectedChecksGet)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.selectedChecksRun)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.selectedChecksCancel)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.selectedChecksResolveOwnership)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("lets a read-only token read a task result but keeps mutations behind operate", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.taskResultGet)).toBe(AuthOrchestrationReadScope);
    expect(requiredScopeForRpcMethod(WS_METHODS.taskResultSetRequirements)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.taskResultAccept)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.taskResultWithdraw)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("rejects unknown RPC method names", () => {
    for (const method of ["server.notRegistered", "toString", "constructor"]) {
      expect(() => requiredScopeForRpcMethod(method)).toThrow(
        `RPC method ${method} has no declared authorization scope.`,
      );
    }
  });
});

it("keeps every device read, not only host retry, behind operate", () => {
  for (const method of [
    WS_METHODS.deviceList,
    WS_METHODS.deviceDetail,
    WS_METHODS.subscribeDeviceState,
  ]) {
    expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
  }
});
