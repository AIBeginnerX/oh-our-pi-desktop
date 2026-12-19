import { useEffect, useRef } from "react";

import { reopenRefreshDelay } from "./AssistantInboxPanel.logic";

/**
 * Keeps the assistant account list fresh for the inbox panel: one re-read after the panel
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

  // A reopened panel is handed the result it had when it closed, so ask again once. A read that
  // starts while the panel waits to ask makes the list current, and the wait is dropped.
  const current = useRef(false);
  useEffect(() => {
    if (current.current) return;
    const delay = reopenRefreshDelay({ dataUpdatedAt, error, isPending }, Date.now());
    const ask = () => {
      current.current = true;
      refresh();
    };
    if (delay === null) current.current = true;
    else if (delay === 0) ask();
    else {
      const timer = setTimeout(ask, delay);
      return () => clearTimeout(timer);
    }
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
