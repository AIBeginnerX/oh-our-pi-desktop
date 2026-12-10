import type {
  AdvertisedEndpoint,
  AdvertisedEndpointReachability,
  DesktopServerExposureMode,
  MobileConnectMode,
} from "@t3tools/contracts";

import { isQrShareableEndpoint, isRemotePairingMode } from "../settings/ConnectionsSettings.logic";

const REACHABILITY_RANK: Record<AdvertisedEndpointReachability, number> = {
  public: 0,
  "private-network": 1,
  lan: 2,
  loopback: 3,
};

/**
 * Endpoints a phone browser can open, best first: public and private-network
 * routes keep working away from home, LAN only on the same Wi-Fi. Unconfirmed
 * routes (a port forward nobody has verified) sort after confirmed ones. Loopback
 * and unavailable endpoints never qualify because a scanning phone cannot reach them.
 */
export function mobileConnectEndpoints(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
): ReadonlyArray<AdvertisedEndpoint> {
  const rank = (endpoint: AdvertisedEndpoint) =>
    (endpoint.status === "available" ? 0 : 10) + REACHABILITY_RANK[endpoint.reachability];
  return endpoints
    .filter(isQrShareableEndpoint)
    .toSorted((left, right) => rank(left) - rank(right));
}

export function mobileEndpointHint(endpoint: AdvertisedEndpoint): string {
  switch (endpoint.reachability) {
    case "public":
      return "Works anywhere with internet";
    case "private-network":
      return `Works anywhere while ${endpoint.provider.label} is on for both devices`;
    case "lan":
    case "loopback":
      return "Phone must be on the same Wi-Fi";
  }
}

/**
 * What the QR code encodes. Mobile web is the plain pairing URL a phone camera
 * opens in the browser. The OOP app gets a deep link around that same URL, so
 * switching modes never needs a second credential.
 */
export function mobileConnectQrValue(pairingUrl: string, mode: MobileConnectMode): string {
  return mode === "oop-app" ? `oop://connect?url=${encodeURIComponent(pairingUrl)}` : pairingUrl;
}

/**
 * The mode to switch to when the user asks for a mobile QR code, or null to leave it alone. Only
 * `local-only` changes, and to `tunnel-only`: opening plaintext LAN access is never implied.
 */
export function exposureModeToRequestForMobile(
  mode: DesktopServerExposureMode,
): DesktopServerExposureMode | null {
  return mode === "local-only" ? "tunnel-only" : null;
}

/**
 * What the mobile dialog shows. A QR needs remote pairing and an endpoint the phone can open;
 * `tunnel-only` without one sends the user to the settings instead of minting a QR.
 */
export function mobileConnectView(
  mode: DesktopServerExposureMode,
  endpointCount: number,
): "off" | "no-tunnel" | "no-address" | "qr" {
  if (!isRemotePairingMode(mode)) return "off";
  if (endpointCount > 0) return "qr";
  return mode === "tunnel-only" ? "no-tunnel" : "no-address";
}
