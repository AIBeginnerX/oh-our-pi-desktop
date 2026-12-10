import type { RightPanelSurface, ThreadRightPanelState } from "../rightPanelStore";

/**
 * The panel state a thread screen may show. A stored state can still hold a surface that this
 * session no longer offers (the assistant inbox and device panels need an operating session), for
 * example after the device was paired again with a lower access tier. Those surfaces are left out
 * of what renders; the stored state is untouched.
 */
export function withoutUnavailableSurfaces(
  state: ThreadRightPanelState,
  available: { readonly assistant: boolean; readonly device: boolean },
): ThreadRightPanelState {
  const unavailable = (surface: RightPanelSurface) =>
    (!available.assistant && (surface.kind === "assistant" || surface.kind === "assistant-room")) ||
    (!available.device && surface.kind === "device");
  if (!state.surfaces.some(unavailable)) return state;
  const surfaces = state.surfaces.filter((surface) => !unavailable(surface));
  const activeDropped = state.surfaces.some(
    (surface) => surface.id === state.activeSurfaceId && unavailable(surface),
  );
  return {
    ...state,
    surfaces,
    activeSurfaceId: activeDropped ? (surfaces.at(-1)?.id ?? null) : state.activeSurfaceId,
  };
}
