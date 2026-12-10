import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  type ProviderInstallState,
  ProviderInstanceId,
  type PullRequestRoutingIdentityResult,
  type PullRequestRoutingResult,
  ServerProvider,
  ServerSettings,
  type SourceControlDiscoveryResult,
  type UsageLimitSourceSnapshot,
  type UsageSummary,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  READ_ONLY_MODEL_SELECTION_KEYS,
  READ_ONLY_SETTINGS_KEYS,
  executableNameOfCommand,
  projectProviderInstallStateForReadOnlyClient,
  projectPullRequestRoutingForReadOnlyClient,
  projectPullRequestRoutingIdentityForReadOnlyClient,
  projectServerObservabilityForReadOnlyClient,
  projectServerProviderForReadOnlyClient,
  projectServerSettingsForReadOnlyClient,
  projectSourceControlDiscoveryForReadOnlyClient,
  projectUsageLimitSourcesForReadOnlyClient,
  projectUsageSummaryForReadOnlyClient,
  projectServerLifecycleEventForReadOnlyClient,
  withholdServerConfigPathsForReadOnlyClient,
  withholdTraceDiagnosticsPathsForReadOnlyClient,
  WITHHELD_PATH,
} from "./readOnlyConfigProjection.ts";

const SENTINEL = "SECRET-SENTINEL";

/** The same shape with every string replaced, so any field that survives shows the marker. */
const withSentinels = (value: unknown): unknown =>
  typeof value === "string"
    ? SENTINEL
    : Array.isArray(value)
      ? value.map(withSentinels)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).map(([key, entry]) => [key, withSentinels(entry)]),
          )
        : value;

const makeSettings = (overrides: Record<string, unknown> = {}) =>
  ({
    ...DEFAULT_SERVER_SETTINGS,
    ...overrides,
  }) as ServerSettings;

const instanceId = ProviderInstanceId.make("work-codex");

describe("projectServerSettingsForReadOnlyClient", () => {
  it("carries no free-text field of any provider, provider instance or credential section", () => {
    const settings = makeSettings({
      providers: withSentinels(DEFAULT_SERVER_SETTINGS.providers),
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("codex"),
          displayName: "Work Codex",
          environment: [{ name: "TOKEN", value: SENTINEL, sensitive: false }],
          config: { apiKey: SENTINEL, binaryPath: SENTINEL, homePath: SENTINEL },
        },
      },
      addProjectBaseDirectory: SENTINEL,
      agentInstructions: SENTINEL,
      defaultProjectScripts: [{ id: "a", name: SENTINEL, command: SENTINEL, icon: "play" }],
      deviceHosts: [{ id: SENTINEL, host: SENTINEL }],
      observability: { otlpTracesUrl: SENTINEL, otlpMetricsUrl: SENTINEL },
      bitbucket: { email: SENTINEL, accessToken: SENTINEL, apiToken: SENTINEL },
      usageLimitSources: {
        hub: { kind: "cliproxy", label: SENTINEL, url: SENTINEL, managementKey: SENTINEL },
      },
      scheduledPrompts: [{ prompt: SENTINEL }],
      threadGoals: { thread: { goal: SENTINEL } },
      crew: { instructions: SENTINEL },
    });

    const projected = projectServerSettingsForReadOnlyClient(settings);

    expect(JSON.stringify(projected)).not.toContain(SENTINEL);
    expect(projected.providerInstances[instanceId]).toEqual({
      driver: "codex",
      displayName: "Work Codex",
    });
  });

  it("keeps every allow-listed value and gives any other key its schema default", () => {
    const settings = makeSettings({
      defaultRuntimeMode: "approval-required",
      defaultTheme: "midnight",
      sidebarAutoSettleAfterDays: 3,
      enableAgentDeviceAccess: true,
      defaultModelSelection: {
        instanceId,
        model: "gpt-x",
        options: [{ id: "effort", value: SENTINEL }],
      },
      agentInstructions: "do not leak",
    });

    const projected = projectServerSettingsForReadOnlyClient(settings);

    expect(projected.defaultRuntimeMode).toBe("approval-required");
    expect(projected.defaultTheme).toBe("midnight");
    expect(projected.sidebarAutoSettleAfterDays).toBe(3);
    expect(projected.enableAgentDeviceAccess).toBe(true);
    expect(projected.defaultModelSelection).toEqual({ instanceId, model: "gpt-x" });
    const allowed = new Set<string>([
      ...READ_ONLY_SETTINGS_KEYS,
      ...READ_ONLY_MODEL_SELECTION_KEYS,
      "providers",
      "providerInstances",
    ]);
    for (const key of Object.keys(DEFAULT_SERVER_SETTINGS)) {
      if (allowed.has(key)) continue;
      expect(projected[key as keyof ServerSettings], key).toEqual(
        DEFAULT_SERVER_SETTINGS[key as keyof ServerSettings],
      );
    }
  });

  it("keeps a driver's on/off switch and still decodes against the contract", () => {
    const settings = makeSettings({
      providers: {
        ...DEFAULT_SERVER_SETTINGS.providers,
        codex: { ...DEFAULT_SERVER_SETTINGS.providers.codex, enabled: false, binaryPath: SENTINEL },
      },
    });

    const projected = projectServerSettingsForReadOnlyClient(settings);

    expect(projected.providers.codex.enabled).toBe(false);
    expect(projected.providers.codex.binaryPath).toBe(
      DEFAULT_SERVER_SETTINGS.providers.codex.binaryPath,
    );
    const encoded = Schema.encodeSync(ServerSettings)(projected);
    expect(Schema.decodeUnknownSync(ServerSettings)(encoded)).toEqual(projected);
  });
});

describe("projectServerProviderForReadOnlyClient", () => {
  const provider = Schema.decodeUnknownSync(ServerProvider)({
    instanceId,
    driver: "codex",
    displayName: "Work Codex",
    enabled: true,
    installed: true,
    version: "1.2.3",
    status: "ready",
    auth: { status: "authenticated", email: SENTINEL, label: SENTINEL, profileId: SENTINEL },
    checkedAt: "2026-01-01T00:00:00.000Z",
    message: SENTINEL,
    unavailableReason: SENTINEL,
    runtimePaths: { homePath: SENTINEL, shadowHomePath: SENTINEL },
    models: [{ slug: "gpt-x", name: "GPT X", isCustom: false, capabilities: null }],
    skills: [{ name: "s", path: SENTINEL, enabled: true }],
    workspaceSnapshots: [
      { cwd: SENTINEL, checkedAt: "2026-01-01T00:00:00.000Z", slashCommands: [], skills: [] },
    ],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "1.2.3",
      latestVersion: "1.3.0",
      updateCommand: SENTINEL,
      canUpdate: true,
      checkedAt: null,
      message: SENTINEL,
    },
    updateState: {
      status: "failed",
      startedAt: null,
      finishedAt: null,
      message: SENTINEL,
      output: SENTINEL,
    },
  });

  it("keeps status and models and drops paths, identity and command output", () => {
    const projected = projectServerProviderForReadOnlyClient(provider);

    expect(JSON.stringify(projected)).not.toContain(SENTINEL);
    expect(projected.status).toBe("ready");
    expect(projected.auth).toEqual({ status: "authenticated" });
    expect(projected.models.map((model) => model.slug)).toEqual(["gpt-x"]);
    expect(
      Schema.decodeUnknownSync(ServerProvider)(Schema.encodeSync(ServerProvider)(projected)),
    ).toEqual(projected);
  });
});

describe("projectServerObservabilityForReadOnlyClient", () => {
  it("keeps whether export is on and drops the endpoints", () => {
    const projected = projectServerObservabilityForReadOnlyClient({
      logsDirectoryPath: "/logs",
      localTracingEnabled: true,
      otlpTracesUrl: `https://${SENTINEL}@example.test/v1/traces`,
      otlpTracesEnabled: true,
      otlpMetricsEnabled: false,
      otlpLogsEnabled: false,
    });

    expect(JSON.stringify(projected)).not.toContain(SENTINEL);
    expect(projected.otlpTracesEnabled).toBe(true);
    expect(projected.logsDirectoryPath).toBe(WITHHELD_PATH);
  });
});

describe("host paths a view-only client is not told", () => {
  it("replaces the working directory and keybindings file location", () => {
    const projected = withholdServerConfigPathsForReadOnlyClient({
      cwd: "/Users/someone/work",
      keybindingsConfigPath: "/Users/someone/.state/keybindings.json",
      keybindings: [],
    });
    expect(projected).toEqual({
      cwd: WITHHELD_PATH,
      keybindingsConfigPath: WITHHELD_PATH,
      keybindings: [],
    });
  });

  it("withholds the working directory of a welcome and passes other events through", () => {
    const welcome = {
      version: 1 as const,
      sequence: 1,
      type: "welcome" as const,
      payload: {
        cwd: "/Users/someone/work",
        projectName: "work",
        bootstrapProjectId: "p1",
      },
    } as unknown as Parameters<typeof projectServerLifecycleEventForReadOnlyClient>[0];
    const projected = projectServerLifecycleEventForReadOnlyClient(welcome);
    expect(JSON.stringify(projected)).not.toContain("/Users/someone");
    expect(projected).toMatchObject({
      payload: { cwd: WITHHELD_PATH, projectName: "work", bootstrapProjectId: "p1" },
    });
    const ready = {
      version: 1 as const,
      sequence: 2,
      type: "ready" as const,
      payload: {},
    } as unknown as Parameters<typeof projectServerLifecycleEventForReadOnlyClient>[0];
    expect(projectServerLifecycleEventForReadOnlyClient(ready)).toBe(ready);
  });

  it("drops where trace files lie", () => {
    const projected = withholdTraceDiagnosticsPathsForReadOnlyClient({
      traceFilePath: "/Users/someone/logs/server.trace.ndjson",
      scannedFilePaths: ["/Users/someone/logs/server.trace.ndjson.1"],
      recordCount: 3,
    });
    expect(projected).toEqual({
      traceFilePath: WITHHELD_PATH,
      scannedFilePaths: [],
      recordCount: 3,
    });
  });
});

describe("projectSourceControlDiscoveryForReadOnlyClient", () => {
  const discovery: SourceControlDiscoveryResult = {
    versionControlSystems: [
      {
        kind: "git",
        implemented: true,
        label: "Git",
        executable: "git",
        status: "missing",
        version: Option.some("git version 2.50.0"),
        installHint: "Install Git.",
        detail: Option.some(`spawn /Users/${SENTINEL}/bin/git ENOENT`),
      },
    ],
    sourceControlProviders: [
      {
        kind: "github",
        label: "GitHub",
        executable: "gh",
        status: "available",
        version: Option.some("gh version 2.60.0"),
        installHint: "Install gh.",
        detail: Option.some(`stderr mentions ${SENTINEL}`),
        auth: {
          status: "authenticated",
          account: Option.some(`${SENTINEL}-login`),
          host: Option.some(`${SENTINEL}.example.test`),
          detail: Option.some(`Logged in as ${SENTINEL}`),
        },
      },
    ],
  };

  it("keeps availability, versions and sign-in state, and drops accounts, hosts and error text", () => {
    const projected = projectSourceControlDiscoveryForReadOnlyClient(discovery);

    expect(JSON.stringify(projected)).not.toContain(SENTINEL);
    expect(projected.versionControlSystems[0]).toMatchObject({
      kind: "git",
      status: "missing",
      installHint: "Install Git.",
    });
    expect(Option.getOrNull(projected.versionControlSystems[0]!.version)).toBe(
      "git version 2.50.0",
    );
    const github = projected.sourceControlProviders[0]!;
    expect(github.auth.status).toBe("authenticated");
    expect(github.executable).toBe("gh");
    expect(Option.getOrNull(github.version)).toBe("gh version 2.60.0");
    expect(Option.isNone(github.auth.account)).toBe(true);
  });

  it("does not pass along a field the projection does not name", () => {
    const withExtra = {
      ...discovery,
      sourceControlProviders: [
        {
          ...discovery.sourceControlProviders[0]!,
          futureField: SENTINEL,
          auth: { ...discovery.sourceControlProviders[0]!.auth, futureField: SENTINEL },
        },
      ],
    } as unknown as SourceControlDiscoveryResult;

    expect(JSON.stringify(projectSourceControlDiscoveryForReadOnlyClient(withExtra))).not.toContain(
      SENTINEL,
    );
  });
});

describe("projectUsageSummaryForReadOnlyClient", () => {
  const totals = {
    uncachedInputTokens: 11,
    cachedInputTokens: 22,
    cacheCreationTokens: 33,
    outputTokens: 44,
    reasoningTokens: 5,
  };
  const bucket = (sourcePath: string) => ({
    day: "2026-12-01",
    provider: "claude" as const,
    model: "claude-sonnet",
    sourcePath,
    totals,
    costUsd: 1.5,
    cacheSavingsUsd: 0.5,
    costSource: "modelPriced" as const,
    records: 7,
    unpricedRecords: 0,
    sessions: 2,
  });
  const source = (provider: "claude" | "cursor", dir: string, extra: object = {}) => ({
    fingerprint: {
      hostId: `${SENTINEL}-host`,
      provider,
      resolvedHomePath: dir,
      volumeId: "1:2",
    },
    status: "partial" as const,
    scannedFiles: 3,
    skippedFiles: 1,
    malformedRecords: 0,
    distinctSessions: 2,
    message: `could not read ${dir}`,
    ...extra,
  });
  const summary = {
    contractVersion: 6,
    readAt: "2026-12-02T00:00:00.000Z",
    timeZone: "UTC",
    sinceDay: "2026-12-01",
    untilDay: "2026-12-02",
    buckets: [
      bucket(`/Users/${SENTINEL}/.claude`),
      bucket(`cursor-account:${SENTINEL}-hash`),
      { ...bucket(`/Users/${SENTINEL}/.claude`), model: "claude-opus" },
    ],
    sources: [
      source("claude", `/Users/${SENTINEL}/.claude`),
      source("cursor", `cursor-account:${SENTINEL}-hash`, {
        fingerprint: {
          hostId: "cursor.com",
          provider: "cursor",
          resolvedHomePath: `cursor-account:${SENTINEL}-hash`,
          volumeId: `${SENTINEL}-hash`,
        },
        message: null,
      }),
    ],
    pricing: {
      status: "fresh",
      source: "https://rates.example.test",
      fetchedAt: null,
      knownModels: 9,
    },
    scanDurationMs: 12,
  } as unknown as UsageSummary;

  it("keeps the numbers and drops paths, host names, account hashes and status text", () => {
    const projected = projectUsageSummaryForReadOnlyClient(summary);

    expect(JSON.stringify(projected)).not.toContain(SENTINEL);
    expect(projected.buckets.map((entry) => entry.totals)).toEqual([totals, totals, totals]);
    expect(projected.buckets[0]).toMatchObject({
      costUsd: 1.5,
      records: 7,
      model: "claude-sonnet",
    });
    expect(projected.sources.map((entry) => entry.message)).toEqual([null, null]);
    expect(projected.sources[0]?.distinctSessions).toBe(2);
    expect(projected.pricing.knownModels).toBe(9);
  });

  it("pairs each source with its buckets through the same opaque token", () => {
    const projected = projectUsageSummaryForReadOnlyClient(summary);
    const tokens = projected.sources.map((entry) => entry.fingerprint.resolvedHomePath);

    expect(new Set(tokens).size).toBe(2);
    expect(projected.buckets.map((entry) => entry.sourcePath)).toEqual([
      tokens[0],
      tokens[1],
      tokens[0],
    ]);
  });

  it("keeps the marker the client reads for a Cursor account, without the account hash", () => {
    const projected = projectUsageSummaryForReadOnlyClient(summary);

    expect(projected.sources[1]?.fingerprint).toMatchObject({ hostId: "cursor.com", volumeId: "" });
    expect(projected.sources[0]?.fingerprint.volumeId).toBe("1:2");
  });

  it("does not pass along a field the projection does not name", () => {
    const withExtra = {
      ...summary,
      futureField: SENTINEL,
      buckets: summary.buckets.map((entry) => ({ ...entry, futureField: SENTINEL })),
      sources: summary.sources.map((entry) => ({
        ...entry,
        futureField: SENTINEL,
        fingerprint: { ...entry.fingerprint, futureField: SENTINEL },
      })),
      pricing: { ...summary.pricing, futureField: SENTINEL },
    } as unknown as UsageSummary;

    expect(JSON.stringify(projectUsageSummaryForReadOnlyClient(withExtra))).not.toContain(SENTINEL);
  });
});

describe("projectUsageLimitSourcesForReadOnlyClient", () => {
  const limits = {
    checkedAt: "2026-12-01T00:00:00.000Z",
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "5h",
        usedPercent: 40,
        resetsAt: "2026-12-01T05:00:00.000Z",
        windowDurationMins: 300,
        modelFamilies: ["Opus"],
      },
    ],
    resetCredits: {
      availableCount: 2,
      nextExpiresAt: "2026-12-09T00:00:00.000Z",
      nextCreditId: `${SENTINEL}-credit`,
    },
    externalUsage: { label: SENTINEL, url: `https://${SENTINEL}.example.test` },
    unavailable: { reason: "probeFailed", message: `failed for ${SENTINEL}` },
  };
  const sources = [
    {
      id: "home-hub",
      kind: "cliproxy",
      label: `${SENTINEL}.tailnet.example.test`,
      checkedAt: "2026-12-01T00:00:00.000Z",
      accounts: [
        {
          id: `codex-${SENTINEL}@example.test.json`,
          driver: "codex",
          email: `${SENTINEL}@example.test`,
          plan: "ChatGPT Pro",
          usageLimits: limits,
        },
        { id: `claude-${SENTINEL}.json`, driver: "claudeAgent", usageLimits: limits },
      ],
    },
    {
      id: "second",
      kind: "cliproxy",
      label: `${SENTINEL}-label`,
      checkedAt: "2026-12-01T00:00:00.000Z",
      accounts: [],
      error: `HTTP 500 from ${SENTINEL}`,
    },
  ] as unknown as ReadonlyArray<UsageLimitSourceSnapshot>;

  it("keeps quota figures and tells accounts apart by number, without their identity", () => {
    const projected = projectUsageLimitSourcesForReadOnlyClient(sources);

    expect(JSON.stringify(projected)).not.toContain(SENTINEL);
    expect(projected.map((entry) => entry.id)).toEqual(["home-hub", "second"]);
    expect(projected[0]?.accounts.map((entry) => [entry.id, entry.driver, entry.plan])).toEqual([
      ["account-1", "codex", "ChatGPT Pro"],
      ["account-2", "claudeAgent", undefined],
    ]);
    expect(projected[0]?.accounts[0]?.usageLimits.windows[0]).toEqual({
      id: "five_hour",
      kind: "session",
      label: "5h",
      usedPercent: 40,
      resetsAt: "2026-12-01T05:00:00.000Z",
      windowDurationMins: 300,
      modelFamilies: ["Opus"],
    });
    expect(projected[0]?.accounts[0]?.usageLimits.resetCredits).toEqual({
      availableCount: 2,
      nextExpiresAt: "2026-12-09T00:00:00.000Z",
    });
    expect(projected[0]?.accounts[0]?.usageLimits.unavailable).toEqual({ reason: "probeFailed" });
  });

  it("keeps a failed hub visibly failed with fixed text", () => {
    const projected = projectUsageLimitSourcesForReadOnlyClient(sources);

    expect(projected[1]?.error).toBe("The hub could not be read.");
    expect(projected[0]?.error).toBeUndefined();
    expect(projected.map((entry) => entry.label)).toEqual(["Hub 1", "Hub 2"]);
  });

  it("does not pass along a field the projection does not name", () => {
    const withExtra = sources.map((entry) => ({
      ...entry,
      futureField: SENTINEL,
      accounts: entry.accounts.map((account) => ({
        ...account,
        futureField: SENTINEL,
        usageLimits: {
          ...account.usageLimits,
          futureField: SENTINEL,
          windows: account.usageLimits.windows.map((window) => ({
            ...window,
            futureField: SENTINEL,
          })),
        },
      })),
    })) as unknown as ReadonlyArray<UsageLimitSourceSnapshot>;

    expect(JSON.stringify(projectUsageLimitSourcesForReadOnlyClient(withExtra))).not.toContain(
      SENTINEL,
    );
  });
});

describe("executableNameOfCommand", () => {
  it.each([
    ["/usr/bin/node /srv/app.js --token=SECRET-SENTINEL", "node"],
    ['"/Applications/My App.app/Contents/MacOS/My App" --flag=SECRET-SENTINEL', "My App"],
    ["C:\\Tools\\agent.exe --key SECRET-SENTINEL", "agent.exe"],
    ["codex", "codex"],
    ["   ", "unknown"],
  ])("reduces %s to %s", (command, expected) => {
    expect(executableNameOfCommand(command)).toBe(expected);
  });
});

describe("projectProviderInstallStateForReadOnlyClient", () => {
  const state = {
    driver: ProviderDriverKind.make("codex"),
    operationId: "op-1",
    phase: "downloading",
    downloadedBytes: 10,
    totalBytes: 100,
    version: "1.2.3",
    installedVersion: "1.2.0",
    executablePath: `/Users/${SENTINEL}/runtime/bin/codex`,
    source: "managed",
    canRemove: true,
    message: `Downloading into /Users/${SENTINEL}/runtime`,
  } as unknown as ProviderInstallState;

  it("keeps progress and versions and drops the executable path and the installer text", () => {
    const projected = projectProviderInstallStateForReadOnlyClient(state);

    expect(JSON.stringify(projected)).not.toContain(SENTINEL);
    expect(projected).toEqual({
      driver: "codex",
      operationId: "op-1",
      phase: "downloading",
      downloadedBytes: 10,
      totalBytes: 100,
      version: "1.2.3",
      installedVersion: "1.2.0",
      source: "managed",
      canRemove: true,
      message: null,
    });
  });

  it("keeps a failed install visibly failed without its text, and an idle one without a message", () => {
    const failed = projectProviderInstallStateForReadOnlyClient({ ...state, phase: "failed" });
    expect(failed.phase).toBe("failed");
    expect(failed.message).toBe("(withheld)");
    expect(JSON.stringify(failed)).not.toContain(SENTINEL);

    const { source: _source, ...withoutSource } = state;
    const idle = projectProviderInstallStateForReadOnlyClient({
      ...withoutSource,
      phase: "idle",
      message: null,
    });
    expect(idle.message).toBeNull();
    expect("source" in idle).toBe(false);
  });

  it("does not pass along a field the projection does not name", () => {
    const withExtra = { ...state, futureField: SENTINEL } as unknown as ProviderInstallState;
    expect(JSON.stringify(projectProviderInstallStateForReadOnlyClient(withExtra))).not.toContain(
      SENTINEL,
    );
  });
});

describe("pull request routing projections", () => {
  const identity = {
    accountId: "12345",
    host: "github.com",
    provider: "github",
    viewer: `${SENTINEL}-login`,
  } as PullRequestRoutingIdentityResult;
  const routing = {
    accountId: "12345",
    host: "github.com",
    provider: "github",
    viewer: `${SENTINEL}-login`,
    projectTitle: "My project",
    workspaceRoot: "/work/my-project",
  } as PullRequestRoutingResult;

  it("keeps what the client sends back and withholds the sign-in name", () => {
    const projected = projectPullRequestRoutingIdentityForReadOnlyClient(identity);

    expect(JSON.stringify(projected)).not.toContain(SENTINEL);
    expect(projected).toEqual({
      accountId: "12345",
      host: "github.com",
      provider: "github",
      viewer: "(withheld)",
    });
  });

  it("keeps the project the routed pull request opens in and withholds the sign-in name", () => {
    const projected = projectPullRequestRoutingForReadOnlyClient(routing);

    expect(JSON.stringify(projected)).not.toContain(SENTINEL);
    expect(projected).toEqual({
      accountId: "12345",
      host: "github.com",
      provider: "github",
      viewer: "(withheld)",
      projectTitle: "My project",
      workspaceRoot: "/work/my-project",
    });
  });

  it("does not pass along a field the projections do not name", () => {
    expect(
      JSON.stringify(
        projectPullRequestRoutingIdentityForReadOnlyClient({
          ...identity,
          futureField: SENTINEL,
        } as PullRequestRoutingIdentityResult),
      ),
    ).not.toContain("futureField");
    expect(
      JSON.stringify(
        projectPullRequestRoutingForReadOnlyClient({
          ...routing,
          futureField: SENTINEL,
        } as PullRequestRoutingResult),
      ),
    ).not.toContain("futureField");
  });
});
