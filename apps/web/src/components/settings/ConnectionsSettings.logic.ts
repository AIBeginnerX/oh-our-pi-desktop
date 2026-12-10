import {
  AuthOrchestrationOperateScope,
  AuthViewAndSuggestScopes,
  type AdvertisedEndpoint,
  type AuthEnvironmentScope,
  type DesktopBridge,
  type DesktopDiscoveredSshHost,
  type DesktopServerExposureMode,
  type DesktopWslState,
  type RuntimeMode,
} from "@t3tools/contracts";

type WslEnableBridge = Pick<DesktopBridge, "setWslBackendEnabled" | "setWslDistro" | "setWslOnly">;

/**
 * A QR code encoding a loopback URL makes the scanning device dial itself, so
 * loopback endpoints stay copyable from the endpoint menu but are never
 * offered as QR targets.
 */
export function isQrShareableEndpoint(endpoint: AdvertisedEndpoint): boolean {
  return endpoint.status !== "unavailable" && endpoint.reachability !== "loopback";
}

/** Remote devices may pair: through a relay or Tailscale Serve (`tunnel-only`) or directly. */
export function isRemotePairingMode(mode: DesktopServerExposureMode | undefined): boolean {
  return mode !== undefined && mode !== "local-only";
}

/** The server also listens on every network interface over plain HTTP. */
export function isLanDirectMode(mode: DesktopServerExposureMode | undefined): boolean {
  return mode === "network-accessible";
}

/** "Allow remote access" switch: off always means this machine only, on means tunnels only. */
export function exposureModeForRemoteSwitch(checked: boolean): DesktopServerExposureMode {
  return checked ? "tunnel-only" : "local-only";
}

/** "Allow direct access on the same network" switch: turning it off keeps remote tunnels. */
export function exposureModeForLanSwitch(checked: boolean): DesktopServerExposureMode {
  return checked ? "network-accessible" : "tunnel-only";
}

export type ExposureChangeKind = "enable-remote" | "disable-remote" | "enable-lan" | "disable-lan";

export function exposureChangeKind(
  from: DesktopServerExposureMode | undefined,
  to: DesktopServerExposureMode,
): ExposureChangeKind {
  if (to === "local-only") return "disable-remote";
  if (to === "network-accessible") return "enable-lan";
  return from === "network-accessible" ? "disable-lan" : "enable-remote";
}

/**
 * `tunnel-only` has no host or port of its own (the backend binds loopback), so the only way in is
 * an endpoint a relay or Tailscale Serve provides. True when no such endpoint is usable.
 */
export function isTunnelOnlyWithoutEndpoint(
  mode: DesktopServerExposureMode | undefined,
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
): boolean {
  return mode === "tunnel-only" && !endpoints.some(isQrShareableEndpoint);
}

export function isWslSettingsRowVisible(input: {
  readonly state: DesktopWslState | null;
  readonly error: string | null;
}): boolean {
  const { state, error } = input;
  return state ? state.available || state.enabled || state.wslOnly : error !== null;
}

export type QrEndpointOption = {
  /** Unique per endpoint instance (AdvertisedEndpoint.id); safe as a React key. */
  readonly id: string;
  /**
   * Stable per endpoint *type* (endpointDefaultPreferenceKey). Multiple
   * endpoints can share one, so it is only used to match the saved default.
   */
  readonly preferenceKey: string;
  /** False for endpoints that stay copyable but must never render as a QR. */
  readonly qrShareable: boolean;
};

/**
 * Resolves which endpoint the share panel shows: the user's explicit pick,
 * else the saved default endpoint, else the first QR-shareable option (so the
 * panel never opens on a loopback QR), else the first option. A stale
 * selectedId (endpoint disappeared) falls back rather than blanking the panel.
 */
export function selectQrEndpointOption<T extends QrEndpointOption>(
  options: ReadonlyArray<T>,
  selectedId: string | null,
  defaultPreferenceKey: string | null,
): T | null {
  return (
    (selectedId !== null ? options.find((option) => option.id === selectedId) : undefined) ??
    (defaultPreferenceKey !== null
      ? options.find((option) => option.preferenceKey === defaultPreferenceKey)
      : undefined) ??
    options.find((option) => option.qrShareable) ??
    options[0] ??
    null
  );
}

export async function applyWslEnableSelection(input: {
  readonly bridge: WslEnableBridge;
  readonly mode: "both" | "wsl-only";
  readonly nextDistro: string | null;
  readonly persistedDistro: string | null;
}): Promise<DesktopWslState> {
  const { bridge, mode, nextDistro, persistedDistro } = input;

  // Stage every preference before enabling. The desktop only relaunches for
  // mode/distro changes while WSL is active, so the final enable observes the
  // complete selection and is the only call that may relaunch.
  await bridge.setWslOnly(mode === "wsl-only");
  if (persistedDistro !== nextDistro) {
    await bridge.setWslDistro(nextDistro);
  }
  return await bridge.setWslBackendEnabled(true);
}

export function sshHostSuggestionKey(host: DesktopDiscoveredSshHost): string {
  return JSON.stringify([host.alias, host.hostname, host.username, host.port, host.source]);
}

export function findSshHostSuggestion(hosts: ReadonlyArray<DesktopDiscoveredSshHost>, key: string) {
  return hosts.find((host) => sshHostSuggestionKey(host) === key);
}

export function isSavedSshHostSuggestion(
  suggestion: DesktopDiscoveredSshHost,
  saved: ReadonlyArray<{ readonly alias: string; readonly port: number | null }>,
): boolean {
  return saved.some(
    (target) =>
      target.alias === suggestion.alias &&
      (suggestion.source === "ssh-config" || (target.port ?? 22) === (suggestion.port ?? 22)),
  );
}

/**
 * Whether a pairing link's scopes are exactly the "view and suggest" grant. Exactly: the server
 * accepts that grant only as a whole, and never together with anything else.
 */
export function isViewAndSuggestScopes(scopes: ReadonlyArray<AuthEnvironmentScope>): boolean {
  return (
    scopes.length === AuthViewAndSuggestScopes.length &&
    AuthViewAndSuggestScopes.every((scope) => scopes.includes(scope))
  );
}

/**
 * The name written on a pairing link. A "view and suggest" link needs one: the name is what the
 * person who approves sees beside each suggestion, so an unnamed device could not be told apart.
 */
export function resolvePairingLabel(input: {
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly label: string;
}): { readonly required: boolean; readonly blockReason: string | null } {
  const required = isViewAndSuggestScopes(input.scopes);
  return {
    required,
    blockReason:
      required && input.label.trim() === ""
        ? "Name this device. The name is shown beside every suggestion it makes."
        : null,
  };
}

export interface PairingFullAccessChoice {
  /** What the checkbox shows. */
  readonly checked: boolean;
  readonly disabled: boolean;
  /** Why the box cannot be changed, or null. */
  readonly disabledReason: string | null;
  /** The `fullAccess` value to send with the request: true, or absent. */
  readonly requestFullAccess: true | undefined;
}

/**
 * "Allow full access on this device" for a pairing link. Without it the paired device is capped
 * at `auto` and has no terminal. It means nothing for a read-only device, and a session that is
 * itself limited cannot hand out more than it holds (the server refuses it too).
 */
export function resolvePairingFullAccess(input: {
  readonly requested: boolean;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly sessionRuntimeModeCeiling: RuntimeMode | null;
}): PairingFullAccessChoice {
  if (isViewAndSuggestScopes(input.scopes)) {
    return {
      checked: false,
      disabled: true,
      disabledReason:
        "A device that suggests messages cannot run threads itself, so this does not apply.",
      requestFullAccess: undefined,
    };
  }
  if (input.sessionRuntimeModeCeiling !== null) {
    return {
      checked: false,
      disabled: true,
      disabledReason:
        "This device has limited permissions, so it can't pair other devices with full access.",
      requestFullAccess: undefined,
    };
  }
  if (!input.scopes.includes(AuthOrchestrationOperateScope)) {
    return {
      checked: false,
      disabled: true,
      disabledReason: "A device that can only view cannot run threads, so this does not apply.",
      requestFullAccess: undefined,
    };
  }
  return {
    checked: input.requested,
    disabled: false,
    disabledReason: null,
    requestFullAccess: input.requested ? true : undefined,
  };
}
