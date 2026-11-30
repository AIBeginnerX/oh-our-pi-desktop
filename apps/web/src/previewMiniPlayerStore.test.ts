import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  browserMiniPlayerSource,
  presentNewDeviceSession,
  type PreviewMiniPlayerSource,
  selectThreadPreviewMiniPlayer,
  selectThreadPreviewMiniPlayerTabId,
  usePreviewMiniPlayerStore,
} from "./previewMiniPlayerStore";

import { observeDeviceSessions, shouldRenderPreviewMiniPlayer } from "./components/ChatView.logic";
import { selectThreadRightPanelState, useRightPanelStore } from "./rightPanelStore";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const refB = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-B"));
const tabA = browserMiniPlayerSource("tab-a");
const tabB = browserMiniPlayerSource("tab-b");
const pixel: PreviewMiniPlayerSource = {
  kind: "device",
  hostId: "nucbox",
  deviceId: "emulator-5580",
  platform: "android",
  name: "Pixel",
};

beforeEach(() => {
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
});

describe("previewMiniPlayerStore", () => {
  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])(
    "shows an explicitly reopened device after dismissal (floating=%s, observed close=%s)",
    (floating, observedClose) => {
      const panels = useRightPanelStore.getState();
      panels.openDevice(refA, pixel);
      panels.setDevicePreviewDismissed(refA, pixel, true);
      panels.close(refA);
      const panel = () =>
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
      let seen: Set<string> | undefined;
      const snapshot = (times: string[]) => {
        const observed = observeDeviceSessions(
          seen,
          times.map((openedAt) => ({ ...pixel, openedAt, discovered: true })),
        );
        seen = observed.seen;
        if (observed.opened.has("device:nucbox:emulator-5580"))
          presentNewDeviceSession(refA, pixel, floating);
      };
      snapshot(["2026-11-27T13:32:50Z"]);
      snapshot(["2026-11-27T13:32:50Z"]);
      expect(shouldRenderPreviewMiniPlayer(pixel, null, panel().dismissedDeviceSurfaceIds)).toBe(
        false,
      );
      if (observedClose) snapshot([]);
      snapshot(["2026-11-28T11:05:00Z"]);
      if (floating) {
        const source = selectThreadPreviewMiniPlayer(
          usePreviewMiniPlayerStore.getState().byThreadKey,
          refA,
        )?.source;
        expect(source).toEqual(pixel);
        expect(
          shouldRenderPreviewMiniPlayer(source ?? null, null, panel().dismissedDeviceSurfaceIds),
        ).toBe(true);
      } else {
        expect(panel().isOpen).toBe(true);
        expect(panel().activeSurfaceId).toBe("device:nucbox:emulator-5580");
      }
    },
  );

  it("keeps floating previews scoped to their thread", () => {
    usePreviewMiniPlayerStore.getState().open(refA, tabA);
    usePreviewMiniPlayerStore.getState().open(refB, tabB);

    expect(
      selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, refA),
    ).toMatchObject({ source: tabA });
    expect(
      selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, refB),
    ).toMatchObject({ source: tabB });
  });

  it("preserves position when switching the floating tab within one thread", () => {
    usePreviewMiniPlayerStore.getState().open(refA, tabA);
    usePreviewMiniPlayerStore.getState().move(refA, "browser:tab-a", { x: 24, y: 48 });
    usePreviewMiniPlayerStore.getState().open(refA, tabB);

    expect(
      selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, refA),
    ).toEqual({
      source: tabB,
      position: { x: 24, y: 48 },
      width: null,
    });
  });

  it("ignores stale drag updates after the floating tab changes", () => {
    usePreviewMiniPlayerStore.getState().open(refA, tabA);
    usePreviewMiniPlayerStore.getState().open(refA, tabB);
    usePreviewMiniPlayerStore.getState().move(refA, "browser:tab-a", { x: 100, y: 100 });

    expect(
      selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, refA),
    ).toEqual({
      source: tabB,
      position: null,
      width: null,
    });
  });

  it("preserves a thread-bound width while switching tabs", () => {
    usePreviewMiniPlayerStore.getState().open(refA, tabA);
    usePreviewMiniPlayerStore.getState().resize(refA, "browser:tab-a", 480);
    usePreviewMiniPlayerStore.getState().open(refA, tabB);

    expect(
      selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, refA),
    ).toMatchObject({ source: tabB, width: 480 });
  });

  it("floats one source per thread, so a device replaces the browser tab", () => {
    usePreviewMiniPlayerStore.getState().open(refA, tabA);
    usePreviewMiniPlayerStore.getState().open(refA, pixel);
    const floating = selectThreadPreviewMiniPlayer(
      usePreviewMiniPlayerStore.getState().byThreadKey,
      refA,
    );

    expect(floating).toMatchObject({ source: pixel });
    expect(
      selectThreadPreviewMiniPlayerTabId(usePreviewMiniPlayerStore.getState().byThreadKey, refA),
    ).toBeNull();
    // The same device under a new label is still the same floating source.
    usePreviewMiniPlayerStore.getState().open(refA, { ...pixel, name: "Renamed" });
    expect(
      selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, refA),
    ).toBe(floating);
  });
});
