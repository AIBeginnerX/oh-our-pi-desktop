import { act, useLayoutEffect } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { getRenderablePatch, type RenderablePatch } from "./diffRendering";
import { useRenderablePatch, type RenderablePatchRequest } from "./useRenderablePatch";

function patch(path: string, size = 10) {
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -20 +20 @@",
    "-before",
    `+${"x".repeat(size)}`,
  ].join("\n");
}

const scope = "diff-panel:dark";
const smallPatch = patch("small.txt");
const largePatch = patch("large.txt", 1024 * 1024);

class TestWorker extends EventTarget {
  postMessage = vi.fn<(request: RenderablePatchRequest) => void>();
  terminate = vi.fn();

  constructor() {
    super();
    workers.push(this);
  }
}

const workers: TestWorker[] = [];
const commits: ReturnType<typeof useRenderablePatch>[] = [];
let renderer: ReactTestRenderer | undefined;

function show(patchText?: string, cacheScope = scope, compact = true) {
  act(() => {
    // Preserve the hook instance across changes to its inputs.
    const element = <PatchProbe text={patchText} cacheScope={cacheScope} compact={compact} />;
    if (renderer) renderer.update(element);
    else renderer = create(element);
  });
}

function PatchProbe({
  text,
  cacheScope,
  compact,
}: {
  text: string | undefined;
  cacheScope: string;
  compact: boolean;
}) {
  const result = useRenderablePatch(text, cacheScope, compact);
  useLayoutEffect(() => {
    commits.push(result);
  });
  return null;
}

beforeEach(() => {
  workers.length = 0;
  commits.length = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", TestWorker);
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  vi.unstubAllGlobals();
});

it("renders small patches synchronously and skips absent eager input", () => {
  show(smallPatch);
  expect(commits.at(-1)).toEqual({
    renderablePatch: getRenderablePatch(smallPatch, scope, { compactPartialHunkOffsets: true }),
    isParsingPatch: false,
  });
  show();
  expect(commits.at(-1)).toEqual({ renderablePatch: null, isParsingPatch: false });
  expect(workers).toHaveLength(0);
});

it("keeps a large patch pending until the worker returns the same renderable data", async () => {
  show(largePatch);
  expect(commits.at(-1)?.isParsingPatch).toBe(true);
  expect(commits.at(-1)?.renderablePatch).toBeNull();
  const worker = workers[0]!;
  const workerScope = Object.assign(new EventTarget(), {
    postMessage(data: RenderablePatch | null) {
      act(() => worker.dispatchEvent(new MessageEvent("message", { data: structuredClone(data) })));
    },
  });
  vi.stubGlobal("self", workerScope);
  await import("./renderablePatch.worker");
  const request = structuredClone(worker.postMessage.mock.calls[0]![0]);
  workerScope.dispatchEvent(new MessageEvent("message", { data: request }));

  expect(commits.at(-1)).toEqual({
    renderablePatch: getRenderablePatch(largePatch, scope, { compactPartialHunkOffsets: true }),
    isParsingPatch: false,
  });
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it("clears the previous result on input changes and ignores late replies after cancellation", () => {
  show(largePatch);
  const first = workers[0]!;
  const firstResult = getRenderablePatch(largePatch, scope, { compactPartialHunkOffsets: true });
  act(() => first.dispatchEvent(new MessageEvent("message", { data: firstResult })));

  const commitIndex = commits.length;
  show(largePatch, "diff-panel:light", false);
  expect(commits[commitIndex]).toEqual({ renderablePatch: null, isParsingPatch: true });
  const second = workers[1]!;
  show();
  const commitsBeforeLateReply = commits.length;
  act(() => second.dispatchEvent(new MessageEvent("message", { data: firstResult })));
  expect(commits).toHaveLength(commitsBeforeLateReply);
  expect(commits.at(-1)).toEqual({ renderablePatch: null, isParsingPatch: false });
  expect(second.terminate).toHaveBeenCalledOnce();

  show(largePatch);
  const third = workers[2]!;
  act(() => renderer?.unmount());
  renderer = undefined;
  expect(third.terminate).toHaveBeenCalledOnce();
});

it.each(["error", "messageerror"])("falls back on %s", (failure) => {
  show(largePatch);
  const worker = workers[0]!;
  act(() => worker.dispatchEvent(new Event(failure)));
  expect(commits.at(-1)).toEqual({
    renderablePatch: getRenderablePatch(largePatch, scope, { compactPartialHunkOffsets: true }),
    isParsingPatch: false,
  });
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it("falls back when the worker cannot be started", () => {
  vi.stubGlobal("Worker", undefined);
  show(largePatch);
  expect(commits.at(-1)).toEqual({
    renderablePatch: getRenderablePatch(largePatch, scope, { compactPartialHunkOffsets: true }),
    isParsingPatch: false,
  });
});
