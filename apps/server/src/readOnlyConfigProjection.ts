/**
 * What a session without `orchestration:operate` ("view only") is told about the server's
 * settings and configuration.
 *
 * Settings are projected through an allow list: a key reaches the client only when it is named
 * here, and every other key takes the schema default. A settings field added later is therefore
 * withheld until someone decides it is safe. Free text, paths, URLs, scripts, environment
 * variables and provider config blobs are never named, because they can hold credentials.
 *
 * @module readOnlyConfigProjection
 */
import {
  DEFAULT_SERVER_SETTINGS,
  type ModelSelection,
  type ProviderInstallState,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerLifecycleStreamEvent,
  type ServerObservability,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type PullRequestRoutingIdentityResult,
  type PullRequestRoutingResult,
  type ServerSettings,
  type SourceControlDiscoveryResult,
  type UsageBucket,
  type UsageLimitSourceSnapshot,
  type UsageSource,
  type UsageSummary,
} from "@t3tools/contracts";
import * as Option from "effect/Option";

/**
 * Settings whose values are plain switches, numbers, enums or short identifiers. Each is read by
 * a screen a view-only client shows (theme, sidebar, new-thread defaults, feature switches).
 */
export const READ_ONLY_SETTINGS_KEYS = [
  "serverTimeZone",
  "responseStreamingMode",
  "enableProviderUpdateChecks",
  "autoSelectProjectMemories",
  "projectMemoryAnalyser",
  "projectMemoryDreaming",
  "projectMemoryDreamingHour",
  "projectMemoryTidy",
  "continueThreadsAfterServerUpdate",
  "enableAgentBrowserAccess",
  "enableAgentDeviceAccess",
  "enableDeviceSupport",
  "deviceOnboardingCompleted",
  "defaultAutoPull",
  "defaultRuntimeMode",
  "defaultThreadEnvMode",
  "newWorktreesStartFromOrigin",
  "worktreeSubmodules",
  "pullRequestMergeMethod",
  "sidebarAutoSettleAfterDays",
  "sidebarAutoSettleOnMerge",
  "sidebarAutoArchiveAfterDays",
  "defaultTheme",
  "defaultThemeSetAt",
  "environmentIcon",
  "switchAccountOnLimit",
  "continueUnfinishedPlans",
  "claudePromptSuggestionsEnabled",
] as const satisfies ReadonlyArray<keyof ServerSettings>;

/** Settings that name a model: the provider instance and model id, never the option values. */
export const READ_ONLY_MODEL_SELECTION_KEYS = [
  "defaultModelSelection",
  "textGenerationModelSelection",
  "sourceControlWriterModelSelection",
] as const satisfies ReadonlyArray<keyof ServerSettings>;

const projectModelSelection = (selection: ModelSelection): ModelSelection => ({
  instanceId: selection.instanceId,
  model: selection.model,
});

/** A provider instance is shown by its driver, label, colour and on/off state; nothing else. */
const projectProviderInstance = (instance: ProviderInstanceConfig): ProviderInstanceConfig => ({
  driver: instance.driver,
  ...(instance.displayName === undefined ? {} : { displayName: instance.displayName }),
  ...(instance.accentColor === undefined ? {} : { accentColor: instance.accentColor }),
  ...(instance.enabled === undefined ? {} : { enabled: instance.enabled }),
});

export function projectServerSettingsForReadOnlyClient(settings: ServerSettings): ServerSettings {
  const projected: Record<string, unknown> = {};
  for (const key of READ_ONLY_SETTINGS_KEYS) {
    if (settings[key] !== undefined) projected[key] = settings[key];
  }
  for (const key of READ_ONLY_MODEL_SELECTION_KEYS) {
    const selection = settings[key];
    if (selection !== null && selection !== undefined) {
      projected[key] = projectModelSelection(selection);
    }
  }
  // The legacy per-driver blobs carry binary paths, home paths, launch arguments and keys;
  // only the on/off switch is kept, on top of each driver's defaults.
  const providers = Object.fromEntries(
    Object.entries(DEFAULT_SERVER_SETTINGS.providers).map(([driver, defaults]) => {
      const enabled = (settings.providers as Record<string, { readonly enabled?: unknown }>)[driver]
        ?.enabled;
      return [driver, typeof enabled === "boolean" ? { ...defaults, enabled } : defaults];
    }),
  );
  const providerInstances = Object.fromEntries(
    Object.entries(settings.providerInstances).map(([instanceId, instance]) => [
      instanceId as ProviderInstanceId,
      projectProviderInstance(instance),
    ]),
  );
  return {
    ...DEFAULT_SERVER_SETTINGS,
    ...projected,
    providers,
    providerInstances,
  } as ServerSettings;
}

/**
 * A provider's health and model list without host paths, account identity, skill locations or
 * the output of its update commands.
 */
export function projectServerProviderForReadOnlyClient(provider: ServerProvider): ServerProvider {
  return {
    instanceId: provider.instanceId,
    driver: provider.driver,
    ...(provider.displayName === undefined ? {} : { displayName: provider.displayName }),
    ...(provider.accentColor === undefined ? {} : { accentColor: provider.accentColor }),
    ...(provider.badgeLabel === undefined ? {} : { badgeLabel: provider.badgeLabel }),
    ...(provider.continuation === undefined ? {} : { continuation: provider.continuation }),
    ...(provider.showInteractionModeToggle === undefined
      ? {}
      : { showInteractionModeToggle: provider.showInteractionModeToggle }),
    ...(provider.canLeadCrew === undefined ? {} : { canLeadCrew: provider.canLeadCrew }),
    ...(provider.reportsContextWindow === undefined
      ? {}
      : { reportsContextWindow: provider.reportsContextWindow }),
    ...(provider.requiresNewThreadForModelChange === undefined
      ? {}
      : { requiresNewThreadForModelChange: provider.requiresNewThreadForModelChange }),
    ...(provider.supportsConversationRollback === undefined
      ? {}
      : { supportsConversationRollback: provider.supportsConversationRollback }),
    ...(provider.supportsTextGeneration === undefined
      ? {}
      : { supportsTextGeneration: provider.supportsTextGeneration }),
    ...(provider.setup === undefined ? {} : { setup: provider.setup }),
    enabled: provider.enabled,
    installed: provider.installed,
    ...(provider.diagnosis === undefined ? {} : { diagnosis: provider.diagnosis }),
    version: provider.version,
    status: provider.status,
    auth: { status: provider.auth.status },
    checkedAt: provider.checkedAt,
    ...(provider.availability === undefined ? {} : { availability: provider.availability }),
    models: provider.models,
    slashCommands: provider.slashCommands,
    skills: [],
    ...(provider.versionAdvisory === undefined
      ? {}
      : {
          versionAdvisory: {
            ...provider.versionAdvisory,
            updateCommand: null,
            message: null,
          },
        }),
    ...(provider.compatibilityAdvisory === undefined
      ? {}
      : { compatibilityAdvisory: { ...provider.compatibilityAdvisory, message: null } }),
  };
}

/**
 * Stands in for a host path a view-only client is not told. The schemas that carry a path require
 * a non-empty string, and no client opens or compares these paths for such a session: the screens
 * that act on them (open the logs folder, open keybindings.json) are hidden for it.
 */
export const WITHHELD_PATH = "(withheld)";

/**
 * Whether telemetry export is on, without the endpoint (a URL may carry a token) and without
 * where the logs are kept on the host.
 */
export function projectServerObservabilityForReadOnlyClient(
  observability: ServerObservability,
): ServerObservability {
  const {
    otlpTracesUrl: _traces,
    otlpMetricsUrl: _metrics,
    otlpLogsUrl: _logs,
    ...rest
  } = observability;
  return { ...rest, logsDirectoryPath: WITHHELD_PATH };
}

/**
 * The host's working directory and keybindings file location, which name the account that runs the
 * server. Clients use the working directory to recognise the project the server created for
 * itself on first start; a view-only device has no first-run setup to do, and finds that project
 * in the project list.
 */
export function withholdServerConfigPathsForReadOnlyClient<
  T extends { readonly cwd: string; readonly keybindingsConfigPath: string },
>(config: T): T {
  return { ...config, cwd: WITHHELD_PATH, keybindingsConfigPath: WITHHELD_PATH };
}

/** A welcome event without the host's working directory; every other event passes unchanged. */
export function projectServerLifecycleEventForReadOnlyClient(
  event: ServerLifecycleStreamEvent,
): ServerLifecycleStreamEvent {
  return event.type === "welcome"
    ? { ...event, payload: { ...event.payload, cwd: WITHHELD_PATH } }
    : event;
}

/** Trace diagnostics without where the trace files lie on the host. */
export function withholdTraceDiagnosticsPathsForReadOnlyClient<
  T extends { readonly traceFilePath: string; readonly scannedFilePaths: ReadonlyArray<string> },
>(result: T): T {
  return { ...result, traceFilePath: WITHHELD_PATH, scannedFilePaths: [] };
}

/**
 * Which version control tools and hosting integrations the server has, and whether each is
 * signed in, without who it is signed in as. The account, the host it signed in to, and the
 * probe or CLI error text (which can quote paths, account names and URLs) are dropped; the
 * client then shows the install hint instead of an error.
 */
export function projectSourceControlDiscoveryForReadOnlyClient(
  discovery: SourceControlDiscoveryResult,
): SourceControlDiscoveryResult {
  return {
    versionControlSystems: discovery.versionControlSystems.map((item) => ({
      kind: item.kind,
      implemented: item.implemented,
      label: item.label,
      ...(item.executable === undefined ? {} : { executable: item.executable }),
      status: item.status,
      version: item.version,
      installHint: item.installHint,
      detail: Option.none(),
    })),
    sourceControlProviders: discovery.sourceControlProviders.map((item) => ({
      kind: item.kind,
      label: item.label,
      ...(item.executable === undefined ? {} : { executable: item.executable }),
      status: item.status,
      version: item.version,
      installHint: item.installHint,
      detail: Option.none(),
      auth: {
        status: item.auth.status,
        account: Option.none(),
        host: Option.none(),
        detail: Option.none(),
      },
    })),
  };
}

/** What a required string field says when its real value is withheld. */
const WITHHELD = "(withheld)";

/** The host id of an account-wide Cursor source; the client keys a prompt on it. */
const CURSOR_ACCOUNT_HOST_ID = "cursor.com";

/**
 * The usage summary without where it was read from. A source's directory (a home path with the
 * user name), the host name, the Cursor account hash and the status text are dropped; each
 * directory becomes `source-N`, the same token on the source and on its buckets, so the client
 * still pairs them and still counts each source once.
 */
export function projectUsageSummaryForReadOnlyClient(summary: UsageSummary): UsageSummary {
  const sourceTokens = new Map<string, string>();
  const tokenOf = (path: string) => {
    const known = sourceTokens.get(path);
    if (known !== undefined) return known;
    const token = `source-${sourceTokens.size + 1}`;
    sourceTokens.set(path, token);
    return token;
  };
  const sources = summary.sources.map((source): UsageSource => {
    const cursorAccount = source.fingerprint.hostId === CURSOR_ACCOUNT_HOST_ID;
    return {
      fingerprint: {
        hostId: cursorAccount ? CURSOR_ACCOUNT_HOST_ID : WITHHELD,
        provider: source.fingerprint.provider,
        resolvedHomePath: tokenOf(source.fingerprint.resolvedHomePath),
        // A Cursor account's volume id is a hash of the account.
        volumeId: cursorAccount ? "" : source.fingerprint.volumeId,
      },
      status: source.status,
      scannedFiles: source.scannedFiles,
      skippedFiles: source.skippedFiles,
      malformedRecords: source.malformedRecords,
      distinctSessions: source.distinctSessions,
      message: null,
      ...(source.action === undefined ? {} : { action: source.action }),
    };
  });
  const buckets = summary.buckets.map((bucket): UsageBucket => {
    const sourcePath = bucket.sourcePath === undefined ? undefined : tokenOf(bucket.sourcePath);
    return {
      day: bucket.day,
      ...(bucket.hourStart === undefined ? {} : { hourStart: bucket.hourStart }),
      provider: bucket.provider,
      model: bucket.model,
      ...(sourcePath === undefined ? {} : { sourcePath }),
      totals: {
        uncachedInputTokens: bucket.totals.uncachedInputTokens,
        cachedInputTokens: bucket.totals.cachedInputTokens,
        cacheCreationTokens: bucket.totals.cacheCreationTokens,
        outputTokens: bucket.totals.outputTokens,
        reasoningTokens: bucket.totals.reasoningTokens,
      },
      costUsd: bucket.costUsd,
      cacheSavingsUsd: bucket.cacheSavingsUsd,
      ...(bucket.unvaluedCachedInputTokens === undefined
        ? {}
        : { unvaluedCachedInputTokens: bucket.unvaluedCachedInputTokens }),
      ...(bucket.cacheReadReportedRecords === undefined
        ? {}
        : { cacheReadReportedRecords: bucket.cacheReadReportedRecords }),
      ...(bucket.cacheWriteReportedRecords === undefined
        ? {}
        : { cacheWriteReportedRecords: bucket.cacheWriteReportedRecords }),
      costSource: bucket.costSource,
      records: bucket.records,
      unpricedRecords: bucket.unpricedRecords,
      sessions: bucket.sessions,
    };
  });
  return {
    contractVersion: summary.contractVersion,
    readAt: summary.readAt,
    timeZone: summary.timeZone,
    sinceDay: summary.sinceDay,
    untilDay: summary.untilDay,
    buckets,
    sources,
    pricing: {
      status: summary.pricing.status,
      source: summary.pricing.source,
      fetchedAt: summary.pricing.fetchedAt,
      knownModels: summary.pricing.knownModels,
    },
    scanDurationMs: summary.scanDurationMs,
  };
}

/** Quota windows and balances; the redeem handle and the provider's message text are dropped. */
const projectProviderUsageLimits = (
  limits: ServerProviderUsageLimits,
): ServerProviderUsageLimits => ({
  checkedAt: limits.checkedAt,
  windows: limits.windows.map((window) => ({
    id: window.id,
    kind: window.kind,
    label: window.label,
    usedPercent: window.usedPercent,
    ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
    ...(window.windowDurationMins === undefined
      ? {}
      : { windowDurationMins: window.windowDurationMins }),
    ...(window.modelFamilies === undefined ? {} : { modelFamilies: window.modelFamilies }),
  })),
  ...(limits.resetCredits === undefined
    ? {}
    : {
        resetCredits: {
          availableCount: limits.resetCredits.availableCount,
          ...(limits.resetCredits.nextExpiresAt === undefined
            ? {}
            : { nextExpiresAt: limits.resetCredits.nextExpiresAt }),
        },
      }),
  ...(limits.unavailable === undefined
    ? {}
    : { unavailable: { reason: limits.unavailable.reason } }),
});

/**
 * Quota of the accounts a usage-limit hub reports, without who they are. A hub account's id is
 * the hub's auth file name, which names the account, and its email is the sign-in address; each
 * account becomes `account-N` and each hub `Hub N` (its label can be the hub's host name). The
 * hub's error text is replaced by a fixed line: a failed hub stays visibly failed.
 */
export function projectUsageLimitSourcesForReadOnlyClient(
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
): ReadonlyArray<UsageLimitSourceSnapshot> {
  return sources.map((source, sourceIndex) => ({
    id: source.id,
    kind: source.kind,
    label: `Hub ${sourceIndex + 1}`,
    checkedAt: source.checkedAt,
    accounts: source.accounts.map((account, index) => ({
      id: `account-${index + 1}`,
      driver: account.driver,
      ...(account.plan === undefined ? {} : { plan: account.plan }),
      usageLimits: projectProviderUsageLimits(account.usageLimits),
    })),
    ...(source.error === undefined ? {} : { error: "The hub could not be read." }),
  }));
}

/**
 * The program a command line starts, without its arguments: arguments carry tokens, paths and
 * prompts. A path with spaces that is not quoted is cut at the first space, which shows less,
 * never more.
 */
export function executableNameOfCommand(command: string): string {
  const trimmed = command.trim();
  const program = trimmed.startsWith('"')
    ? (trimmed.slice(1).split('"')[0] ?? "")
    : (trimmed.split(/\s+/u)[0] ?? "");
  return program.split(/[\\/]/u).filter(Boolean).at(-1) ?? "unknown";
}

export const withExecutableNameOnly = <A extends { readonly command: string }>(entry: A): A => ({
  ...entry,
  command: executableNameOfCommand(entry.command),
});

/**
 * A provider runtime install's progress without where it is installed or what the installer
 * said. The executable path (an absolute path with the user name) is dropped; the installer's
 * text can quote a path or the tail of an npm log, so it is dropped as well, and a failed install
 * keeps a placeholder so the client still shows that it failed. The phase, byte counts, versions
 * and whether it can be removed stay.
 */
export function projectProviderInstallStateForReadOnlyClient(
  state: ProviderInstallState,
): ProviderInstallState {
  return {
    driver: state.driver,
    operationId: state.operationId,
    phase: state.phase,
    downloadedBytes: state.downloadedBytes,
    totalBytes: state.totalBytes,
    version: state.version,
    installedVersion: state.installedVersion,
    ...(state.source === undefined ? {} : { source: state.source }),
    canRemove: state.canRemove,
    message: state.message !== null && state.phase === "failed" ? WITHHELD : null,
  };
}

/**
 * Which GitHub account a pull request routes as, without its sign-in name. The client compares
 * `accountId` across servers and sends it back as the account a routed request must still be
 * signed in as, and sends `host` back as the host; both stay. Nothing reads `viewer`.
 */
export function projectPullRequestRoutingIdentityForReadOnlyClient(
  identity: PullRequestRoutingIdentityResult,
): PullRequestRoutingIdentityResult {
  return {
    accountId: identity.accountId,
    host: identity.host,
    provider: identity.provider,
    viewer: WITHHELD,
  };
}

/**
 * The same as the routing identity, plus the project the pull request opens in. The client
 * writes `workspaceRoot` into the routed pull request as the directory its checkout reads
 * (refs, linked files) address, so it stays: the session already addresses that directory in
 * those requests.
 */
export function projectPullRequestRoutingForReadOnlyClient(
  routing: PullRequestRoutingResult,
): PullRequestRoutingResult {
  return {
    accountId: routing.accountId,
    host: routing.host,
    provider: routing.provider,
    viewer: WITHHELD,
    projectTitle: routing.projectTitle,
    workspaceRoot: routing.workspaceRoot,
  };
}
