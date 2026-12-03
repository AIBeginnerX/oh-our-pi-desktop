// @effect-diagnostics globalDate:off
import type { ScheduledPrompt } from "@t3tools/contracts";

export const SCHEDULED_PROMPT_LATE_LIMIT_MS = 60 * 60 * 1000;

type ScheduledPromptTiming = Pick<ScheduledPrompt, "hour" | "minute" | "days" | "date">;

/** The chosen weekdays as a set, or `undefined` for every day (absent or empty list). */
export function scheduledPromptDays(
  entry: Pick<ScheduledPrompt, "days">,
): ReadonlySet<number> | undefined {
  return entry.days && entry.days.length > 0 ? new Set(entry.days) : undefined;
}

/** The moment a one-time entry runs, or `undefined` for a repeating entry or an impossible date. */
export function scheduledPromptOnceAt(
  entry: Pick<ScheduledPrompt, "hour" | "minute" | "date">,
): number | undefined {
  if (entry.date === undefined) return undefined;
  const [year = 0, month = 0, day = 0] = entry.date.split("-").map(Number);
  const at = new Date(year, month - 1, day, entry.hour, entry.minute);
  // Feb 31 and the like roll into the next month; that is not the date the user chose.
  return at.getMonth() === month - 1 && at.getDate() === day ? at.getTime() : undefined;
}

/**
 * The next run strictly after `nowMillis`. `undefined` means it never runs again, which is a
 * one-time entry whose moment has passed (or whose date does not exist).
 */
export function nextScheduledPromptAt(
  nowMillis: number,
  entry: ScheduledPromptTiming,
): number | undefined {
  if (entry.date !== undefined) {
    const at = scheduledPromptOnceAt(entry);
    return at !== undefined && at > nowMillis ? at : undefined;
  }
  const days = scheduledPromptDays(entry);
  const now = new Date(nowMillis);
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();
  for (let offset = 0; offset <= 7; offset += 1) {
    const at = new Date(year, month, day + offset, entry.hour, entry.minute);
    if (at.getTime() > nowMillis && (days === undefined || days.has(at.getDay()))) {
      return at.getTime();
    }
  }
  return undefined;
}

/**
 * The local date and time of one run, such as "2026-11-16T09:15". It names the run's thread and
 * commands, so the same time on the same day runs once and a time edited later that day runs again.
 */
export function scheduledPromptOccurrence(millis: number): string {
  const date = new Date(millis);
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  const day = `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
