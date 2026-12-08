import type { AssistantInboxEntry, AssistantInboxUpdate } from "@t3tools/contracts";

export type InboxState = AssistantInboxUpdate & { readonly snapshot: AssistantInboxUpdate };

function mergeEntries(
  older: readonly AssistantInboxEntry[],
  newer: readonly AssistantInboxEntry[],
) {
  const entries = new Map(older.map((entry) => [entry.n, entry]));
  for (const entry of newer) entries.set(entry.n, entry);
  return [...entries.values()].sort((left, right) => left.n - right.n);
}

export function applyInboxUpdate(
  current: InboxState | null,
  update: AssistantInboxUpdate,
): InboxState | null {
  if (update.type === "snapshot") return { ...update, snapshot: update };
  if (!current || update.nextAfter < current.nextAfter) return current;
  return {
    ...current,
    ...update,
    error: update.error,
    entries: update.entries.length
      ? mergeEntries(current.entries, update.entries)
      : current.entries,
  };
}

export function mergeOlderInboxPage(
  current: AssistantInboxUpdate,
  page: AssistantInboxUpdate,
): AssistantInboxUpdate {
  const { olderBefore: _before, ...latest } = current;
  return {
    ...latest,
    entries: mergeEntries(page.entries, current.entries),
    ...(page.olderBefore === undefined ? {} : { olderBefore: page.olderBefore }),
  };
}
