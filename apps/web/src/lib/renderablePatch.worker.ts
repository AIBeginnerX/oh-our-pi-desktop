import { getRenderablePatch } from "./diffRendering";
import type { RenderablePatchRequest } from "./useRenderablePatch";

const workerScope = self;

workerScope.addEventListener("message", ({ data }: MessageEvent<RenderablePatchRequest>) => {
  const { patch, cacheScope, compactPartialHunkOffsets } = data;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Reply to the dedicated worker owner.
  workerScope.postMessage(getRenderablePatch(patch, cacheScope, { compactPartialHunkOffsets }));
});
