/**
 * Whether a subscription has room for work nobody is waiting on. A mission runs unattended, so it
 * leaves the rest of the quota to the person, and it takes a balance it cannot read as none.
 */
import type { ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import { windowAppliesToModel, wordsOf } from "@t3tools/shared/limitResume";

/** A mission starts nothing on a window with this much or more used. */
const USED_PERCENT_LIMIT = 80;
/** Providers are checked every five minutes while someone looks; a few missed checks are fine. */
const READING_MAX_AGE_MS = 30 * 60_000;

/** Whether a window limits only some models and this is one of them; false for the account's own. */
export const windowNamesModel = (window: ServerProviderUsageWindow, model: string): boolean =>
  window.modelFamilies !== undefined && windowAppliesToModel(window, new Set(wordsOf(model)));

/** Whether the usage reading is too old to act on, or there is none. */
export function isUsageStale(provider: ServerProvider | undefined, now: number): boolean {
  const checkedAt = provider?.usageLimits?.checkedAt;
  return checkedAt === undefined || now - Date.parse(checkedAt) > READING_MAX_AGE_MS;
}

/** Whether every window that limits `model` is known and has more than the reserve left. */
export function hasHeadroom(
  provider: ServerProvider | undefined,
  model: string,
  now: number,
): boolean {
  const usage = provider?.usageLimits;
  if (usage === undefined || usage.unavailable !== undefined || isUsageStale(provider, now))
    return false;
  const words = new Set(wordsOf(model));
  const windows = usage.windows.filter((window) => windowAppliesToModel(window, words));
  return (
    windows.length > 0 &&
    windows.every(
      (window) =>
        window.usedPercent < USED_PERCENT_LIMIT ||
        // The window has started over since it was read.
        (window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now),
    )
  );
}
