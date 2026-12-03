import * as Schema from "effect/Schema";
import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { RuntimeMode } from "./orchestration.ts";

const ScheduledPromptId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

export const ScheduledPrompt = Schema.Struct({
  // Part of the id of every thread the schedule creates.
  id: ScheduledPromptId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  // Sent as written, so it is not trimmed; it must still say something.
  prompt: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(8_000)),
  enabled: Schema.Boolean,
  hour: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 })),
  minute: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 59 })),
  // Weekdays to run on, Sunday = 0. Absent or empty means every day. Duplicates and order are
  // tolerated and normalized where it is read, so a hand-edited list cannot invalidate the
  // whole settings file.
  days: Schema.optionalKey(
    Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }))),
  ),
  // Server-local "YYYY-MM-DD". When present the schedule runs once at this date and its time and
  // `days` is ignored. A past or impossible date is not rejected here, since a one-time entry is
  // past once it has run; the scheduler leaves such an entry out and disables it.
  date: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))),
  // Absent means the project's default permission mode.
  runtimeMode: Schema.optionalKey(RuntimeMode),
});
export type ScheduledPrompt = typeof ScheduledPrompt.Type;

export const MAX_SCHEDULED_PROMPTS = 20;
export const ScheduledPrompts = Schema.Array(ScheduledPrompt).check(
  Schema.isMaxLength(MAX_SCHEDULED_PROMPTS),
);

export const ScheduledPromptOperation = Schema.Union([
  Schema.Struct({ type: Schema.Literal("upsert"), entry: ScheduledPrompt }),
  Schema.Struct({
    type: Schema.Literal("update"),
    id: ScheduledPromptId,
    unset: Schema.optionalKey(Schema.Array(Schema.Literals(["days", "date", "runtimeMode"]))),
    changes: Schema.Struct({
      days: ScheduledPrompt.fields.days,
      date: ScheduledPrompt.fields.date,
      runtimeMode: ScheduledPrompt.fields.runtimeMode,
      title: Schema.optionalKey(ScheduledPrompt.fields.title),
      prompt: Schema.optionalKey(ScheduledPrompt.fields.prompt),
      enabled: Schema.optionalKey(ScheduledPrompt.fields.enabled),
      hour: Schema.optionalKey(ScheduledPrompt.fields.hour),
      minute: Schema.optionalKey(ScheduledPrompt.fields.minute),
    }),
  }),
  Schema.Struct({ type: Schema.Literal("remove"), id: ScheduledPromptId }),
  Schema.Struct({ type: Schema.Literal("removeProject"), projectId: ProjectId }),
]);
export type ScheduledPromptOperation = typeof ScheduledPromptOperation.Type;

export function clearScheduledPromptFields(
  entries: readonly ScheduledPrompt[],
  operation: ScheduledPromptOperation,
): readonly ScheduledPrompt[] {
  if (operation.type !== "update" || !operation.unset?.length) return entries;
  const keys = operation.unset;
  return entries.map((entry) => {
    if (entry.id !== operation.id) return entry;
    const updated = { ...entry };
    for (const key of keys) delete updated[key];
    return updated;
  });
}
