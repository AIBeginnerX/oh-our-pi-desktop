import { useEffect, useRef } from "react";

import { reopensWithSettledList } from "./AssistantInboxPanel.logic";

/**
 * Keeps the assistant account list fresh for the inbox panel: one re-read when the panel
 * opens on a result it already held, then slow polling while `watching`.
 */
export function useAccountListRefresh(
  query: {
    dataUpdatedAt: number | null;
    error: string | null;
    isPending: boolean;
    refresh: () => void;
  },
  watching: boolean,
) {
  const { refresh, isPending, dataUpdatedAt, error } = query;

  // A reopened panel is handed the result it had when it closed, so ask again once.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (reopensWithSettledList({ dataUpdatedAt, error, isPending }, Date.now())) refresh();
  }, [refresh, dataUpdatedAt, error, isPending]);

  // The account list is not pushed. Listing it runs every account's connector, so poll it
  // slowly, only while another account has an errand, only while the page is visible, and
  // never while a previous listing is still running.
  useEffect(() => {
    if (!watching || isPending) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 15_000);
    return () => clearInterval(timer);
  }, [watching, isPending, refresh]);
}
