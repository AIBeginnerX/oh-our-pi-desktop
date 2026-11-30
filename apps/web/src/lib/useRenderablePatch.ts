import { useEffect, useMemo, useState } from "react";

import { getRenderablePatch, type RenderablePatch } from "./diffRendering";

// Use string length so deciding whether to offload doesn't scan or encode the patch.
const WORKER_PATCH_LENGTH = 1024 * 1024;

export interface RenderablePatchRequest {
  patch: string;
  cacheScope: string;
  compactPartialHunkOffsets: boolean;
}

export function useRenderablePatch(
  patch: string | undefined,
  cacheScope: string,
  compactPartialHunkOffsets: boolean,
) {
  const request = useMemo<RenderablePatchRequest | null>(
    () =>
      patch !== undefined && patch.length >= WORKER_PATCH_LENGTH
        ? { patch, cacheScope, compactPartialHunkOffsets }
        : null,
    [patch, cacheScope, compactPartialHunkOffsets],
  );
  const synchronousPatch = useMemo(
    () => (request ? null : getRenderablePatch(patch, cacheScope, { compactPartialHunkOffsets })),
    [request, patch, cacheScope, compactPartialHunkOffsets],
  );
  const [completed, setCompleted] = useState<{
    request: RenderablePatchRequest;
    patch: RenderablePatch | null;
  } | null>(null);

  // Release the previous payload when the inputs change.
  if (completed && completed.request !== request) setCompleted(null);

  useEffect(() => {
    if (!request) return;

    let worker: Worker | undefined;
    let closed = false;
    const close = () => {
      closed = true;
      worker?.terminate();
      worker = undefined;
    };
    const complete = (patch: RenderablePatch | null) => {
      if (closed) return;
      close();
      setCompleted({ request, patch });
    };
    const fallback = () => {
      if (closed) return;
      complete(
        getRenderablePatch(request.patch, request.cacheScope, {
          compactPartialHunkOffsets: request.compactPartialHunkOffsets,
        }),
      );
    };

    try {
      worker = new Worker(new URL("./renderablePatch.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.addEventListener("message", ({ data }: MessageEvent<RenderablePatch | null>) =>
        complete(data),
      );
      worker.addEventListener("error", fallback);
      worker.addEventListener("messageerror", fallback);
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Worker messages have a dedicated recipient.
      worker.postMessage(request);
    } catch {
      fallback();
    }

    return close;
  }, [request]);

  const current = completed?.request === request ? completed : null;
  return {
    renderablePatch: request ? (current?.patch ?? null) : synchronousPatch,
    isParsingPatch: request !== null && current === null,
  };
}
