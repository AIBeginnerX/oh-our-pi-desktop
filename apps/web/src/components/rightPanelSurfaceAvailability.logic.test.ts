import { describe, expect, it } from "vite-plus/test";

import type { ThreadRightPanelState } from "../rightPanelStore";
import { withoutUnavailableSurfaces } from "./rightPanelSurfaceAvailability.logic";

const state = (activeSurfaceId: string | null): ThreadRightPanelState => ({
  isOpen: true,
  activeSurfaceId,
  surfaces: [
    { id: "browser:new", kind: "preview", resourceId: null },
    { id: "assistant", kind: "assistant" },
    { id: "assistant-room", kind: "assistant-room" },
    { id: "device:local:abc", kind: "device" },
  ],
});

describe("withoutUnavailableSurfaces", () => {
  it("keeps the stored state as is while everything is available", () => {
    const stored = state("assistant");
    expect(withoutUnavailableSurfaces(stored, { assistant: true, device: true })).toBe(stored);
  });

  it("drops the assistant and device surfaces a read-only session cannot use", () => {
    const shown = withoutUnavailableSurfaces(state("device:local:abc"), {
      assistant: false,
      device: false,
    });
    expect(shown.surfaces.map((surface) => surface.id)).toEqual(["browser:new"]);
    expect(shown.activeSurfaceId).toBe("browser:new");
  });

  it("drops only what is unavailable and keeps an unaffected active surface", () => {
    const shown = withoutUnavailableSurfaces(state("browser:new"), {
      assistant: true,
      device: false,
    });
    expect(shown.surfaces.map((surface) => surface.kind)).toEqual([
      "preview",
      "assistant",
      "assistant-room",
    ]);
    expect(shown.activeSurfaceId).toBe("browser:new");
  });

  it("leaves no active surface when nothing remains", () => {
    const only: ThreadRightPanelState = {
      isOpen: true,
      activeSurfaceId: "assistant",
      surfaces: [{ id: "assistant", kind: "assistant" }],
    };
    expect(
      withoutUnavailableSurfaces(only, { assistant: false, device: true }).activeSurfaceId,
    ).toBeNull();
  });
});
