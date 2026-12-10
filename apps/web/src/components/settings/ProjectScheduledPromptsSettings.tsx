import { RegistryContext } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  MAX_SCHEDULED_PROMPTS,
  type EnvironmentId,
  type ProjectId,
  type ScheduledPrompt,
  type ScheduledPromptOperation,
} from "@t3tools/contracts";
import { PlusIcon } from "lucide-react";
import { useContext, useId, useRef, useState } from "react";
import { useT } from "../../i18n";
import { randomUUID } from "../../lib/utils";
import { useUiLanguage } from "../../state/menuLanguage";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { Toggle } from "../ui/toggle";
import {
  isScheduledPromptPast,
  scheduledPromptDraftError,
  scheduledPromptSaveOperation,
  scheduledPromptSchedule,
  scheduledPromptWasApplied,
  scheduledPromptWrite,
  withScheduledPromptSchedule,
  type ScheduledPromptRepeat,
  type ScheduledPromptSchedule,
} from "./scopedSettings";
import { SettingsRow, SettingsSection, useSettingsViewOnly } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

function formatTime({ hour, minute }: Pick<ScheduledPrompt, "hour" | "minute">): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

const REPEATS = ["daily", "days", "once"] as const satisfies readonly ScheduledPromptRepeat[];
const WEEK = [0, 1, 2, 3, 4, 5, 6] as const;

// 2024-01-07 was a Sunday, so day 0 is Sunday like `Date.getDay`.
function weekdayName(language: string, day: number): string {
  return new Intl.DateTimeFormat(language, { weekday: "short" }).format(new Date(2024, 0, 7 + day));
}

function dateName(language: string, date: string): string {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  return new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(
    new Date(year, month - 1, day),
  );
}

export function ProjectScheduledPromptsSettings() {
  const t = useT();
  const { scope, targets } = useSettingsScope();
  // The server withholds the prompts from a device that can only view, so the list would read as
  // empty; there is nothing to show or change.
  const viewOnly = useSettingsViewOnly();
  if (viewOnly || (scope.kind !== "project" && scope.kind !== "checkout")) return null;
  const target = targets[0];

  return (
    <SettingsSection id="project-scheduled-prompts" title={t("Scheduled prompts")}>
      {scope.environmentIds.length > 1 ? (
        <SettingsRow title={t("Choose one environment to manage scheduled prompts.")} />
      ) : scope.members.length > 1 ? (
        <SettingsRow title={t("Choose one checkout to manage scheduled prompts.")} />
      ) : target?.projectId ? (
        <ScheduledPromptList
          key={`${target.environmentId}:${target.projectId}`}
          environmentId={target.environmentId}
          projectId={target.projectId}
          entries={target.settings.scheduledPrompts}
          timeZone={target.settings.serverTimeZone}
        />
      ) : (
        <SettingsRow title={t("Connect to this environment to manage scheduled prompts.")} />
      )}
    </SettingsSection>
  );
}

function ScheduledPromptList({
  environmentId,
  projectId,
  entries,
  timeZone,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  entries: readonly ScheduledPrompt[];
  timeZone: string | undefined;
}) {
  const t = useT();
  const language = useUiLanguage();
  const registry = useContext(RegistryContext);
  const updateSettings = useAtomCommand(
    serverEnvironment.updateSettings,
    "scheduled prompts update",
  );
  const [editor, setEditor] = useState<{ entry: ScheduledPrompt; adding: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  async function persist(operation: Exclude<ScheduledPromptOperation, { type: "removeProject" }>) {
    if (savingRef.current) return;
    const current = registry.get(serverEnvironment.configValueAtom(environmentId))?.settings
      .scheduledPrompts;
    const patch = current ? scheduledPromptWrite(current, operation) : null;
    if (!patch) {
      toastManager.add({ type: "error", title: t("Could not save scheduled prompts.") });
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const result = await updateSettings({
        environmentId,
        input: { patch },
      });
      const saved =
        result._tag === "Success"
          ? result.value.scheduledPrompts.find(
              ({ id }) => id === (operation.type === "upsert" ? operation.entry.id : operation.id),
            )
          : undefined;
      const applied = result._tag === "Success" && scheduledPromptWasApplied(saved, operation);
      if (result._tag === "Success" && applied) {
        setEditor(null);
      } else if (result._tag === "Success" && operation.type === "update" && !saved) {
        toastManager.add({ type: "error", title: t("This scheduled prompt no longer exists.") });
      } else if (!isAtomCommandInterrupted(result)) {
        toastManager.add({ type: "error", title: t("Could not save scheduled prompts.") });
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function describeEntry(entry: ScheduledPrompt): string {
    const time = formatTime(entry);
    const schedule = scheduledPromptSchedule(entry);
    const cadence =
      schedule.repeat === "once"
        ? t("Once on {date} at {time}", { date: dateName(language, schedule.date), time })
        : schedule.repeat === "days"
          ? t("{days} at {time}", {
              days: schedule.days.map((day) => weekdayName(language, day)).join(", "),
              time,
            })
          : t("Every day at {time}", { time });
    return [
      cadence,
      entry.runtimeMode ? t(runtimeModeConfig[entry.runtimeMode].label) : null,
      isScheduledPromptPast(entry, Date.now(), timeZone) ? t("Passed") : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  return (
    <>
      <SettingsRow
        title={t("Runs at the environment’s local time while its OOP server is running.")}
        control={
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={saving || entries.length >= MAX_SCHEDULED_PROMPTS}
            onClick={() =>
              setEditor({
                adding: true,
                entry: {
                  id: randomUUID(),
                  projectId,
                  title: "",
                  prompt: "",
                  hour: 9,
                  minute: 0,
                  enabled: true,
                },
              })
            }
          >
            <PlusIcon className="size-3.5" />
            {t("Add scheduled prompt")}
          </Button>
        }
      />
      {entries
        .filter((entry) => entry.projectId === projectId)
        .map((entry) => (
          <SettingsRow
            key={entry.id}
            title={entry.title}
            description={describeEntry(entry)}
            control={
              <div className="flex items-center gap-2">
                <Switch
                  size="sm"
                  aria-label={t("Enable scheduled prompt {title}", { title: entry.title })}
                  checked={entry.enabled}
                  disabled={saving || isScheduledPromptPast(entry, Date.now(), timeZone)}
                  onCheckedChange={(enabled) =>
                    void persist({ type: "update", id: entry.id, changes: { enabled } })
                  }
                />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={saving}
                  onClick={() => setEditor({ entry, adding: false })}
                >
                  {t("Edit")}
                </Button>
              </div>
            }
          />
        ))}
      {editor && (
        <ScheduledPromptEditor
          initial={editor.entry}
          timeZone={timeZone}
          adding={editor.adding}
          saving={saving}
          onClose={() => setEditor(null)}
          onSave={(entry) =>
            void persist(scheduledPromptSaveOperation(editor.entry, entry, editor.adding))
          }
          onDelete={() => void persist({ type: "remove", id: editor.entry.id })}
        />
      )}
    </>
  );
}

function ScheduledPromptEditor({
  initial,
  timeZone,
  adding,
  saving,
  onClose,
  onSave,
  onDelete,
}: {
  initial: ScheduledPrompt;
  timeZone: string | undefined;
  adding: boolean;
  saving: boolean;
  onClose: () => void;
  onSave: (entry: ScheduledPrompt) => void;
  onDelete: () => void;
}) {
  const t = useT();
  const formId = useId();
  const language = useUiLanguage();
  const [draft, setDraft] = useState(initial);
  const [time, setTime] = useState(formatTime(initial));
  const [schedule, setSchedule] = useState(() => scheduledPromptSchedule(initial));
  const [submitted, setSubmitted] = useState(false);

  const next = (): ScheduledPrompt => ({
    ...withScheduledPromptSchedule(draft, schedule),
    title: draft.title.trim(),
    hour: Number(time.slice(0, 2)),
    minute: Number(time.slice(3, 5)),
  });
  const error = time ? scheduledPromptDraftError(next(), schedule, Date.now(), timeZone) : null;
  const update = (changes: Partial<ScheduledPromptSchedule>) =>
    setSchedule({ ...schedule, ...changes });
  const repeatLabels: Record<ScheduledPromptRepeat, string> = {
    daily: t("Every day"),
    days: t("Chosen days"),
    once: t("Once on a date"),
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {adding ? t("Add scheduled prompt") : t("Edit scheduled prompt")}
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              setSubmitted(true);
              if (saving || !draft.title.trim() || !draft.prompt.trim() || error) return;
              onSave(next());
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-title`}>{t("Title")}</Label>
              <Input
                id={`${formId}-title`}
                value={draft.title}
                required
                maxLength={80}
                disabled={saving}
                onChange={(event) => setDraft({ ...draft, title: event.currentTarget.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${formId}-prompt`}>{t("Prompt")}</Label>
              <Textarea
                id={`${formId}-prompt`}
                value={draft.prompt}
                required
                maxLength={8_000}
                rows={6}
                disabled={saving}
                onChange={(event) => setDraft({ ...draft, prompt: event.currentTarget.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t("Repeat")}</Label>
              <Select
                value={schedule.repeat}
                onValueChange={(value) => {
                  const repeat = REPEATS.find((option) => option === value);
                  if (repeat) update({ repeat });
                }}
              >
                <SelectTrigger aria-label={t("Repeat")} disabled={saving}>
                  <SelectValue>{repeatLabels[schedule.repeat]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {REPEATS.map((repeat) => (
                    <SelectItem key={repeat} value={repeat}>
                      {repeatLabels[repeat]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            {schedule.repeat === "days" && (
              <div className="flex flex-wrap gap-1.5">
                {WEEK.map((day) => (
                  <Toggle
                    key={day}
                    variant="outline"
                    size="sm"
                    disabled={saving}
                    pressed={schedule.days.includes(day)}
                    onPressedChange={(pressed) =>
                      update({
                        days: pressed
                          ? [...schedule.days, day]
                          : schedule.days.filter((chosen) => chosen !== day),
                      })
                    }
                  >
                    {weekdayName(language, day)}
                  </Toggle>
                ))}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              {schedule.repeat === "once" && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${formId}-date`}>{t("Date")}</Label>
                  <Input
                    id={`${formId}-date`}
                    type="date"
                    value={schedule.date}
                    min={
                      timeZone
                        ? new Intl.DateTimeFormat("sv-SE", { timeZone }).format(Date.now())
                        : undefined
                    }
                    required
                    disabled={saving}
                    onChange={(event) => update({ date: event.currentTarget.value })}
                  />
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-time`}>{t("Time of day")}</Label>
                <Input
                  id={`${formId}-time`}
                  type="time"
                  value={time}
                  required
                  disabled={saving}
                  onChange={(event) => setTime(event.currentTarget.value)}
                />
              </div>
            </div>
            {submitted && error && (
              <p className="text-2xs text-destructive" role="alert">
                {error === "no-days"
                  ? t("Choose at least one day.")
                  : t("Choose a date and time that has not passed.")}
              </p>
            )}
            <div className="space-y-1.5">
              <Label>{t("Permissions")}</Label>
              <Select
                value={schedule.runtimeMode ?? "default"}
                onValueChange={(value) => {
                  if (value === "default") update({ runtimeMode: null });
                  const runtimeMode = runtimeModeOptions.find((option) => option === value);
                  if (runtimeMode) update({ runtimeMode });
                }}
              >
                <SelectTrigger aria-label={t("Permissions")} disabled={saving}>
                  <SelectValue>
                    {schedule.runtimeMode
                      ? t(runtimeModeConfig[schedule.runtimeMode].label)
                      : t("Project default")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="default">{t("Project default")}</SelectItem>
                  {runtimeModeOptions.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {t(runtimeModeConfig[mode].label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Switch
                id={`${formId}-enabled`}
                size="sm"
                checked={draft.enabled}
                disabled={saving}
                onCheckedChange={(enabled) => setDraft({ ...draft, enabled })}
              />
              <Label htmlFor={`${formId}-enabled`}>{t("Enabled")}</Label>
            </div>
          </form>
        </DialogPanel>
        <DialogFooter>
          {adding ? null : (
            <Button type="button" variant="destructive" disabled={saving} onClick={onDelete}>
              {t("Delete")}
            </Button>
          )}
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={saving || !draft.title.trim() || !draft.prompt.trim() || !time}
          >
            {t("Save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
