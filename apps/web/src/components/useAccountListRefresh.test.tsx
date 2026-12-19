import { act, createElement, StrictMode } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useAccountListRefresh } from "./useAccountListRefresh";

type Query = Parameters<typeof useAccountListRefresh>[0];
interface Props {
  query: Omit<Query, "refresh">;
  watching: boolean;
}

const refresh = vi.fn();
let renderer: ReactTestRenderer | undefined;

const fresh: Props["query"] = { dataUpdatedAt: null, error: null, isPending: true };
const NOW = 1_000_000;
// A list read a minute ago, as a panel closed for a while is handed.
const settled: Props["query"] = { dataUpdatedAt: NOW - 60_000, error: null, isPending: false };
// A list read just before the panel mounted, as a page reload hands it.
const justRead: Props["query"] = { ...settled, dataUpdatedAt: NOW - 300 };
// Nothing held and nothing running, so the reopen refresh stays out of the polling counts.
const idle: Props["query"] = { dataUpdatedAt: null, error: null, isPending: false };

function Probe({ query, watching }: Props) {
  useAccountListRefresh({ ...query, refresh }, watching);
  return null;
}

function mount(props: Props) {
  renderer = create(createElement(StrictMode, null, createElement(Probe, props)));
}

function update(props: Props) {
  act(() => renderer?.update(createElement(StrictMode, null, createElement(Probe, props))));
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  refresh.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The node test environment has no DOM; the hook reads only visibility.
  vi.stubGlobal("document", { visibilityState: "visible" });
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("account list reopen refresh", () => {
  it("does not refresh a first open that has nothing yet", () => {
    act(() => mount({ query: fresh, watching: false }));
    expect(refresh).toHaveBeenCalledTimes(0);
  });

  it("refreshes once when opened on a held list, even in StrictMode", () => {
    act(() => mount({ query: settled, watching: false }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("waits for a list that landed just before the panel mounted to age, then refreshes once", () => {
    act(() => mount({ query: justRead, watching: false }));
    advance(4_699);
    expect(refresh).toHaveBeenCalledTimes(0);
    advance(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    advance(60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("drops the delayed refresh when another read starts first", () => {
    act(() => mount({ query: justRead, watching: false }));
    update({ query: { ...justRead, isPending: true }, watching: false });
    advance(10_000);
    update({ query: { ...settled, dataUpdatedAt: NOW + 10_000 }, watching: false });
    advance(60_000);
    expect(refresh).toHaveBeenCalledTimes(0);
  });

  it("drops the delayed refresh after unmount", () => {
    act(() => mount({ query: justRead, watching: false }));
    act(() => renderer?.unmount());
    advance(60_000);
    expect(refresh).toHaveBeenCalledTimes(0);
  });

  it("refreshes once when opened on a held failure", () => {
    act(() =>
      mount({ query: { dataUpdatedAt: null, error: "x", isPending: false }, watching: false }),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refresh when opened while a read is in flight, nor when it settles", () => {
    act(() => mount({ query: { ...settled, isPending: true }, watching: false }));
    expect(refresh).toHaveBeenCalledTimes(0);
    update({ query: settled, watching: false });
    expect(refresh).toHaveBeenCalledTimes(0);
  });
});

describe("account list polling", () => {
  it("refreshes once per 15 seconds while watching", () => {
    act(() => mount({ query: fresh, watching: true }));
    update({ query: idle, watching: true });
    refresh.mockClear();
    advance(14_999);
    expect(refresh).toHaveBeenCalledTimes(0);
    advance(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    advance(30_000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("does not refresh while the page is hidden", () => {
    vi.stubGlobal("document", { visibilityState: "hidden" });
    act(() => mount({ query: fresh, watching: true }));
    update({ query: idle, watching: true });
    advance(60_000);
    expect(refresh).toHaveBeenCalledTimes(0);
  });

  it("waits out a running read and resumes once it settles", () => {
    act(() => mount({ query: fresh, watching: true }));
    advance(60_000);
    expect(refresh).toHaveBeenCalledTimes(0);
    update({ query: idle, watching: true });
    advance(15_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refresh when not watching", () => {
    act(() => mount({ query: idle, watching: false }));
    advance(60_000);
    expect(refresh).toHaveBeenCalledTimes(0);
  });

  it("stops refreshing once watching ends", () => {
    act(() => mount({ query: idle, watching: true }));
    advance(15_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    update({ query: idle, watching: false });
    advance(60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stops refreshing after unmount", () => {
    act(() => mount({ query: idle, watching: true }));
    act(() => renderer?.unmount());
    advance(60_000);
    expect(refresh).toHaveBeenCalledTimes(0);
  });
});
