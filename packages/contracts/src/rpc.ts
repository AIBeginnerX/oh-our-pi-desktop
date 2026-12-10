import * as SchemaGetter from "effect/SchemaGetter";
import * as AssistantInbox from "./assistantInbox.ts";
import * as AssistantRoom from "./assistantRoom.ts";
import { SideQuestionInput, SideQuestionResult } from "./sideQuestion.ts";
import {
  ProviderContextBreakdownInput,
  ProviderContextBreakdownResult,
} from "./providerContextBreakdown.ts";
import {
  ChatGptReconnectProfileInput,
  ChatGptReconnectProfile,
  ChatGptImportProfileInput,
  ChatGptHandoffInput,
  ChatGptHandoffState,
} from "./providerSetup.ts";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/unstable/rpc/Rpc";
import * as RpcGroup from "effect/unstable/rpc/RpcGroup";
import { NonNegativeInt, ThreadId, TrimmedNonEmptyString, TurnId } from "./baseSchemas.ts";
import {
  CodexAuthCallbackInput,
  CodexAuthCallbackState,
  ProviderAuthCancelInput,
  ProviderAuthCompleteInput,
  ProviderAuthState,
  ProviderAuthStartInput,
  ProviderAuthRespondInput,
  ProviderInstallCancelInput,
  ProviderInstallState,
  ProviderSetupError,
  ProviderSetupInput,
} from "./providerSetup.ts";

import { ExternalLauncherError, LaunchEditorInput } from "./editor.ts";
import {
  BundledSkillError,
  BundledSkillInstallInput,
  BundledSkillListResult,
} from "./bundledSkill.ts";
import {
  AuthAccessStreamError,
  AuthAccessStreamEvent,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import {
  BackgroundPolicySnapshot,
  ClientActivityReportInput,
  HostPowerSnapshot,
} from "./background.ts";
import {
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemBrowseError,
} from "./filesystem.ts";
import {
  AgentSessionImportInput,
  AgentSessionImportProjectChangedError,
  AgentSessionImportProjectNotFoundError,
  AgentSessionImportResult,
  AgentSessionScanInput,
  AgentSessionScanResult,
  AgentSessionScanError,
} from "./agentSessions.ts";
import {
  AssetAccessError,
  AssetCreateUrlInput,
  AssetCreateUrlResult,
  AttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
  AttachmentUploadSigningKeyError,
} from "./assets.ts";
import {
  WorktreeSetupCancelInput,
  WorktreeSetupCancelResult,
  WorktreeSetupStreamEvent,
  WorktreeSetupSubscribeInput,
} from "./worktreeSetup.ts";
import {
  ReleaseVerificationArtifactNotFoundError,
  ReleaseVerificationBusyError,
  ReleaseVerificationCancelInput,
  ReleaseVerificationCancelResult,
  ReleaseVerificationGetInput,
  ReleaseVerificationGetResult,
  ReleaseVerificationRunInput,
  ReleaseVerificationRunResult,
  ReleaseVerificationThreadNotFoundError,
  ReleaseVerificationUnavailableError,
} from "./releaseVerification.ts";
import {
  SelectedChecksCancelInput,
  SelectedChecksCancelResult,
  SelectedChecksGetResult,
  SelectedChecksRejectedError,
  SelectedChecksResolveOwnershipInput,
  SelectedChecksResolveOwnershipResult,
  SelectedChecksRunInput,
  SelectedChecksRunResult,
  SelectedChecksThreadNotFoundError,
} from "./selectedChecks.ts";
import {
  TaskResultAcceptInput,
  TaskResultGetInput,
  TaskResultGetResult,
  TaskResultMutationResult,
  TaskResultRejectedError,
  TaskResultSetRequirementsInput,
  TaskResultThreadNotFoundError,
  TaskResultWithdrawInput,
} from "./taskResult.ts";
import {
  GitActionProgressEvent,
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  GitCommandError,
  VcsCreateRefInput,
  VcsCreateRefResult,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  GitManagerServiceError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  VcsPullInput,
  GitPullRequestRefInput,
  VcsPullResult,
  VcsRemoveWorktreeInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  VcsStatusInput,
  VcsStatusResult,
  VcsStatusStreamEvent,
} from "./git.ts";
import {
  ReviewDiffFileContentsInput,
  ReviewDiffFileContentsResult,
  ReviewDiffPreviewError,
  ReviewDiffPreviewInput,
  ReviewDiffPreviewResult,
} from "./review.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import {
  ClientOrchestrationCommand,
  ORCHESTRATION_WS_METHODS,
  OrchestrationDispatchCommandError,
  RuntimeModeCeilingError,
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetFullThreadDiffInput,
  OrchestrationGetThreadHandoffSeedError,
  OrchestrationGetThreadHandoffSeedInput,
  OrchestrationGetSnapshotError,
  OrchestrationSearchThreadsError,
  OrchestrationSearchThreadsInput,
  OrchestrationGetTurnDiffError,
  OrchestrationGetTurnDiffInput,
  OrchestrationRpcSchemas,
  OrchestrationGetWorkflowScriptError,
} from "./orchestration.ts";
import {
  ProviderUploadFeedbackError,
  ProviderUploadFeedbackInput,
  ProviderUploadFeedbackResult,
} from "./provider.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  PullRequestActionInput,
  PullRequestActivity,
  PullRequestCommentInput,
  PullRequestCommentUpdateInput,
  PullRequestDetail,
  PullRequestPreview,
  PullRequestDiffFileContentsInput,
  PullRequestDiffFileContentsResult,
  PullRequestFilesViewedResult,
  PullRequestInvalidateInput,
  PullRequestListInput,
  PullRequestListResult,
  PullRequestListStatsInput,
  PullRequestListStatsResult,
  PullRequestOperationError,
  PullRequestReactionInput,
  PullRequestRef,
  PullRequestRoutingResult,
  PullRequestRoutingIdentityInput,
  PullRequestRoutingIdentityResult,
  PullRequestStack,
  PullRequestLinkedThreadsResult,
  PullRequestSummary,
  PullRequestReviewerCandidateList,
  PullRequestReviewerRequestInput,
  PullRequestLabelCandidateList,
  PullRequestLabelChangeInput,
  PullRequestSetFilesViewedInput,
  PullRequestSubmitReviewInput,
  PullRequestThreadCommentsInput,
  PullRequestThreadCommentsResult,
  PullRequestThreadReplyInput,
  PullRequestThreadResolutionInput,
  PullRequestUnavailableError,
  PullRequestUpdateInput,
} from "./pullRequest.ts";
import {
  RelayClientInstallFailedError,
  RelayClientInstallProgressEventSchema,
  RelayClientStatusSchema,
} from "./relayClient.ts";
import {
  ProjectListEntriesError,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
  ProjectReadFileError,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectSearchContentsError,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "./project.ts";
import {
  ProjectMemoryAcknowledgeThreadInput,
  ProjectMemoryAcknowledgeThreadResult,
  ProjectMemoryConflictError,
  ProjectMemoryCreateInput,
  ProjectMemoryDeleteInput,
  ProjectMemoryGetInput,
  ProjectMemoryGetResult,
  ProjectMemoryListInput,
  ProjectMemoryListResult,
  ProjectMemoryNotFoundError,
  ProjectMemoryAnalyseInput,
  ProjectMemoryAnalyseResult,
  ProjectMemoryTidyDecisionInput,
  ProjectMemoryTidyListInput,
  ProjectMemoryTidyListResult,
  ProjectMemoryProposalDecisionInput,
  ProjectMemoryProposalListInput,
  ProjectMemoryProposalListResult,
  ProjectMemoryRejectedError,
  ProjectMemorySearchInput,
  ProjectMemorySearchResult,
  ProjectMemoryStoreError,
  ProjectMemorySentToThread,
  ProjectMemorySentToThreadInput,
  ProjectMemoryThreadState,
  ProjectMemoryThreadStateInput,
  ProjectMemoryUpdateInput,
  ProjectMemoryWriteResult,
} from "./projectMemory.ts";
import {
  ActivateProjectSkillInput,
  CreateProjectSkillCandidateInput,
  DeleteProjectSkillInput,
  DeriveProjectSkillReviewDraftInput,
  DeriveProjectSkillReviewDraftResult,
  GetProjectSkillInput,
  ListProjectSkillsInput,
  ProjectSkillDeleteResult,
  ProjectSkillDetail,
  ProjectSkillJudgmentRecord,
  ProjectSkillListResult,
  ProjectSkillStoreConflictError,
  ProjectSkillStoreError,
  ProjectSkillStoreNotFoundError,
  ProjectSkillStoreRejectedError,
  ProjectSkillTransitionResult,
  ProjectSkillVersionView,
  ProjectSkillWithdrawResult,
  RecordProjectSkillJudgmentInput,
  RetireProjectSkillInput,
  ReviseProjectSkillInput,
  WithdrawProjectSkillJudgmentInput,
} from "./projectSkillStore.ts";
import {
  TerminalAttachInput,
  TerminalAttachStreamEvent,
  TerminalClearInput,
  TerminalCloseInput,
  TerminalError,
  TerminalEvent,
  TerminalMetadataStreamEvent,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalRestartInput,
  TerminalSessionSnapshot,
  TerminalWriteInput,
} from "./terminal.ts";
import {
  DiscoveredLocalServerList,
  ConfiguredLocalServerUrls,
  PreviewCloseInput,
  PreviewError,
  PreviewEvent,
  PreviewListInput,
  PreviewListResult,
  PreviewNavigateInput,
  PreviewOpenInput,
  PreviewRefreshInput,
  PreviewReportStatusInput,
  PreviewResizeInput,
  PreviewSessionSnapshot,
} from "./preview.ts";
import {
  DeviceActionInput,
  DeviceCloseInput,
  DeviceConfigureInput,
  DeviceDetail,
  DeviceDetailInput,
  DeviceError,
  DeviceListInput,
  SshDeviceHostConfig,
  DeviceHostSummary,
  DeviceOpenInput,
  DeviceServiceState,
  DeviceSession,
  DeviceShutdownInput,
} from "./device.ts";
import {
  PreviewAutomationError,
  PreviewAutomationHost,
  PreviewAutomationHostFocus,
  PreviewAutomationResponse,
  PreviewAutomationStreamEvent,
} from "./previewAutomation.ts";
import {
  ServerConfigStreamEvent,
  DesktopUpdateCommitInput,
  ServerConfig,
  ServerProviderUpdateError,
  ServerProviderUpdateInput,
  ServerLifecycleStreamEvent,
  ServerRemoveKeybindingInput,
  ServerRemoveKeybindingResult,
  ServerProviderUpdatedPayload,
  ServerSelfUpdateError,
  ServerSelfUpdateInput,
  ServerSelfUpdateProgressEvent,
  ServerSelfUpdateResult,
  ServerTraceDiagnosticsResult,
  ServerProcessDiagnosticsResult,
  ServerProcessResourceHistoryInput,
  ServerProcessResourceHistoryResult,
  ServerSignalProcessInput,
  ServerSignalProcessResult,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import {
  HostResourcesSnapshot,
  ResourceTelemetryHistory,
  ResourceTelemetryHistoryInput,
  ResourceTelemetryRetryResult,
  ResourceTelemetrySnapshot,
} from "./resourceTelemetry.ts";
import {
  UsageLimitSourceError,
  ProviderConsumeResetCreditInput,
  ProviderConsumeResetCreditResult,
} from "./providerUsageLimits.ts";
import {
  OwnedResultUsageInput,
  OwnedResultUsageOutcome,
  OwnedResultUsageReadError,
} from "./ownedUsage.ts";
import {
  CrewRetryTaskError,
  CrewRetryTaskInput,
  CrewRetryTaskResult,
  CrewScorecard,
  CrewScorecardReadError,
  CrewStopTasksError,
  CrewStopTasksInput,
  CrewStopTasksResult,
} from "./crew.ts";
import { UsagePricing, UsageReadError, UsageSummary, UsageSummaryInput } from "./usage.ts";
import { ServerSettings, ServerSettingsError, ServerSettingsPatch } from "./settings.ts";
import {
  ProjectCloneActionInput,
  ProjectCloneActionResult,
  ProjectCloneListEvent,
  ProjectCloneStartInput,
  ProjectCloneStartResult,
  ProjectCloneSubscribeInput,
} from "./projectClone.ts";
import {
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  SourceControlDiscoveryResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryError,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
} from "./sourceControl.ts";
import {
  ThreadProposal,
  ThreadProposalError,
  ThreadProposalEvent,
  ThreadProposalResolveInput,
  ThreadProposalSubmitInput,
  ThreadProposalSubscribeInput,
  ThreadProposalWithdrawInput,
} from "./threadProposal.ts";
import { VcsError } from "./vcs.ts";

export const WS_METHODS = {
  // Project registry methods
  projectsList: "projects.list",
  projectsAdd: "projects.add",
  projectsRemove: "projects.remove",
  projectsListEntries: "projects.listEntries",
  projectsReadFile: "projects.readFile",
  projectsSearchContents: "projects.searchContents",
  projectsSearchEntries: "projects.searchEntries",
  projectsWriteFile: "projects.writeFile",

  // Shell methods
  shellOpenInEditor: "shell.openInEditor",

  // Filesystem methods
  filesystemBrowse: "filesystem.browse",
  agentSessionsScan: "agentSessions.scan",
  agentSessionsImport: "agentSessions.import",
  assetsCreateUrl: "assets.createUrl",
  attachmentsCreateUploadUrl: "attachments.createUploadUrl",
  attachmentsDelete: "attachments.delete",

  // Provider methods
  threadSideQuestion: "thread.sideQuestion",
  providerContextBreakdown: "provider.contextBreakdown",
  providerUploadFeedback: "provider.uploadFeedback",
  providerAuthStart: "provider.auth.start",
  providerConsumeResetCredit: "provider.consumeResetCredit",
  providerAuthComplete: "provider.auth.complete",
  chatGptReconnectProfile: "provider.chatgpt.reconnect-profile",
  chatGptImportProfile: "provider.chatgpt.import-profile",
  chatGptHandoffSubscribe: "provider.chatgpt.handoff.subscribe",
  codexAuthCallbackSubscribe: "provider.codex.auth-callback.subscribe",
  providerAuthRespond: "provider.auth.respond",
  providerAuthCancel: "provider.auth.cancel",
  providerAuthLogout: "provider.auth.logout",
  providerAuthSubscribe: "provider.auth.subscribe",
  providerInstallStart: "provider.install.start",
  providerInstallCancel: "provider.install.cancel",
  providerInstallSubscribe: "provider.install.subscribe",
  providerInstallRemove: "provider.install.remove",

  // VCS methods
  vcsPull: "vcs.pull",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsListRefs: "vcs.listRefs",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsCreateRef: "vcs.createRef",
  vcsSwitchRef: "vcs.switchRef",
  vcsInit: "vcs.init",

  // Git workflow methods
  gitRunStackedAction: "git.runStackedAction",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",

  // Review methods
  reviewGetDiffPreview: "review.getDiffPreview",
  reviewGetDiffFileContents: "review.getDiffFileContents",

  // Terminal methods
  terminalOpen: "terminal.open",
  terminalAttach: "terminal.attach",
  terminalWrite: "terminal.write",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalRestart: "terminal.restart",
  terminalClose: "terminal.close",

  // Preview methods
  previewOpen: "preview.open",
  previewNavigate: "preview.navigate",
  previewResize: "preview.resize",
  previewRefresh: "preview.refresh",
  previewClose: "preview.close",
  previewList: "preview.list",
  previewReportStatus: "preview.reportStatus",
  previewAutomationConnect: "previewAutomation.connect",
  previewAutomationRespond: "previewAutomation.respond",
  previewAutomationFocusHost: "previewAutomation.focusHost",

  // "View and suggest" devices propose message text; an operating session decides on it.
  threadProposalSubmit: "threadProposal.submit",
  threadProposalWithdraw: "threadProposal.withdraw",
  threadProposalResolve: "threadProposal.resolve",
  subscribeThreadProposals: "subscribeThreadProposals",
  assistantInboxStatus: "assistantInbox.status",
  assistantInboxSubscribe: "assistantInbox.subscribe",
  assistantInboxSend: "assistantInbox.send",
  assistantRoomStart: "assistantRoom.start",
  assistantRoomStop: "assistantRoom.stop",
  assistantRoomForward: "assistantRoom.forward",
  assistantRoomTimeline: "assistantRoom.timeline",
  assistantInboxAnswer: "assistantInbox.answer",
  assistantInboxCancel: "assistantInbox.cancel",
  assistantInboxAccountsList: "assistantInbox.accounts.list",
  assistantInboxAccountsAdd: "assistantInbox.accounts.add",
  assistantInboxAccountsRemove: "assistantInbox.accounts.remove",
  assistantInboxAccountsSetDefault: "assistantInbox.accounts.setDefault",
  assistantInboxAccountsLoginStart: "assistantInbox.accounts.loginStart",
  assistantInboxAccountsLoginFinish: "assistantInbox.accounts.loginFinish",
  assistantInboxAccountsLogout: "assistantInbox.accounts.logout",

  // Device methods
  deviceConfigure: "device.configure",
  deviceList: "device.list",
  deviceTestHost: "device.testHost",
  deviceOpen: "device.open",
  deviceClose: "device.close",
  deviceShutdown: "device.shutdown",
  deviceDetail: "device.detail",
  deviceAction: "device.action",

  // Server meta
  serverProbe: "server.probe",
  serverGetConfig: "server.getConfig",
  serverRefreshProviders: "server.refreshProviders",
  serverUpdateProvider: "server.updateProvider",
  serverUpdateServer: "server.updateServer",
  serverUpdateServerWithProgress: "server.updateServerWithProgress",
  serverCommitDesktopUpdate: "server.commitDesktopUpdate",
  serverUpsertKeybinding: "server.upsertKeybinding",
  serverRemoveKeybinding: "server.removeKeybinding",
  serverGetSettings: "server.getSettings",
  serverUpdateSettings: "server.updateSettings",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  serverGetTraceDiagnostics: "server.getTraceDiagnostics",
  serverListBundledSkills: "server.listBundledSkills",
  serverInstallBundledSkill: "server.installBundledSkill",
  serverGetProcessDiagnostics: "server.getProcessDiagnostics",
  serverGetHostResources: "server.getHostResources",
  serverGetProcessResourceHistory: "server.getProcessResourceHistory",
  serverGetResourceTelemetryHistory: "server.getResourceTelemetryHistory",
  serverRetryResourceTelemetry: "server.retryResourceTelemetry",
  serverSignalProcess: "server.signalProcess",
  serverReportClientActivity: "server.reportClientActivity",
  serverReportHostPowerState: "server.reportHostPowerState",
  serverGetBackgroundPolicy: "server.getBackgroundPolicy",
  serverGetUsageSummary: "server.getUsageSummary",
  serverRefreshUsageRates: "server.refreshUsageRates",
  usageGetThreadResults: "usage.getThreadResults",
  threadUsageSummary: "thread.usageSummary",

  // Crew methods
  crewRetryTask: "crew.retryTask",
  crewScorecard: "crew.scorecard",
  crewStopTasks: "crew.stopTasks",

  // Cloud environment methods
  cloudGetRelayClientStatus: "cloud.getRelayClientStatus",
  cloudInstallRelayClient: "cloud.installRelayClient",

  // Pull request methods
  pullRequestsList: "pullRequests.list",
  pullRequestsListStats: "pullRequests.listStats",
  pullRequestsSummary: "pullRequests.summary",
  pullRequestsRouting: "pullRequests.routing",
  pullRequestsRoutingIdentity: "pullRequests.routingIdentity",
  pullRequestsStack: "pullRequests.stack",
  pullRequestsLinkedThreads: "pullRequests.linkedThreads",
  pullRequestsDetail: "pullRequests.detail",
  pullRequestsPreview: "pullRequests.preview",
  pullRequestsActivity: "pullRequests.activity",
  pullRequestsThreadComments: "pullRequests.threadComments",
  pullRequestsDiffFileContents: "pullRequests.diffFileContents",
  pullRequestsFilesViewed: "pullRequests.filesViewed",
  pullRequestsSetFilesViewed: "pullRequests.setFilesViewed",
  pullRequestsRunAction: "pullRequests.runAction",
  pullRequestsUpdate: "pullRequests.update",
  pullRequestsComment: "pullRequests.comment",
  pullRequestsUpdateComment: "pullRequests.updateComment",
  pullRequestsSubmitReview: "pullRequests.submitReview",
  pullRequestsReplyToThread: "pullRequests.replyToThread",
  pullRequestsSetThreadResolution: "pullRequests.setThreadResolution",
  pullRequestsSetReaction: "pullRequests.setReaction",
  pullRequestsInvalidate: "pullRequests.invalidate",
  pullRequestsSubscribeRefreshes: "pullRequests.subscribeRefreshes",
  pullRequestsReviewerCandidates: "pullRequests.reviewerCandidates",
  pullRequestsRequestReviewers: "pullRequests.requestReviewers",
  pullRequestsLabelCandidates: "pullRequests.labelCandidates",
  pullRequestsSetLabels: "pullRequests.setLabels",

  // Source control methods
  sourceControlLookupRepository: "sourceControl.lookupRepository",
  sourceControlCloneRepository: "sourceControl.cloneRepository",
  sourceControlPublishRepository: "sourceControl.publishRepository",
  projectCloneStart: "projectClone.start",
  projectCloneCancel: "projectClone.cancel",
  projectCloneRetry: "projectClone.retry",
  subscribeProjectClones: "subscribeProjectClones",

  // Project memory methods
  projectMemoryList: "projectMemory.list",
  projectMemorySearch: "projectMemory.search",
  projectMemoryGet: "projectMemory.get",
  projectMemoryCreate: "projectMemory.create",
  projectMemoryUpdate: "projectMemory.update",
  projectMemoryDelete: "projectMemory.delete",
  projectMemoryThreadState: "projectMemory.threadState",
  projectMemorySentToThread: "projectMemory.sentToThread",
  projectMemoryAcknowledgeThread: "projectMemory.acknowledgeThread",
  projectMemoryListProposals: "projectMemory.listProposals",
  projectMemoryApproveProposal: "projectMemory.approveProposal",
  projectMemoryRejectProposal: "projectMemory.rejectProposal",
  projectMemoryAnalyse: "projectMemory.analyse",
  projectMemoryListTidy: "projectMemory.listTidy",
  projectMemoryApplyTidy: "projectMemory.applyTidy",
  projectMemoryDismissTidy: "projectMemory.dismissTidy",

  // Project skill methods
  projectSkillList: "projectSkill.list",
  projectSkillGet: "projectSkill.get",
  projectSkillCreateCandidate: "projectSkill.createCandidate",
  projectSkillDeriveDraft: "projectSkill.deriveDraft",
  projectSkillRevise: "projectSkill.revise",
  projectSkillRecordJudgment: "projectSkill.recordJudgment",
  projectSkillWithdrawJudgment: "projectSkill.withdrawJudgment",
  projectSkillDelete: "projectSkill.delete",
  projectSkillActivate: "projectSkill.activate",
  projectSkillRetire: "projectSkill.retire",

  // Streaming subscriptions
  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeWorktreeSetup: "subscribeWorktreeSetup",
  worktreeSetupCancel: "worktreeSetup.cancel",
  releaseVerificationGet: "releaseVerification.get",
  releaseVerificationRun: "releaseVerification.run",
  releaseVerificationCancel: "releaseVerification.cancel",
  selectedChecksGet: "selectedChecks.get",
  selectedChecksRun: "selectedChecks.run",
  selectedChecksCancel: "selectedChecks.cancel",
  selectedChecksResolveOwnership: "selectedChecks.resolveOwnership",
  taskResultGet: "taskResult.get",
  taskResultSetRequirements: "taskResult.setRequirements",
  taskResultAccept: "taskResult.accept",
  taskResultWithdraw: "taskResult.withdraw",
  subscribeTerminalEvents: "subscribeTerminalEvents",
  subscribeTerminalMetadata: "subscribeTerminalMetadata",
  subscribePreviewEvents: "subscribePreviewEvents",
  subscribeDiscoveredLocalServers: "subscribeDiscoveredLocalServers",
  subscribeDeviceState: "subscribeDeviceState",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeAuthAccess: "subscribeAuthAccess",
  subscribeBackgroundPolicy: "subscribeBackgroundPolicy",
  subscribeResourceTelemetry: "subscribeResourceTelemetry",
} as const;

const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerRemoveKeybindingRpc = Rpc.make(WS_METHODS.serverRemoveKeybinding, {
  payload: ServerRemoveKeybindingInput,
  success: ServerRemoveKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsServerProbeRpc = Rpc.make(WS_METHODS.serverProbe, {
  payload: Schema.Struct({}),
  success: Schema.Struct({}),
  error: EnvironmentAuthorizationError,
});

const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfig,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    /**
     * When supplied, only refresh this specific provider instance. When
     * omitted, refresh all configured instances — the legacy `refresh()`
     * behaviour retained for transports that still dispatch untargeted
     * refreshes.
     */
    instanceId: Schema.optional(ProviderInstanceId),
    cwd: Schema.optional(TrimmedNonEmptyString),
    /** Explicit user request: bypass T3-owned caches and rediscover models.
     * Background status refreshes must not open agent sessions. */
    refreshModels: Schema.optional(Schema.Boolean),
  }),
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([EnvironmentAuthorizationError, ProviderSetupError]),
});

const WsServerUpdateProviderRpc = Rpc.make(WS_METHODS.serverUpdateProvider, {
  payload: ServerProviderUpdateInput,
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([ServerProviderUpdateError, EnvironmentAuthorizationError]),
});

const ProviderSetupRpcError = Schema.Union([ProviderSetupError, EnvironmentAuthorizationError]);

const WsProviderConsumeResetCreditRpc = Rpc.make(WS_METHODS.providerConsumeResetCredit, {
  payload: ProviderConsumeResetCreditInput,
  success: ProviderConsumeResetCreditResult,
  error: Schema.Union([ProviderSetupError, UsageLimitSourceError, EnvironmentAuthorizationError]),
});

const WsProviderAuthStartRpc = Rpc.make(WS_METHODS.providerAuthStart, {
  payload: ProviderAuthStartInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthRespondRpc = Rpc.make(WS_METHODS.providerAuthRespond, {
  payload: ProviderAuthRespondInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthCompleteRpc = Rpc.make(WS_METHODS.providerAuthComplete, {
  payload: ProviderAuthCompleteInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsChatGptReconnectProfileRpc = Rpc.make(WS_METHODS.chatGptReconnectProfile, {
  payload: ChatGptReconnectProfileInput,
  success: Schema.NullOr(ChatGptReconnectProfile),
  error: ProviderSetupRpcError,
});
const WsChatGptImportProfileRpc = Rpc.make(WS_METHODS.chatGptImportProfile, {
  payload: ChatGptImportProfileInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});
const WsChatGptHandoffSubscribeRpc = Rpc.make(WS_METHODS.chatGptHandoffSubscribe, {
  payload: ChatGptHandoffInput,
  success: ChatGptHandoffState,
  error: ProviderSetupRpcError,
  stream: true,
});
const WsCodexAuthCallbackSubscribeRpc = Rpc.make(WS_METHODS.codexAuthCallbackSubscribe, {
  payload: CodexAuthCallbackInput,
  success: CodexAuthCallbackState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderAuthCancelRpc = Rpc.make(WS_METHODS.providerAuthCancel, {
  payload: ProviderAuthCancelInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthLogoutRpc = Rpc.make(WS_METHODS.providerAuthLogout, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
});

const WsProviderAuthSubscribeRpc = Rpc.make(WS_METHODS.providerAuthSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderAuthState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallStartRpc = Rpc.make(WS_METHODS.providerInstallStart, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallCancelRpc = Rpc.make(WS_METHODS.providerInstallCancel, {
  payload: ProviderInstallCancelInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsProviderInstallSubscribeRpc = Rpc.make(WS_METHODS.providerInstallSubscribe, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
  stream: true,
});

const WsProviderInstallRemoveRpc = Rpc.make(WS_METHODS.providerInstallRemove, {
  payload: ProviderSetupInput,
  success: ProviderInstallState,
  error: ProviderSetupRpcError,
});

const WsServerListBundledSkillsRpc = Rpc.make(WS_METHODS.serverListBundledSkills, {
  payload: Schema.Struct({}),
  success: BundledSkillListResult,
  error: Schema.Union([BundledSkillError, EnvironmentAuthorizationError]),
});

const WsServerInstallBundledSkillRpc = Rpc.make(WS_METHODS.serverInstallBundledSkill, {
  payload: BundledSkillInstallInput,
  success: BundledSkillListResult,
  error: Schema.Union([BundledSkillError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerRpc = Rpc.make(WS_METHODS.serverUpdateServer, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsServerUpdateServerWithProgressRpc = Rpc.make(WS_METHODS.serverUpdateServerWithProgress, {
  payload: ServerSelfUpdateInput,
  success: ServerSelfUpdateProgressEvent,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerCommitDesktopUpdateRpc = Rpc.make(WS_METHODS.serverCommitDesktopUpdate, {
  payload: DesktopUpdateCommitInput,
  success: ServerSelfUpdateResult,
  error: Schema.Union([ServerSelfUpdateError, EnvironmentAuthorizationError]),
});

const WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {
  payload: Schema.Struct({}),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: Schema.Struct({ patch: ServerSettingsPatch }),
  success: ServerSettings,
  error: Schema.Union([
    ServerSettingsError,
    RuntimeModeCeilingError,
    EnvironmentAuthorizationError,
  ]),
});

const WsServerDiscoverSourceControlRpc = Rpc.make(WS_METHODS.serverDiscoverSourceControl, {
  payload: Schema.Struct({}),
  success: SourceControlDiscoveryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetTraceDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetTraceDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerTraceDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessDiagnosticsRpc = Rpc.make(WS_METHODS.serverGetProcessDiagnostics, {
  payload: Schema.Struct({}),
  success: ServerProcessDiagnosticsResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetHostResourcesRpc = Rpc.make(WS_METHODS.serverGetHostResources, {
  payload: Schema.Struct({}),
  success: HostResourcesSnapshot,
  error: EnvironmentAuthorizationError,
});

const WsServerGetProcessResourceHistoryRpc = Rpc.make(WS_METHODS.serverGetProcessResourceHistory, {
  payload: ServerProcessResourceHistoryInput,
  success: ServerProcessResourceHistoryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetResourceTelemetryHistoryRpc = Rpc.make(
  WS_METHODS.serverGetResourceTelemetryHistory,
  {
    payload: ResourceTelemetryHistoryInput,
    success: ResourceTelemetryHistory,
    error: EnvironmentAuthorizationError,
  },
);

const WsServerRetryResourceTelemetryRpc = Rpc.make(WS_METHODS.serverRetryResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetryRetryResult,
  error: EnvironmentAuthorizationError,
});

const WsServerGetUsageSummaryRpc = Rpc.make(WS_METHODS.serverGetUsageSummary, {
  payload: UsageSummaryInput,
  success: UsageSummary,
  error: Schema.Union([EnvironmentAuthorizationError, UsageReadError]),
});

const ThreadUsageDimension = Schema.Struct({ sum: Schema.Number, reportedTurns: NonNegativeInt });
export const ThreadUsageCost = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("reported"), usd: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("estimated"), usd: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("unknown") }),
]);
const ThreadUsageTotals = Schema.Struct({
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedInputTokens: ThreadUsageDimension,
  cacheCreationTokens: ThreadUsageDimension,
  turns: NonNegativeInt,
  cacheRate: Schema.NullOr(Schema.Number),
  cost: ThreadUsageCost,
});
/**
 * One thread-usage-summary request. `turnId` narrows the summary to that
 * turn's usage; without it the summary covers the whole thread family. Kept
 * separate from `OwnedResultUsageInput`, which the per-result usage read owns.
 */
export const ThreadUsageSummaryInput = Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
});
export type ThreadUsageSummaryInput = typeof ThreadUsageSummaryInput.Type;

/** A thread's latest context window: tokens in use and, when known, the window size. */
const ThreadUsageContext = Schema.Struct({
  usedTokens: Schema.Number,
  maxTokens: Schema.NullOr(Schema.Number),
});

/**
 * How far the summary reached. `turn` scopes to the named turn's request on
 * current servers, but older servers counted only that turn. Clients may label
 * it as a whole request only when `requestAggregated` is true. `thread` counts
 * the whole thread family; servers predating scoping omit `scope`.
 *
 * A model row's `context` is the fullest latest context window among the
 * counted threads that ran on that model; absent when none reported one.
 */
export const ThreadUsageSummary = Schema.Struct({
  threadId: ThreadId,
  status: Schema.Literals(["ok", "too-large"]),
  scope: Schema.optional(Schema.Literals(["turn", "thread"])),
  // Only explicit confirmation distinguishes request totals from legacy per-turn totals.
  requestAggregated: Schema.optional(Schema.Boolean),
  totals: ThreadUsageTotals,
  models: Schema.Array(
    Schema.Struct({
      ...ThreadUsageTotals.fields,
      model: Schema.String,
      driver: Schema.String,
      context: Schema.optional(ThreadUsageContext),
    }),
  ),
});
export type ThreadUsageSummary = typeof ThreadUsageSummary.Type;
export const WsThreadUsageSummaryRpc = Rpc.make(WS_METHODS.threadUsageSummary, {
  payload: ThreadUsageSummaryInput,
  success: ThreadUsageSummary,
  error: Schema.Union([EnvironmentAuthorizationError, OwnedResultUsageReadError]),
});

export const WsUsageGetThreadResultsRpc = Rpc.make(WS_METHODS.usageGetThreadResults, {
  payload: OwnedResultUsageInput,
  success: OwnedResultUsageOutcome,
  error: Schema.Union([EnvironmentAuthorizationError, OwnedResultUsageReadError]),
});

const WsCrewRetryTaskRpc = Rpc.make(WS_METHODS.crewRetryTask, {
  payload: CrewRetryTaskInput,
  success: CrewRetryTaskResult,
  error: Schema.Union([CrewRetryTaskError, RuntimeModeCeilingError, EnvironmentAuthorizationError]),
});

const WsCrewStopTasksRpc = Rpc.make(WS_METHODS.crewStopTasks, {
  payload: CrewStopTasksInput,
  success: CrewStopTasksResult,
  error: Schema.Union([CrewStopTasksError, EnvironmentAuthorizationError]),
});

const WsCrewScorecardRpc = Rpc.make(WS_METHODS.crewScorecard, {
  payload: Schema.Struct({}),
  success: CrewScorecard,
  error: Schema.Union([CrewScorecardReadError, EnvironmentAuthorizationError]),
});

/**
 * Refetches the model rate table ahead of its daily TTL, so a model released
 * since the last fetch gets priced. The next usage summary uses the new table.
 */
const WsServerRefreshUsageRatesRpc = Rpc.make(WS_METHODS.serverRefreshUsageRates, {
  payload: Schema.Struct({}),
  success: UsagePricing,
  error: EnvironmentAuthorizationError,
});

const WsServerSignalProcessRpc = Rpc.make(WS_METHODS.serverSignalProcess, {
  payload: ServerSignalProcessInput,
  success: ServerSignalProcessResult,
  error: EnvironmentAuthorizationError,
});

const WsCloudGetRelayClientStatusRpc = Rpc.make(WS_METHODS.cloudGetRelayClientStatus, {
  payload: Schema.Struct({}),
  success: RelayClientStatusSchema,
  error: EnvironmentAuthorizationError,
});

const WsCloudInstallRelayClientRpc = Rpc.make(WS_METHODS.cloudInstallRelayClient, {
  payload: Schema.Struct({}),
  success: RelayClientInstallProgressEventSchema,
  error: Schema.Union([RelayClientInstallFailedError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsServerReportClientActivityRpc = Rpc.make(WS_METHODS.serverReportClientActivity, {
  payload: ClientActivityReportInput,
  error: EnvironmentAuthorizationError,
});

const WsServerReportHostPowerStateRpc = Rpc.make(WS_METHODS.serverReportHostPowerState, {
  payload: HostPowerSnapshot,
  error: EnvironmentAuthorizationError,
});

const WsServerGetBackgroundPolicyRpc = Rpc.make(WS_METHODS.serverGetBackgroundPolicy, {
  payload: Schema.Struct({}),
  success: BackgroundPolicySnapshot,
  error: EnvironmentAuthorizationError,
});

const PullRequestRpcError = Schema.Union([
  PullRequestUnavailableError,
  PullRequestOperationError,
  EnvironmentAuthorizationError,
]);

const WsPullRequestsListRpc = Rpc.make(WS_METHODS.pullRequestsList, {
  payload: PullRequestListInput,
  success: PullRequestListResult,
  error: PullRequestRpcError,
});

/**
 * The line counts for rows already on the page. Its own call because on GitHub the pair costs
 * 40-60% of the listing read that answers everything else on the row, so the rows arrive first
 * and their stats a moment later.
 */
const WsPullRequestsListStatsRpc = Rpc.make(WS_METHODS.pullRequestsListStats, {
  payload: PullRequestListStatsInput,
  success: PullRequestListStatsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingRpc = Rpc.make(WS_METHODS.pullRequestsRouting, {
  payload: PullRequestRef,
  success: PullRequestRoutingResult,
  error: PullRequestRpcError,
});

const WsPullRequestsRoutingIdentityRpc = Rpc.make(WS_METHODS.pullRequestsRoutingIdentity, {
  payload: PullRequestRoutingIdentityInput,
  success: PullRequestRoutingIdentityResult,
  error: PullRequestRpcError,
});

const WsPullRequestsSummaryRpc = Rpc.make(WS_METHODS.pullRequestsSummary, {
  payload: PullRequestRef,
  success: PullRequestSummary,
  error: PullRequestRpcError,
});

const WsPullRequestsStackRpc = Rpc.make(WS_METHODS.pullRequestsStack, {
  payload: PullRequestRef,
  success: Schema.NullOr(PullRequestStack),
  error: PullRequestRpcError,
});

const WsPullRequestsLinkedThreadsRpc = Rpc.make(WS_METHODS.pullRequestsLinkedThreads, {
  payload: PullRequestRef,
  success: PullRequestLinkedThreadsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDetailRpc = Rpc.make(WS_METHODS.pullRequestsDetail, {
  payload: PullRequestRef,
  success: PullRequestDetail,
  error: PullRequestRpcError,
});

const WsPullRequestsPreviewRpc = Rpc.make(WS_METHODS.pullRequestsPreview, {
  payload: PullRequestRef,
  success: PullRequestPreview,
  error: PullRequestRpcError,
});

const WsPullRequestsActivityRpc = Rpc.make(WS_METHODS.pullRequestsActivity, {
  payload: PullRequestRef,
  success: PullRequestActivity,
  error: PullRequestRpcError,
});

const WsPullRequestsThreadCommentsRpc = Rpc.make(WS_METHODS.pullRequestsThreadComments, {
  payload: PullRequestThreadCommentsInput,
  success: PullRequestThreadCommentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsDiffFileContentsRpc = Rpc.make(WS_METHODS.pullRequestsDiffFileContents, {
  payload: PullRequestDiffFileContentsInput,
  success: PullRequestDiffFileContentsResult,
  error: PullRequestRpcError,
});

const WsPullRequestsFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsFilesViewed, {
  payload: PullRequestRef,
  success: PullRequestFilesViewedResult,
  error: PullRequestRpcError,
});

const WsPullRequestsSetFilesViewedRpc = Rpc.make(WS_METHODS.pullRequestsSetFilesViewed, {
  payload: PullRequestSetFilesViewedInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsRunActionRpc = Rpc.make(WS_METHODS.pullRequestsRunAction, {
  payload: PullRequestActionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateRpc = Rpc.make(WS_METHODS.pullRequestsUpdate, {
  payload: PullRequestUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsCommentRpc = Rpc.make(WS_METHODS.pullRequestsComment, {
  payload: PullRequestCommentInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsUpdateCommentRpc = Rpc.make(WS_METHODS.pullRequestsUpdateComment, {
  payload: PullRequestCommentUpdateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubmitReviewRpc = Rpc.make(WS_METHODS.pullRequestsSubmitReview, {
  payload: PullRequestSubmitReviewInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsReplyToThreadRpc = Rpc.make(WS_METHODS.pullRequestsReplyToThread, {
  payload: PullRequestThreadReplyInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetThreadResolutionRpc = Rpc.make(WS_METHODS.pullRequestsSetThreadResolution, {
  payload: PullRequestThreadResolutionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSetReactionRpc = Rpc.make(WS_METHODS.pullRequestsSetReaction, {
  payload: PullRequestReactionInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsInvalidateRpc = Rpc.make(WS_METHODS.pullRequestsInvalidate, {
  payload: PullRequestInvalidateInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsPullRequestsSubscribeRefreshesRpc = Rpc.make(WS_METHODS.pullRequestsSubscribeRefreshes, {
  payload: Schema.Struct({}),
  success: NonNegativeInt,
  error: EnvironmentAuthorizationError,
  stream: true,
});

/**
 * Read on its own rather than as part of the detail: the people who may be asked are only wanted
 * once somebody opens the menu, and reading them with every change request would spend a request
 * per host on a list nobody looked at.
 */
const WsPullRequestsReviewerCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsReviewerCandidates, {
  payload: PullRequestRef,
  success: PullRequestReviewerCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsRequestReviewersRpc = Rpc.make(WS_METHODS.pullRequestsRequestReviewers, {
  payload: PullRequestReviewerRequestInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

/** Read when the label menu opens, for the same reason the reviewer candidates are. */
const WsPullRequestsLabelCandidatesRpc = Rpc.make(WS_METHODS.pullRequestsLabelCandidates, {
  payload: PullRequestRef,
  success: PullRequestLabelCandidateList,
  error: PullRequestRpcError,
});

const WsPullRequestsSetLabelsRpc = Rpc.make(WS_METHODS.pullRequestsSetLabels, {
  payload: PullRequestLabelChangeInput,
  success: Schema.Void,
  error: PullRequestRpcError,
});

const WsSourceControlLookupRepositoryRpc = Rpc.make(WS_METHODS.sourceControlLookupRepository, {
  payload: SourceControlRepositoryLookupInput,
  success: SourceControlRepositoryInfo,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSourceControlCloneRepositoryRpc = Rpc.make(WS_METHODS.sourceControlCloneRepository, {
  payload: SourceControlCloneRepositoryInput,
  success: SourceControlCloneRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

// Clone-backed project creation. `start` returns once the project exists and
// the clone is running; progress arrives on the subscription.
const WsProjectCloneStartRpc = Rpc.make(WS_METHODS.projectCloneStart, {
  payload: ProjectCloneStartInput,
  success: ProjectCloneStartResult,
  error: Schema.Union([
    SourceControlRepositoryError,
    OrchestrationDispatchCommandError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectCloneCancelRpc = Rpc.make(WS_METHODS.projectCloneCancel, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: EnvironmentAuthorizationError,
});

const WsProjectCloneRetryRpc = Rpc.make(WS_METHODS.projectCloneRetry, {
  payload: ProjectCloneActionInput,
  success: ProjectCloneActionResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsSubscribeProjectClonesRpc = Rpc.make(WS_METHODS.subscribeProjectClones, {
  payload: ProjectCloneSubscribeInput,
  success: ProjectCloneListEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSourceControlPublishRepositoryRpc = Rpc.make(WS_METHODS.sourceControlPublishRepository, {
  payload: SourceControlPublishRepositoryInput,
  success: SourceControlPublishRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: Schema.Union([ProjectSearchEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsSearchContentsRpc = Rpc.make(WS_METHODS.projectsSearchContents, {
  payload: ProjectSearchContentsInput,
  success: ProjectSearchContentsResult,
  error: Schema.Union([ProjectSearchContentsError, EnvironmentAuthorizationError]),
});

const WsProjectsListEntriesRpc = Rpc.make(WS_METHODS.projectsListEntries, {
  payload: ProjectListEntriesInput,
  success: ProjectListEntriesResult,
  error: Schema.Union([ProjectListEntriesError, EnvironmentAuthorizationError]),
});

const WsProjectsReadFileRpc = Rpc.make(WS_METHODS.projectsReadFile, {
  payload: ProjectReadFileInput,
  success: ProjectReadFileResult,
  error: Schema.Union([ProjectReadFileError, EnvironmentAuthorizationError]),
});

const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: Schema.Union([ProjectWriteFileError, EnvironmentAuthorizationError]),
});

const WsProjectMemoryListRpc = Rpc.make(WS_METHODS.projectMemoryList, {
  payload: ProjectMemoryListInput,
  success: ProjectMemoryListResult,
  error: Schema.Union([ProjectMemoryStoreError, EnvironmentAuthorizationError]),
});

const WsProjectMemorySearchRpc = Rpc.make(WS_METHODS.projectMemorySearch, {
  payload: ProjectMemorySearchInput,
  success: ProjectMemorySearchResult,
  error: Schema.Union([ProjectMemoryStoreError, EnvironmentAuthorizationError]),
});

const WsProjectMemoryGetRpc = Rpc.make(WS_METHODS.projectMemoryGet, {
  payload: ProjectMemoryGetInput,
  success: ProjectMemoryGetResult,
  error: Schema.Union([
    ProjectMemoryNotFoundError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectMemoryCreateRpc = Rpc.make(WS_METHODS.projectMemoryCreate, {
  payload: ProjectMemoryCreateInput,
  success: ProjectMemoryWriteResult,
  error: Schema.Union([
    ProjectMemoryRejectedError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectMemoryUpdateRpc = Rpc.make(WS_METHODS.projectMemoryUpdate, {
  payload: ProjectMemoryUpdateInput,
  success: ProjectMemoryWriteResult,
  error: Schema.Union([
    ProjectMemoryNotFoundError,
    ProjectMemoryConflictError,
    ProjectMemoryRejectedError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectMemoryDeleteRpc = Rpc.make(WS_METHODS.projectMemoryDelete, {
  payload: ProjectMemoryDeleteInput,
  success: Schema.Void,
  error: Schema.Union([
    ProjectMemoryNotFoundError,
    ProjectMemoryConflictError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectMemoryListProposalsRpc = Rpc.make(WS_METHODS.projectMemoryListProposals, {
  payload: ProjectMemoryProposalListInput,
  success: ProjectMemoryProposalListResult,
  error: Schema.Union([ProjectMemoryStoreError, EnvironmentAuthorizationError]),
});

const WsProjectMemoryApproveProposalRpc = Rpc.make(WS_METHODS.projectMemoryApproveProposal, {
  payload: ProjectMemoryProposalDecisionInput,
  success: ProjectMemoryWriteResult,
  error: Schema.Union([
    ProjectMemoryRejectedError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectMemoryRejectProposalRpc = Rpc.make(WS_METHODS.projectMemoryRejectProposal, {
  payload: ProjectMemoryProposalDecisionInput,
  success: Schema.Void,
  error: Schema.Union([
    ProjectMemoryRejectedError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectMemoryAnalyseRpc = Rpc.make(WS_METHODS.projectMemoryAnalyse, {
  payload: ProjectMemoryAnalyseInput,
  success: ProjectMemoryAnalyseResult,
  error: Schema.Union([
    ProjectMemoryRejectedError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectMemoryListTidyRpc = Rpc.make(WS_METHODS.projectMemoryListTidy, {
  payload: ProjectMemoryTidyListInput,
  success: ProjectMemoryTidyListResult,
  error: Schema.Union([
    ProjectMemoryRejectedError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

/** Applies a tidy suggestion to the memories it names, all or nothing. */
const WsProjectMemoryApplyTidyRpc = Rpc.make(WS_METHODS.projectMemoryApplyTidy, {
  payload: ProjectMemoryTidyDecisionInput,
  success: Schema.Void,
  error: Schema.Union([
    ProjectMemoryRejectedError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectMemoryDismissTidyRpc = Rpc.make(WS_METHODS.projectMemoryDismissTidy, {
  payload: ProjectMemoryTidyDecisionInput,
  success: Schema.Void,
  error: Schema.Union([
    ProjectMemoryRejectedError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectMemoryThreadStateRpc = Rpc.make(WS_METHODS.projectMemoryThreadState, {
  payload: ProjectMemoryThreadStateInput,
  success: ProjectMemoryThreadState,
  error: Schema.Union([
    ProjectMemoryRejectedError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectMemorySentToThreadRpc = Rpc.make(WS_METHODS.projectMemorySentToThread, {
  payload: ProjectMemorySentToThreadInput,
  success: ProjectMemorySentToThread,
  error: Schema.Union([
    ProjectMemoryRejectedError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectMemoryAcknowledgeThreadRpc = Rpc.make(WS_METHODS.projectMemoryAcknowledgeThread, {
  payload: ProjectMemoryAcknowledgeThreadInput,
  success: ProjectMemoryAcknowledgeThreadResult,
  error: Schema.Union([
    ProjectMemoryRejectedError,
    ProjectMemoryStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectSkillListRpc = Rpc.make(WS_METHODS.projectSkillList, {
  payload: ListProjectSkillsInput,
  success: ProjectSkillListResult,
  error: Schema.Union([ProjectSkillStoreError, EnvironmentAuthorizationError]),
});

const WsProjectSkillGetRpc = Rpc.make(WS_METHODS.projectSkillGet, {
  payload: GetProjectSkillInput,
  success: ProjectSkillDetail,
  error: Schema.Union([
    ProjectSkillStoreNotFoundError,
    ProjectSkillStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectSkillCreateCandidateRpc = Rpc.make(WS_METHODS.projectSkillCreateCandidate, {
  payload: CreateProjectSkillCandidateInput,
  success: ProjectSkillVersionView,
  error: Schema.Union([
    ProjectSkillStoreRejectedError,
    ProjectSkillStoreError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsProjectSkillDeriveDraftRpc = Rpc.make(WS_METHODS.projectSkillDeriveDraft, {
  payload: DeriveProjectSkillReviewDraftInput,
  success: DeriveProjectSkillReviewDraftResult,
  error: Schema.Union([
    ProjectSkillStoreRejectedError,
    ProjectSkillStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectSkillReviseRpc = Rpc.make(WS_METHODS.projectSkillRevise, {
  payload: ReviseProjectSkillInput,
  success: ProjectSkillVersionView,
  error: Schema.Union([
    ProjectSkillStoreRejectedError,
    ProjectSkillStoreConflictError,
    ProjectSkillStoreNotFoundError,
    ProjectSkillStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectSkillRecordJudgmentRpc = Rpc.make(WS_METHODS.projectSkillRecordJudgment, {
  payload: RecordProjectSkillJudgmentInput,
  success: ProjectSkillJudgmentRecord,
  error: Schema.Union([
    ProjectSkillStoreRejectedError,
    ProjectSkillStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsProjectSkillWithdrawJudgmentRpc = Rpc.make(WS_METHODS.projectSkillWithdrawJudgment, {
  payload: WithdrawProjectSkillJudgmentInput,
  success: ProjectSkillWithdrawResult,
  error: Schema.Union([ProjectSkillStoreError, EnvironmentAuthorizationError]),
});

const WsProjectSkillDeleteRpc = Rpc.make(WS_METHODS.projectSkillDelete, {
  payload: DeleteProjectSkillInput,
  success: ProjectSkillDeleteResult,
  error: Schema.Union([ProjectSkillStoreError, EnvironmentAuthorizationError]),
});

// Lifecycle transitions: restore sends the activate request, so both methods
// share one payload-per-shape and one transition result. Exported for the
// wire-contract tests, like WsUsageGetThreadResultsRpc.
export const WsProjectSkillActivateRpc = Rpc.make(WS_METHODS.projectSkillActivate, {
  payload: ActivateProjectSkillInput,
  success: ProjectSkillTransitionResult,
  error: Schema.Union([
    ProjectSkillStoreRejectedError,
    ProjectSkillStoreNotFoundError,
    ProjectSkillStoreError,
    EnvironmentAuthorizationError,
  ]),
});

export const WsProjectSkillRetireRpc = Rpc.make(WS_METHODS.projectSkillRetire, {
  payload: RetireProjectSkillInput,
  success: ProjectSkillTransitionResult,
  error: Schema.Union([
    ProjectSkillStoreRejectedError,
    ProjectSkillStoreNotFoundError,
    ProjectSkillStoreError,
    EnvironmentAuthorizationError,
  ]),
});

const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: LaunchEditorInput,
  error: Schema.Union([ExternalLauncherError, EnvironmentAuthorizationError]),
});

const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: Schema.Union([FilesystemBrowseError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsScanRpc = Rpc.make(WS_METHODS.agentSessionsScan, {
  payload: AgentSessionScanInput,
  success: AgentSessionScanResult,
  error: Schema.Union([AgentSessionScanError, EnvironmentAuthorizationError]),
});

const WsAgentSessionsImportRpc = Rpc.make(WS_METHODS.agentSessionsImport, {
  payload: AgentSessionImportInput,
  success: AgentSessionImportResult,
  error: Schema.Union([
    AgentSessionImportProjectChangedError,
    AgentSessionImportProjectNotFoundError,
    AgentSessionScanError,
    EnvironmentAuthorizationError,
  ]),
});

const WsAssetsCreateUrlRpc = Rpc.make(WS_METHODS.assetsCreateUrl, {
  payload: AssetCreateUrlInput,
  success: AssetCreateUrlResult,
  error: Schema.Union([AssetAccessError, EnvironmentAuthorizationError]),
});

const WsAttachmentsCreateUploadUrlRpc = Rpc.make(WS_METHODS.attachmentsCreateUploadUrl, {
  payload: AttachmentCreateUploadUrlInput,
  success: AttachmentCreateUploadUrlResult,
  error: Schema.Union([AttachmentUploadSigningKeyError, EnvironmentAuthorizationError]),
});

const WsAttachmentsDeleteRpc = Rpc.make(WS_METHODS.attachmentsDelete, {
  payload: AttachmentDeleteInput,
  error: EnvironmentAuthorizationError,
});

const WsThreadSideQuestionRpc = Rpc.make(WS_METHODS.threadSideQuestion, {
  payload: SideQuestionInput,
  success: SideQuestionResult,
  error: EnvironmentAuthorizationError,
});

const WsProviderContextBreakdownRpc = Rpc.make(WS_METHODS.providerContextBreakdown, {
  payload: ProviderContextBreakdownInput,
  success: ProviderContextBreakdownResult,
  error: EnvironmentAuthorizationError,
});

const WsProviderUploadFeedbackRpc = Rpc.make(WS_METHODS.providerUploadFeedback, {
  payload: ProviderUploadFeedbackInput,
  success: ProviderUploadFeedbackResult,
  error: Schema.Union([ProviderUploadFeedbackError, EnvironmentAuthorizationError]),
});

const WsSubscribeVcsStatusRpc = Rpc.make(WS_METHODS.subscribeVcsStatus, {
  payload: VcsStatusInput,
  success: VcsStatusStreamEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsVcsPullRpc = Rpc.make(WS_METHODS.vcsPull, {
  payload: VcsPullInput,
  success: VcsPullResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRefreshStatusRpc = Rpc.make(WS_METHODS.vcsRefreshStatus, {
  payload: VcsStatusInput,
  success: VcsStatusResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsSubscribeWorktreeSetupRpc = Rpc.make(WS_METHODS.subscribeWorktreeSetup, {
  payload: WorktreeSetupSubscribeInput,
  success: WorktreeSetupStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsWorktreeSetupCancelRpc = Rpc.make(WS_METHODS.worktreeSetupCancel, {
  payload: WorktreeSetupCancelInput,
  success: WorktreeSetupCancelResult,
  error: EnvironmentAuthorizationError,
});

const WsReleaseVerificationGetRpc = Rpc.make(WS_METHODS.releaseVerificationGet, {
  payload: ReleaseVerificationGetInput,
  success: ReleaseVerificationGetResult,
  error: Schema.Union([ReleaseVerificationThreadNotFoundError, EnvironmentAuthorizationError]),
});

const WsReleaseVerificationRunRpc = Rpc.make(WS_METHODS.releaseVerificationRun, {
  payload: ReleaseVerificationRunInput,
  success: ReleaseVerificationRunResult,
  error: Schema.Union([
    ReleaseVerificationUnavailableError,
    ReleaseVerificationBusyError,
    ReleaseVerificationArtifactNotFoundError,
    ReleaseVerificationThreadNotFoundError,
    EnvironmentAuthorizationError,
  ]),
});

const WsReleaseVerificationCancelRpc = Rpc.make(WS_METHODS.releaseVerificationCancel, {
  payload: ReleaseVerificationCancelInput,
  success: ReleaseVerificationCancelResult,
  error: EnvironmentAuthorizationError,
});

const WsSelectedChecksGetRpc = Rpc.make(WS_METHODS.selectedChecksGet, {
  payload: Schema.Struct({ threadId: ThreadId }),
  success: SelectedChecksGetResult,
  error: Schema.Union([SelectedChecksThreadNotFoundError, EnvironmentAuthorizationError]),
});

const WsSelectedChecksRunRpc = Rpc.make(WS_METHODS.selectedChecksRun, {
  payload: SelectedChecksRunInput,
  success: SelectedChecksRunResult,
  error: Schema.Union([
    SelectedChecksRejectedError,
    SelectedChecksThreadNotFoundError,
    EnvironmentAuthorizationError,
  ]),
});

const WsSelectedChecksCancelRpc = Rpc.make(WS_METHODS.selectedChecksCancel, {
  payload: SelectedChecksCancelInput,
  success: SelectedChecksCancelResult,
  error: EnvironmentAuthorizationError,
});

const WsSelectedChecksResolveOwnershipRpc = Rpc.make(WS_METHODS.selectedChecksResolveOwnership, {
  payload: SelectedChecksResolveOwnershipInput,
  success: SelectedChecksResolveOwnershipResult,
  error: EnvironmentAuthorizationError,
});

const WsTaskResultGetRpc = Rpc.make(WS_METHODS.taskResultGet, {
  payload: TaskResultGetInput,
  success: TaskResultGetResult,
  error: Schema.Union([TaskResultThreadNotFoundError, EnvironmentAuthorizationError]),
});

const WsTaskResultSetRequirementsRpc = Rpc.make(WS_METHODS.taskResultSetRequirements, {
  payload: TaskResultSetRequirementsInput,
  success: TaskResultMutationResult,
  error: Schema.Union([
    TaskResultRejectedError,
    TaskResultThreadNotFoundError,
    EnvironmentAuthorizationError,
  ]),
});

const WsTaskResultAcceptRpc = Rpc.make(WS_METHODS.taskResultAccept, {
  payload: TaskResultAcceptInput,
  success: TaskResultMutationResult,
  error: Schema.Union([
    TaskResultRejectedError,
    TaskResultThreadNotFoundError,
    EnvironmentAuthorizationError,
  ]),
});

const WsTaskResultWithdrawRpc = Rpc.make(WS_METHODS.taskResultWithdraw, {
  payload: TaskResultWithdrawInput,
  success: TaskResultMutationResult,
  error: Schema.Union([
    TaskResultRejectedError,
    TaskResultThreadNotFoundError,
    EnvironmentAuthorizationError,
  ]),
});

const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: Schema.Union([GitManagerServiceError, EnvironmentAuthorizationError]),
});

const WsVcsListRefsRpc = Rpc.make(WS_METHODS.vcsListRefs, {
  payload: VcsListRefsInput,
  success: VcsListRefsResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateWorktreeRpc = Rpc.make(WS_METHODS.vcsCreateWorktree, {
  payload: VcsCreateWorktreeInput,
  success: VcsCreateWorktreeResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsRemoveWorktreeRpc = Rpc.make(WS_METHODS.vcsRemoveWorktree, {
  payload: VcsRemoveWorktreeInput,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsCreateRefRpc = Rpc.make(WS_METHODS.vcsCreateRef, {
  payload: VcsCreateRefInput,
  success: VcsCreateRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsSwitchRefRpc = Rpc.make(WS_METHODS.vcsSwitchRef, {
  payload: VcsSwitchRefInput,
  success: VcsSwitchRefResult,
  error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
});

const WsVcsInitRpc = Rpc.make(WS_METHODS.vcsInit, {
  payload: VcsInitInput,
  error: Schema.Union([VcsError, EnvironmentAuthorizationError]),
});

/**
 * Ephemeral live diff preview for compact/mobile surfaces.
 * Not the persisted T3 Review model. Future review sessions should use
 * review.open* + review.getSnapshot.
 */
const WsReviewGetDiffPreviewRpc = Rpc.make(WS_METHODS.reviewGetDiffPreview, {
  payload: ReviewDiffPreviewInput,
  success: ReviewDiffPreviewResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsReviewGetDiffFileContentsRpc = Rpc.make(WS_METHODS.reviewGetDiffFileContents, {
  payload: ReviewDiffFileContentsInput,
  success: ReviewDiffFileContentsResult,
  error: Schema.Union([ReviewDiffPreviewError, EnvironmentAuthorizationError]),
});

const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalAttachRpc = Rpc.make(WS_METHODS.terminalAttach, {
  payload: TerminalAttachInput,
  success: TerminalAttachStreamEvent,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalRestartRpc = Rpc.make(WS_METHODS.terminalRestart, {
  payload: TerminalRestartInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  error: Schema.Union([TerminalError, EnvironmentAuthorizationError]),
});

const WsPreviewOpenRpc = Rpc.make(WS_METHODS.previewOpen, {
  payload: PreviewOpenInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewNavigateRpc = Rpc.make(WS_METHODS.previewNavigate, {
  payload: PreviewNavigateInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewResizeRpc = Rpc.make(WS_METHODS.previewResize, {
  payload: PreviewResizeInput,
  success: PreviewSessionSnapshot,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewRefreshRpc = Rpc.make(WS_METHODS.previewRefresh, {
  payload: PreviewRefreshInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewCloseRpc = Rpc.make(WS_METHODS.previewClose, {
  payload: PreviewCloseInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewListRpc = Rpc.make(WS_METHODS.previewList, {
  payload: PreviewListInput,
  success: PreviewListResult,
  error: EnvironmentAuthorizationError,
});

const WsPreviewReportStatusRpc = Rpc.make(WS_METHODS.previewReportStatus, {
  payload: PreviewReportStatusInput,
  error: Schema.Union([PreviewError, EnvironmentAuthorizationError]),
});

const WsPreviewAutomationConnectRpc = Rpc.make(WS_METHODS.previewAutomationConnect, {
  payload: PreviewAutomationHost,
  success: PreviewAutomationStreamEvent,
  error: Schema.Union([PreviewAutomationError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsPreviewAutomationRespondRpc = Rpc.make(WS_METHODS.previewAutomationRespond, {
  payload: PreviewAutomationResponse,
  error: Schema.Union([PreviewAutomationError, EnvironmentAuthorizationError]),
});

const WsPreviewAutomationFocusHostRpc = Rpc.make(WS_METHODS.previewAutomationFocusHost, {
  payload: PreviewAutomationHostFocus,
  error: EnvironmentAuthorizationError,
});

const WsSubscribePreviewEventsRpc = Rpc.make(WS_METHODS.subscribePreviewEvents, {
  payload: Schema.Struct({}),
  success: PreviewEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSubscribeDiscoveredLocalServersRpc = Rpc.make(WS_METHODS.subscribeDiscoveredLocalServers, {
  payload: Schema.Struct({
    configuredUrls: Schema.optional(ConfiguredLocalServerUrls),
  }),
  success: DiscoveredLocalServerList,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const AssistantInboxError = Schema.Union([
  AssistantInbox.AssistantInboxRpcError,
  EnvironmentAuthorizationError,
]);

// The RPC decoder may include malformed input in its defect. Strip it at the wire boundary.
const AssistantInboxDefect = Schema.Unknown.pipe(
  Schema.decodeTo(Schema.Unknown, {
    decode: SchemaGetter.transform(() => "Invalid assistant inbox request."),
    encode: SchemaGetter.transform(() => "Invalid assistant inbox request."),
  }),
);

const WsThreadProposalSubmitRpc = Rpc.make(WS_METHODS.threadProposalSubmit, {
  payload: ThreadProposalSubmitInput,
  success: ThreadProposal,
  error: Schema.Union([ThreadProposalError, EnvironmentAuthorizationError]),
});

const WsThreadProposalWithdrawRpc = Rpc.make(WS_METHODS.threadProposalWithdraw, {
  payload: ThreadProposalWithdrawInput,
  success: Schema.Void,
  error: Schema.Union([ThreadProposalError, EnvironmentAuthorizationError]),
});

const WsThreadProposalResolveRpc = Rpc.make(WS_METHODS.threadProposalResolve, {
  payload: ThreadProposalResolveInput,
  success: ThreadProposal,
  error: Schema.Union([ThreadProposalError, EnvironmentAuthorizationError]),
});

const WsSubscribeThreadProposalsRpc = Rpc.make(WS_METHODS.subscribeThreadProposals, {
  payload: ThreadProposalSubscribeInput,
  success: ThreadProposalEvent,
  error: Schema.Union([ThreadProposalError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsAssistantInboxStatusRpc = Rpc.make(WS_METHODS.assistantInboxStatus, {
  payload: Schema.Struct({}),
  success: Schema.Struct({ enabled: Schema.Boolean }),
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});

const WsAssistantInboxSubscribeRpc = Rpc.make(WS_METHODS.assistantInboxSubscribe, {
  payload: AssistantInbox.AssistantInboxSubscribeInput,
  success: AssistantInbox.AssistantInboxUpdate,
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
  stream: true,
});

const WsAssistantInboxSendRpc = Rpc.make(WS_METHODS.assistantInboxSend, {
  payload: AssistantInbox.AssistantInboxSendInput,
  success: AssistantInbox.AssistantInboxSendResult,
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});

const WsAssistantRoomStartRpc = Rpc.make(WS_METHODS.assistantRoomStart, {
  payload: AssistantRoom.AssistantRoomStartInput,
  success: AssistantRoom.AssistantRoomStartResult,
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});
const WsAssistantRoomStopRpc = Rpc.make(WS_METHODS.assistantRoomStop, {
  payload: AssistantRoom.AssistantRoomStopInput,
  success: Schema.Void,
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});

const WsAssistantRoomForwardRpc = Rpc.make(WS_METHODS.assistantRoomForward, {
  payload: AssistantRoom.AssistantRoomForwardInput,
  success: AssistantRoom.AssistantRoomForwardResult,
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});

const WsAssistantRoomTimelineRpc = Rpc.make(WS_METHODS.assistantRoomTimeline, {
  payload: AssistantRoom.AssistantRoomTimelineInput,
  success: AssistantRoom.AssistantRoomTimelineResult,
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});

const WsAssistantInboxAnswerRpc = Rpc.make(WS_METHODS.assistantInboxAnswer, {
  payload: AssistantInbox.AssistantInboxAnswerInput,
  success: AssistantInbox.AssistantInboxSendResult,
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});

const WsAssistantInboxCancelRpc = Rpc.make(WS_METHODS.assistantInboxCancel, {
  payload: AssistantInbox.AssistantInboxCancelInput,
  success: AssistantInbox.AssistantInboxExchange,
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});

const WsAssistantInboxAccountsListRpc = Rpc.make(WS_METHODS.assistantInboxAccountsList, {
  payload: Schema.Struct({}),
  success: Schema.Array(AssistantInbox.AssistantInboxAccount),
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});

const WsAssistantInboxAccountsAddRpc = Rpc.make(WS_METHODS.assistantInboxAccountsAdd, {
  payload: AssistantInbox.AssistantInboxAddInput,
  success: Schema.Struct({ accountKey: Schema.String }),
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});

const WsAssistantInboxAccountsRemoveRpc = Rpc.make(WS_METHODS.assistantInboxAccountsRemove, {
  payload: AssistantInbox.AssistantInboxRemoveInput,
  success: Schema.Void,
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});

const WsAssistantInboxAccountsSetDefaultRpc = Rpc.make(
  WS_METHODS.assistantInboxAccountsSetDefault,
  {
    payload: AssistantInbox.AssistantInboxAccountInput,
    success: Schema.Void,
    error: AssistantInboxError,
    defect: AssistantInboxDefect,
  },
);

const WsAssistantInboxAccountsLoginStartRpc = Rpc.make(
  WS_METHODS.assistantInboxAccountsLoginStart,
  {
    payload: AssistantInbox.AssistantInboxLoginStartInput,
    success: AssistantInbox.AssistantInboxLoginStartResult,
    error: AssistantInboxError,
    defect: AssistantInboxDefect,
  },
);

const WsAssistantInboxAccountsLoginFinishRpc = Rpc.make(
  WS_METHODS.assistantInboxAccountsLoginFinish,
  {
    payload: AssistantInbox.AssistantInboxLoginFinishInput,
    success: Schema.Void,
    error: AssistantInboxError,
    defect: AssistantInboxDefect,
  },
);

const WsAssistantInboxAccountsLogoutRpc = Rpc.make(WS_METHODS.assistantInboxAccountsLogout, {
  payload: AssistantInbox.AssistantInboxAccountInput,
  success: Schema.Void,
  error: AssistantInboxError,
  defect: AssistantInboxDefect,
});

const WsDeviceTestHostRpc = Rpc.make(WS_METHODS.deviceTestHost, {
  payload: SshDeviceHostConfig,
  success: DeviceHostSummary,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceListRpc = Rpc.make(WS_METHODS.deviceList, {
  payload: DeviceListInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceConfigureRpc = Rpc.make(WS_METHODS.deviceConfigure, {
  payload: DeviceConfigureInput,
  success: DeviceServiceState,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceOpenRpc = Rpc.make(WS_METHODS.deviceOpen, {
  payload: DeviceOpenInput,
  success: DeviceSession,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceCloseRpc = Rpc.make(WS_METHODS.deviceClose, {
  payload: DeviceCloseInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceShutdownRpc = Rpc.make(WS_METHODS.deviceShutdown, {
  payload: DeviceShutdownInput,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceDetailRpc = Rpc.make(WS_METHODS.deviceDetail, {
  payload: DeviceDetailInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsDeviceActionRpc = Rpc.make(WS_METHODS.deviceAction, {
  payload: DeviceActionInput,
  success: DeviceDetail,
  error: Schema.Union([DeviceError, EnvironmentAuthorizationError]),
});

const WsSubscribeDeviceStateRpc = Rpc.make(WS_METHODS.subscribeDeviceState, {
  payload: Schema.Struct({}),
  success: DeviceServiceState,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsOrchestrationDispatchCommandRpc = Rpc.make(ORCHESTRATION_WS_METHODS.dispatchCommand, {
  payload: ClientOrchestrationCommand,
  success: OrchestrationRpcSchemas.dispatchCommand.output,
  error: Schema.Union([
    OrchestrationDispatchCommandError,
    RuntimeModeCeilingError,
    EnvironmentAuthorizationError,
  ]),
});

const WsOrchestrationGetWorkflowScriptRpc = Rpc.make(ORCHESTRATION_WS_METHODS.getWorkflowScript, {
  payload: OrchestrationRpcSchemas.getWorkflowScript.input,
  success: OrchestrationRpcSchemas.getWorkflowScript.output,
  error: Schema.Union([OrchestrationGetWorkflowScriptError, EnvironmentAuthorizationError]),
});

const WsOrchestrationGetTurnDiffRpc = Rpc.make(ORCHESTRATION_WS_METHODS.getTurnDiff, {
  payload: OrchestrationGetTurnDiffInput,
  success: OrchestrationRpcSchemas.getTurnDiff.output,
  error: Schema.Union([OrchestrationGetTurnDiffError, EnvironmentAuthorizationError]),
});

const WsOrchestrationGetFullThreadDiffRpc = Rpc.make(ORCHESTRATION_WS_METHODS.getFullThreadDiff, {
  payload: OrchestrationGetFullThreadDiffInput,
  success: OrchestrationRpcSchemas.getFullThreadDiff.output,
  error: Schema.Union([OrchestrationGetFullThreadDiffError, EnvironmentAuthorizationError]),
});

const WsOrchestrationSearchThreadsRpc = Rpc.make(ORCHESTRATION_WS_METHODS.searchThreads, {
  payload: OrchestrationSearchThreadsInput,
  success: OrchestrationRpcSchemas.searchThreads.output,
  error: Schema.Union([OrchestrationSearchThreadsError, EnvironmentAuthorizationError]),
});

const WsOrchestrationGetThreadHandoffSeedRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getThreadHandoffSeed,
  {
    payload: OrchestrationGetThreadHandoffSeedInput,
    success: OrchestrationRpcSchemas.getThreadHandoffSeed.output,
    error: Schema.Union([OrchestrationGetThreadHandoffSeedError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationGetArchivedShellSnapshotRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getArchivedShellSnapshot,
  {
    payload: OrchestrationRpcSchemas.getArchivedShellSnapshot.input,
    success: OrchestrationRpcSchemas.getArchivedShellSnapshot.output,
    error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsOrchestrationSubscribeShellRpc = Rpc.make(ORCHESTRATION_WS_METHODS.subscribeShell, {
  payload: OrchestrationRpcSchemas.subscribeShell.input,
  success: OrchestrationRpcSchemas.subscribeShell.output,
  error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsOrchestrationSubscribeThreadRpc = Rpc.make(ORCHESTRATION_WS_METHODS.subscribeThread, {
  payload: OrchestrationRpcSchemas.subscribeThread.input,
  success: OrchestrationRpcSchemas.subscribeThread.output,
  error: Schema.Union([OrchestrationGetSnapshotError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeTerminalEventsRpc = Rpc.make(WS_METHODS.subscribeTerminalEvents, {
  payload: Schema.Struct({}),
  success: TerminalEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSubscribeTerminalMetadataRpc = Rpc.make(WS_METHODS.subscribeTerminalMetadata, {
  payload: Schema.Struct({}),
  success: TerminalMetadataStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: Schema.Struct({
    /**
     * Whether this client understands `environmentThemesUpdated` events.
     * Already-shipped clients decode the stream against the old event union
     * and would die on an unknown member, so the server emits the theme
     * stream only to subscribers that ask for it. Absent on old clients;
     * dropped by old servers.
     */
    environmentThemes: Schema.optional(Schema.Boolean),
    /** Whether this client understands `usageLimitSourcesUpdated` events. */
    usageLimitSources: Schema.optional(Schema.Boolean),
    /**
     * Whether this client answers `/usage-limits` itself. The server injects
     * that command into provider catalogs only for such clients; an older
     * client would send it to the provider as an ordinary prompt.
     */
    usageLimitsCommand: Schema.optional(Schema.Boolean),
    /**
     * Whether this client understands providerStatusesPatched events. Older clients
     * cannot decode unknown stream events, so only subscribers that opt in receive
     * patches. Older servers drop the flag and continue sending full lists.
     */
    providerStatusPatches: Schema.optional(Schema.Boolean),
  }),
  success: ServerConfigStreamEvent,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSubscribeAuthAccessRpc = Rpc.make(WS_METHODS.subscribeAuthAccess, {
  payload: Schema.Struct({}),
  success: AuthAccessStreamEvent,
  error: Schema.Union([AuthAccessStreamError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsSubscribeBackgroundPolicyRpc = Rpc.make(WS_METHODS.subscribeBackgroundPolicy, {
  payload: Schema.Struct({}),
  success: BackgroundPolicySnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

const WsSubscribeResourceTelemetryRpc = Rpc.make(WS_METHODS.subscribeResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetrySnapshot,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const WsRpcGroup = RpcGroup.make(
  WsServerProbeRpc,
  WsServerGetConfigRpc,
  WsServerRefreshProvidersRpc,
  WsServerUpdateProviderRpc,
  WsProviderConsumeResetCreditRpc,
  WsProviderAuthStartRpc,
  WsProviderAuthCompleteRpc,
  WsChatGptReconnectProfileRpc,
  WsChatGptImportProfileRpc,
  WsChatGptHandoffSubscribeRpc,
  WsCodexAuthCallbackSubscribeRpc,
  WsProviderAuthRespondRpc,
  WsProviderAuthCancelRpc,
  WsProviderAuthLogoutRpc,
  WsProviderAuthSubscribeRpc,
  WsProviderInstallStartRpc,
  WsProviderInstallCancelRpc,
  WsProviderInstallSubscribeRpc,
  WsProviderInstallRemoveRpc,
  WsServerListBundledSkillsRpc,
  WsServerInstallBundledSkillRpc,
  WsServerUpdateServerRpc,
  WsServerUpdateServerWithProgressRpc,
  WsServerCommitDesktopUpdateRpc,
  WsServerUpsertKeybindingRpc,
  WsServerRemoveKeybindingRpc,
  WsServerGetSettingsRpc,
  WsServerUpdateSettingsRpc,
  WsServerDiscoverSourceControlRpc,
  WsServerGetTraceDiagnosticsRpc,
  WsServerGetProcessDiagnosticsRpc,
  WsServerGetHostResourcesRpc,
  WsServerGetProcessResourceHistoryRpc,
  WsServerGetResourceTelemetryHistoryRpc,
  WsServerRetryResourceTelemetryRpc,
  WsServerGetUsageSummaryRpc,
  WsUsageGetThreadResultsRpc,
  WsThreadUsageSummaryRpc,
  WsCrewRetryTaskRpc,
  WsCrewScorecardRpc,
  WsCrewStopTasksRpc,
  WsServerRefreshUsageRatesRpc,
  WsServerSignalProcessRpc,
  WsServerReportClientActivityRpc,
  WsServerReportHostPowerStateRpc,
  WsServerGetBackgroundPolicyRpc,
  WsCloudGetRelayClientStatusRpc,
  WsCloudInstallRelayClientRpc,
  WsPullRequestsListRpc,
  WsPullRequestsListStatsRpc,
  WsPullRequestsSummaryRpc,
  WsPullRequestsRoutingRpc,
  WsPullRequestsRoutingIdentityRpc,
  WsPullRequestsStackRpc,
  WsPullRequestsLinkedThreadsRpc,
  WsPullRequestsDetailRpc,
  WsPullRequestsPreviewRpc,
  WsPullRequestsActivityRpc,
  WsPullRequestsThreadCommentsRpc,
  WsPullRequestsDiffFileContentsRpc,
  WsPullRequestsFilesViewedRpc,
  WsPullRequestsSetFilesViewedRpc,
  WsPullRequestsRunActionRpc,
  WsPullRequestsUpdateRpc,
  WsPullRequestsCommentRpc,
  WsPullRequestsUpdateCommentRpc,
  WsPullRequestsSubmitReviewRpc,
  WsPullRequestsReplyToThreadRpc,
  WsPullRequestsSetThreadResolutionRpc,
  WsPullRequestsSetReactionRpc,
  WsPullRequestsInvalidateRpc,
  WsPullRequestsSubscribeRefreshesRpc,
  WsPullRequestsReviewerCandidatesRpc,
  WsPullRequestsRequestReviewersRpc,
  WsPullRequestsLabelCandidatesRpc,
  WsPullRequestsSetLabelsRpc,
  WsSourceControlLookupRepositoryRpc,
  WsSourceControlCloneRepositoryRpc,
  WsSourceControlPublishRepositoryRpc,
  WsProjectCloneStartRpc,
  WsProjectCloneCancelRpc,
  WsProjectCloneRetryRpc,
  WsSubscribeProjectClonesRpc,
  WsProjectsListEntriesRpc,
  WsProjectsReadFileRpc,
  WsProjectsSearchContentsRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsWriteFileRpc,
  WsProjectMemoryListRpc,
  WsProjectMemorySearchRpc,
  WsProjectMemoryGetRpc,
  WsProjectMemoryCreateRpc,
  WsProjectMemoryUpdateRpc,
  WsProjectMemoryDeleteRpc,
  WsProjectMemoryThreadStateRpc,
  WsProjectMemorySentToThreadRpc,
  WsProjectMemoryAcknowledgeThreadRpc,
  WsProjectMemoryListProposalsRpc,
  WsProjectMemoryApproveProposalRpc,
  WsProjectMemoryRejectProposalRpc,
  WsProjectMemoryAnalyseRpc,
  WsProjectMemoryListTidyRpc,
  WsProjectMemoryApplyTidyRpc,
  WsProjectMemoryDismissTidyRpc,
  WsProjectSkillListRpc,
  WsProjectSkillGetRpc,
  WsProjectSkillCreateCandidateRpc,
  WsProjectSkillDeriveDraftRpc,
  WsProjectSkillReviseRpc,
  WsProjectSkillRecordJudgmentRpc,
  WsProjectSkillWithdrawJudgmentRpc,
  WsProjectSkillDeleteRpc,
  WsProjectSkillActivateRpc,
  WsProjectSkillRetireRpc,
  WsShellOpenInEditorRpc,
  WsFilesystemBrowseRpc,
  WsAgentSessionsScanRpc,
  WsAgentSessionsImportRpc,
  WsAssetsCreateUrlRpc,
  WsAttachmentsCreateUploadUrlRpc,
  WsAttachmentsDeleteRpc,
  WsThreadSideQuestionRpc,
  WsProviderContextBreakdownRpc,
  WsProviderUploadFeedbackRpc,
  WsSubscribeVcsStatusRpc,
  WsSubscribeWorktreeSetupRpc,
  WsWorktreeSetupCancelRpc,
  WsReleaseVerificationGetRpc,
  WsReleaseVerificationRunRpc,
  WsReleaseVerificationCancelRpc,
  WsSelectedChecksGetRpc,
  WsSelectedChecksRunRpc,
  WsSelectedChecksCancelRpc,
  WsSelectedChecksResolveOwnershipRpc,
  WsTaskResultGetRpc,
  WsTaskResultSetRequirementsRpc,
  WsTaskResultAcceptRpc,
  WsTaskResultWithdrawRpc,
  WsVcsPullRpc,
  WsVcsRefreshStatusRpc,
  WsGitRunStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsVcsListRefsRpc,
  WsVcsCreateWorktreeRpc,
  WsVcsRemoveWorktreeRpc,
  WsVcsCreateRefRpc,
  WsVcsSwitchRefRpc,
  WsVcsInitRpc,
  WsReviewGetDiffPreviewRpc,
  WsReviewGetDiffFileContentsRpc,
  WsTerminalOpenRpc,
  WsTerminalAttachRpc,
  WsTerminalWriteRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalRestartRpc,
  WsTerminalCloseRpc,
  WsSubscribeTerminalEventsRpc,
  WsSubscribeTerminalMetadataRpc,
  WsPreviewOpenRpc,
  WsPreviewNavigateRpc,
  WsPreviewResizeRpc,
  WsPreviewRefreshRpc,
  WsPreviewCloseRpc,
  WsPreviewListRpc,
  WsPreviewReportStatusRpc,
  WsPreviewAutomationConnectRpc,
  WsPreviewAutomationRespondRpc,
  WsPreviewAutomationFocusHostRpc,
  WsSubscribePreviewEventsRpc,
  WsSubscribeDiscoveredLocalServersRpc,
  WsThreadProposalSubmitRpc,
  WsThreadProposalWithdrawRpc,
  WsThreadProposalResolveRpc,
  WsSubscribeThreadProposalsRpc,
  WsAssistantInboxStatusRpc,
  WsAssistantInboxSubscribeRpc,
  WsAssistantInboxSendRpc,
  WsAssistantRoomStartRpc,
  WsAssistantRoomStopRpc,
  WsAssistantRoomForwardRpc,
  WsAssistantRoomTimelineRpc,
  WsAssistantInboxAnswerRpc,
  WsAssistantInboxCancelRpc,
  WsAssistantInboxAccountsListRpc,
  WsAssistantInboxAccountsAddRpc,
  WsAssistantInboxAccountsRemoveRpc,
  WsAssistantInboxAccountsSetDefaultRpc,
  WsAssistantInboxAccountsLoginStartRpc,
  WsAssistantInboxAccountsLoginFinishRpc,
  WsAssistantInboxAccountsLogoutRpc,
  WsDeviceConfigureRpc,
  WsDeviceListRpc,
  WsDeviceTestHostRpc,
  WsDeviceOpenRpc,
  WsDeviceCloseRpc,
  WsDeviceShutdownRpc,
  WsDeviceDetailRpc,
  WsDeviceActionRpc,
  WsSubscribeDeviceStateRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeAuthAccessRpc,
  WsSubscribeBackgroundPolicyRpc,
  WsSubscribeResourceTelemetryRpc,
  WsOrchestrationDispatchCommandRpc,
  WsOrchestrationGetWorkflowScriptRpc,
  WsOrchestrationGetTurnDiffRpc,
  WsOrchestrationGetFullThreadDiffRpc,
  WsOrchestrationSearchThreadsRpc,
  WsOrchestrationGetThreadHandoffSeedRpc,
  WsOrchestrationGetArchivedShellSnapshotRpc,
  WsOrchestrationSubscribeShellRpc,
  WsOrchestrationSubscribeThreadRpc,
);
