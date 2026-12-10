import {
  EnvironmentAuthorizationError,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationProposeScope,
  AuthOrchestrationReadScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthReviewWriteScope,
  AuthTerminalOperateScope,
  ORCHESTRATION_WS_METHODS,
  type AuthEnvironmentScope,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as RpcSchema from "effect/unstable/rpc/RpcSchema";
import type * as RpcGroup from "effect/unstable/rpc/RpcGroup";

type WsRpcMethod = RpcGroup.Rpcs<typeof WsRpcGroup>["_tag"];

/**
 * Keep authorization coverage coupled to the RPC group itself. Adding an RPC to
 * `WsRpcGroup` without choosing a scope is a type error instead of a production
 * runtime failure.
 */
export const RPC_REQUIRED_SCOPES = {
  [ORCHESTRATION_WS_METHODS.dispatchCommand]: AuthOrchestrationOperateScope,
  [ORCHESTRATION_WS_METHODS.getWorkflowScript]: AuthOrchestrationReadScope,
  [ORCHESTRATION_WS_METHODS.getTurnDiff]: AuthOrchestrationReadScope,
  [ORCHESTRATION_WS_METHODS.getFullThreadDiff]: AuthOrchestrationReadScope,
  [ORCHESTRATION_WS_METHODS.searchThreads]: AuthOrchestrationReadScope,
  [ORCHESTRATION_WS_METHODS.getThreadHandoffSeed]: AuthOrchestrationReadScope,
  [ORCHESTRATION_WS_METHODS.subscribeShell]: AuthOrchestrationReadScope,
  [ORCHESTRATION_WS_METHODS.getArchivedShellSnapshot]: AuthOrchestrationReadScope,
  [ORCHESTRATION_WS_METHODS.subscribeThread]: AuthOrchestrationReadScope,
  [WS_METHODS.serverProbe]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetConfig]: AuthOrchestrationReadScope,
  [WS_METHODS.serverRefreshProviders]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverUpdateProvider]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerAuthStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerConsumeResetCredit]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerAuthComplete]: AuthOrchestrationOperateScope,
  [WS_METHODS.chatGptReconnectProfile]: AuthOrchestrationOperateScope,
  [WS_METHODS.chatGptImportProfile]: AuthOrchestrationOperateScope,
  [WS_METHODS.chatGptHandoffSubscribe]: AuthOrchestrationOperateScope,
  [WS_METHODS.codexAuthCallbackSubscribe]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerAuthRespond]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerAuthCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerAuthLogout]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerAuthSubscribe]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerInstallStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerInstallCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerInstallSubscribe]: AuthOrchestrationReadScope,
  [WS_METHODS.providerInstallRemove]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverListBundledSkills]: AuthOrchestrationReadScope,
  [WS_METHODS.serverInstallBundledSkill]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverUpdateServer]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverUpdateServerWithProgress]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverCommitDesktopUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverUpsertKeybinding]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverRemoveKeybinding]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverGetSettings]: AuthOrchestrationReadScope,
  [WS_METHODS.serverUpdateSettings]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverDiscoverSourceControl]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetTraceDiagnostics]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetProcessDiagnostics]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetHostResources]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetProcessResourceHistory]: AuthOrchestrationReadScope,
  [WS_METHODS.serverGetResourceTelemetryHistory]: AuthOrchestrationReadScope,
  [WS_METHODS.serverRetryResourceTelemetry]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverGetUsageSummary]: AuthOrchestrationReadScope,
  [WS_METHODS.usageGetThreadResults]: AuthOrchestrationReadScope,
  [WS_METHODS.threadUsageSummary]: AuthOrchestrationReadScope,
  [WS_METHODS.crewRetryTask]: AuthOrchestrationOperateScope,
  [WS_METHODS.crewScorecard]: AuthOrchestrationReadScope,
  [WS_METHODS.crewStopTasks]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverRefreshUsageRates]: AuthOrchestrationReadScope,
  [WS_METHODS.serverSignalProcess]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverReportClientActivity]: AuthOrchestrationReadScope,
  [WS_METHODS.serverReportHostPowerState]: AuthOrchestrationOperateScope,
  [WS_METHODS.serverGetBackgroundPolicy]: AuthOrchestrationReadScope,
  [WS_METHODS.cloudGetRelayClientStatus]: AuthRelayReadScope,
  [WS_METHODS.cloudInstallRelayClient]: AuthRelayWriteScope,
  [WS_METHODS.pullRequestsList]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsListStats]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsSummary]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRouting]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRoutingIdentity]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsStack]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsLinkedThreads]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsDetail]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsPreview]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsActivity]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsThreadComments]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsDiffFileContents]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsFilesViewed]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRunAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsComment]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsUpdateComment]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsSubmitReview]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsReplyToThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsSetThreadResolution]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsSetReaction]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsSetFilesViewed]: AuthOrchestrationOperateScope,
  // Read scope like the reads it un-caches: refreshing is part of reading, and a read-only
  // client pressing refresh must not be told it may not look again.
  [WS_METHODS.pullRequestsInvalidate]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsSubscribeRefreshes]: AuthOrchestrationReadScope,
  // The candidate list is a read like the detail beside it; asking somebody for a review is a
  // write like every other one.
  [WS_METHODS.pullRequestsReviewerCandidates]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsRequestReviewers]: AuthOrchestrationOperateScope,
  [WS_METHODS.pullRequestsLabelCandidates]: AuthOrchestrationReadScope,
  [WS_METHODS.pullRequestsSetLabels]: AuthOrchestrationOperateScope,
  // Only the add-project clone flow calls this, and it runs a provider CLI (network egress with the
  // host's credentials) on an arbitrary locator, so it is an operate action.
  [WS_METHODS.sourceControlLookupRepository]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlCloneRepository]: AuthOrchestrationOperateScope,
  [WS_METHODS.sourceControlPublishRepository]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectCloneStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectCloneCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectCloneRetry]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeProjectClones]: AuthOrchestrationReadScope,
  // Memory reads follow the same read scope as the project's other reads;
  // create/update/delete are user-fact writes and require operate.
  [WS_METHODS.projectMemoryList]: AuthOrchestrationReadScope,
  [WS_METHODS.projectMemorySearch]: AuthOrchestrationReadScope,
  [WS_METHODS.projectMemoryGet]: AuthOrchestrationReadScope,
  [WS_METHODS.projectMemoryCreate]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectMemoryUpdate]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectMemoryDelete]: AuthOrchestrationOperateScope,
  // Held-state inspection is a read; the acknowledge watermark is a
  // user-fact write like the other memory mutations.
  [WS_METHODS.projectMemoryThreadState]: AuthOrchestrationReadScope,
  [WS_METHODS.projectMemorySentToThread]: AuthOrchestrationReadScope,
  [WS_METHODS.projectMemoryAcknowledgeThread]: AuthOrchestrationOperateScope,
  // Approving turns an agent's proposal into active memory, so it needs the
  // same operate scope as creating one; rejecting just discards it.
  [WS_METHODS.projectMemoryListTidy]: AuthOrchestrationReadScope,
  [WS_METHODS.projectMemoryApplyTidy]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectMemoryDismissTidy]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectMemoryListProposals]: AuthOrchestrationReadScope,
  [WS_METHODS.projectMemoryApproveProposal]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectMemoryRejectProposal]: AuthOrchestrationOperateScope,
  // Analysing recent work spends the text-generation model and adds pending
  // suggestions, so it needs operate like the other memory writes.
  [WS_METHODS.projectMemoryAnalyse]: AuthOrchestrationOperateScope,
  // Skill candidate reads follow the project's other read scopes; creating,
  // revising, judging, and deleting inactive candidates are user-fact writes
  // and require operate. No activate/use method exists. Deriving a review
  // draft only reads source history and writes nothing, so it is a read; the
  // explicit save of that draft stays the operate-scoped create.
  [WS_METHODS.projectSkillList]: AuthOrchestrationReadScope,
  [WS_METHODS.projectSkillGet]: AuthOrchestrationReadScope,
  [WS_METHODS.projectSkillDeriveDraft]: AuthOrchestrationReadScope,
  [WS_METHODS.projectSkillCreateCandidate]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectSkillRevise]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectSkillRecordJudgment]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectSkillWithdrawJudgment]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectSkillDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectSkillActivate]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectSkillRetire]: AuthOrchestrationOperateScope,
  [WS_METHODS.selectedChecksGet]: AuthOrchestrationReadScope,
  [WS_METHODS.selectedChecksRun]: AuthOrchestrationOperateScope,
  [WS_METHODS.selectedChecksCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.selectedChecksResolveOwnership]: AuthOrchestrationOperateScope,
  [WS_METHODS.taskResultGet]: AuthOrchestrationReadScope,
  [WS_METHODS.taskResultSetRequirements]: AuthOrchestrationOperateScope,
  [WS_METHODS.taskResultAccept]: AuthOrchestrationOperateScope,
  [WS_METHODS.taskResultWithdraw]: AuthOrchestrationOperateScope,
  [WS_METHODS.projectsListEntries]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsReadFile]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsSearchContents]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsSearchEntries]: AuthOrchestrationReadScope,
  [WS_METHODS.projectsWriteFile]: AuthOrchestrationOperateScope,
  [WS_METHODS.shellOpenInEditor]: AuthOrchestrationOperateScope,
  [WS_METHODS.filesystemBrowse]: AuthOrchestrationOperateScope,
  [WS_METHODS.agentSessionsScan]: AuthOrchestrationOperateScope,
  [WS_METHODS.agentSessionsImport]: AuthOrchestrationOperateScope,
  [WS_METHODS.assetsCreateUrl]: AuthOrchestrationReadScope,
  [WS_METHODS.attachmentsCreateUploadUrl]: AuthOrchestrationOperateScope,
  [WS_METHODS.attachmentsDelete]: AuthOrchestrationOperateScope,
  [WS_METHODS.threadSideQuestion]: AuthOrchestrationOperateScope,
  [WS_METHODS.providerContextBreakdown]: AuthOrchestrationReadScope,
  [WS_METHODS.providerUploadFeedback]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeVcsStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeWorktreeSetup]: AuthOrchestrationReadScope,
  [WS_METHODS.worktreeSetupCancel]: AuthOrchestrationOperateScope,
  // Reading the record is a read; starting or stopping a run mounts images and runs tools on the host.
  [WS_METHODS.releaseVerificationGet]: AuthOrchestrationReadScope,
  [WS_METHODS.releaseVerificationRun]: AuthOrchestrationOperateScope,
  [WS_METHODS.releaseVerificationCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeResourceTelemetry]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsRefreshStatus]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsPull]: AuthOrchestrationOperateScope,
  [WS_METHODS.gitRunStackedAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.gitResolvePullRequest]: AuthOrchestrationOperateScope,
  [WS_METHODS.gitPreparePullRequestThread]: AuthOrchestrationOperateScope,
  [WS_METHODS.vcsListRefs]: AuthOrchestrationReadScope,
  [WS_METHODS.vcsCreateWorktree]: AuthOrchestrationOperateScope,
  [WS_METHODS.vcsRemoveWorktree]: AuthOrchestrationOperateScope,
  [WS_METHODS.vcsCreateRef]: AuthOrchestrationOperateScope,
  [WS_METHODS.vcsSwitchRef]: AuthOrchestrationOperateScope,
  [WS_METHODS.vcsInit]: AuthOrchestrationOperateScope,
  [WS_METHODS.reviewGetDiffPreview]: AuthReviewWriteScope,
  [WS_METHODS.reviewGetDiffFileContents]: AuthReviewWriteScope,
  [WS_METHODS.terminalOpen]: AuthTerminalOperateScope,
  [WS_METHODS.terminalAttach]: AuthTerminalOperateScope,
  [WS_METHODS.terminalWrite]: AuthTerminalOperateScope,
  [WS_METHODS.terminalResize]: AuthTerminalOperateScope,
  [WS_METHODS.terminalClear]: AuthTerminalOperateScope,
  [WS_METHODS.terminalRestart]: AuthTerminalOperateScope,
  [WS_METHODS.terminalClose]: AuthTerminalOperateScope,
  [WS_METHODS.subscribeTerminalEvents]: AuthTerminalOperateScope,
  [WS_METHODS.subscribeTerminalMetadata]: AuthTerminalOperateScope,
  [WS_METHODS.previewOpen]: AuthOrchestrationOperateScope,
  [WS_METHODS.previewNavigate]: AuthOrchestrationOperateScope,
  [WS_METHODS.previewResize]: AuthOrchestrationOperateScope,
  [WS_METHODS.previewRefresh]: AuthOrchestrationOperateScope,
  [WS_METHODS.previewClose]: AuthOrchestrationOperateScope,
  [WS_METHODS.previewList]: AuthOrchestrationReadScope,
  [WS_METHODS.previewReportStatus]: AuthOrchestrationOperateScope,
  [WS_METHODS.previewAutomationConnect]: AuthOrchestrationOperateScope,
  [WS_METHODS.previewAutomationRespond]: AuthOrchestrationOperateScope,
  [WS_METHODS.previewAutomationFocusHost]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribePreviewEvents]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeDiscoveredLocalServers]: AuthOrchestrationReadScope,
  // A "view and suggest" device holds only these two besides reads. Deciding on a proposal is an
  // operate action: it starts a turn with the text.
  [WS_METHODS.threadProposalSubmit]: AuthOrchestrationProposeScope,
  [WS_METHODS.threadProposalWithdraw]: AuthOrchestrationProposeScope,
  [WS_METHODS.threadProposalResolve]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeThreadProposals]: AuthOrchestrationReadScope,
  // The inbox holds conversations with an outside assistant service, and subscribing runs the
  // connector program with this computer's credentials; the room timeline relays that
  // conversation. Neither belongs to "view and suggest coding threads".
  [WS_METHODS.assistantInboxStatus]: AuthOrchestrationOperateScope,
  [WS_METHODS.assistantInboxSubscribe]: AuthOrchestrationOperateScope,
  [WS_METHODS.assistantInboxAccountsList]: AuthOrchestrationOperateScope,
  [WS_METHODS.assistantInboxSend]: AuthOrchestrationOperateScope,
  [WS_METHODS.assistantRoomStart]: AuthOrchestrationOperateScope,
  [WS_METHODS.assistantRoomStop]: AuthOrchestrationOperateScope,
  [WS_METHODS.assistantRoomForward]: AuthOrchestrationOperateScope,
  [WS_METHODS.assistantRoomTimeline]: AuthOrchestrationOperateScope,
  [WS_METHODS.assistantInboxAnswer]: AuthOrchestrationOperateScope,
  [WS_METHODS.assistantInboxCancel]: AuthOrchestrationOperateScope,
  [WS_METHODS.assistantInboxAccountsAdd]: AuthAccessWriteScope,
  [WS_METHODS.assistantInboxAccountsRemove]: AuthAccessWriteScope,
  [WS_METHODS.assistantInboxAccountsSetDefault]: AuthAccessWriteScope,
  [WS_METHODS.assistantInboxAccountsLoginStart]: AuthAccessWriteScope,
  [WS_METHODS.assistantInboxAccountsLoginFinish]: AuthAccessWriteScope,
  [WS_METHODS.assistantInboxAccountsLogout]: AuthAccessWriteScope,
  // Device state names the machine's SSH hosts and attached devices and its errors quote the
  // hosts' own output; the screens are operate-only too (see DeviceHubProxy).
  [WS_METHODS.deviceConfigure]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceTestHost]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceList]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceOpen]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceClose]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceShutdown]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceDetail]: AuthOrchestrationOperateScope,
  [WS_METHODS.deviceAction]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeDeviceState]: AuthOrchestrationOperateScope,
  [WS_METHODS.subscribeServerConfig]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeServerLifecycle]: AuthOrchestrationReadScope,
  [WS_METHODS.subscribeAuthAccess]: AuthAccessReadScope,
  [WS_METHODS.subscribeBackgroundPolicy]: AuthOrchestrationReadScope,
} as const satisfies Readonly<Record<WsRpcMethod, AuthEnvironmentScope>>;

export function requiredScopeForRpcMethod(method: string): AuthEnvironmentScope {
  if (!Object.hasOwn(RPC_REQUIRED_SCOPES, method)) {
    throw new Error(`RPC method ${method} has no declared authorization scope.`);
  }
  const requiredScope = RPC_REQUIRED_SCOPES[method as WsRpcMethod];
  if (requiredScope === undefined) {
    throw new Error(`RPC method ${method} has no declared authorization scope.`);
  }
  return requiredScope;
}

/** Install denials before registering handlers, including handlers without instrumentation. */
export function authorizeWsRpcHandlers<
  Handlers extends RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof WsRpcGroup>>,
>(scopes: ReadonlyArray<AuthEnvironmentScope>, handlers: Handlers): Handlers {
  const denied = Object.fromEntries(
    Array.from(WsRpcGroup.requests).flatMap(([method, rpc]) => {
      const requiredScope = requiredScopeForRpcMethod(method);
      if (scopes.includes(requiredScope)) return [];
      const error = new EnvironmentAuthorizationError({
        message: `The authenticated token is missing required scope: ${requiredScope}.`,
        requiredScope,
      });
      return [
        [
          method,
          RpcSchema.isStreamSchema(rpc.successSchema)
            ? () => Stream.fail(error)
            : () => Effect.fail(error),
        ],
      ];
    }),
  );
  return Object.assign({}, handlers, denied);
}
