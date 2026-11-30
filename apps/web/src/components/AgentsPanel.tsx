/**
 * Agents right-panel surface: the fleet view over the native subagent fold.
 * The chat carries one expandable row per spawn batch and links here.
 *
 * Visualization rules (from live-test feedback):
 * - Spawn order is stable. Activity and completion update rows in place.
 * - Agent rows reserve three fixed lines for identity, activity, and metrics;
 *   changing data must never change their height.
 * - Workflow expansion is presentation state. A live run stays expanded when
 *   it settles; older collapsed runs can still be opened at run granularity.
 * - Role and work rows share status marks. Only live rows move their activity light.
 */
import { useAtomValue } from "@effect/atom-react";
import type {
  AgentPanelModel,
  AgentPanelWorkflowGroup,
  RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  formatSubagentModelLabel,
  formatSubagentTokenCount,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  agentFlow,
  LEAD_AGENT_ID,
  type AgentFlowBox,
  type AgentFlowEntry,
  type AgentFlowState,
} from "@t3tools/client-runtime/agent-flow";
import type { EnvironmentId, OrchestrationThreadActivity, ThreadId } from "@t3tools/contracts";
import { Bot, Braces, Check, ChevronDown, ChevronRight, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useT } from "~/i18n";
import { cn } from "~/lib/utils";
import { orchestrationEnvironment } from "~/state/orchestration";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Button } from "~/components/ui/button";
import { doingText, modelText, toolSummaryText, type Translate } from "./workflows/workflowText";

/** Settled agents listed before "Show all"; agents still working always show. */
const ROSTER_LIMIT = 6;
const DETAILS_LIMIT = 5;

/** The newest `limit` items in their original order, plus any item that is still live. */
function newestOrLive<T>(
  items: ReadonlyArray<T>,
  limit: number,
  isLive: (item: T) => boolean,
): T[] {
  const cutoff = items.length - limit;
  return items.filter((item, index) => index >= cutoff || isLive(item));
}

function ShowAllToggle(props: {
  total: number;
  shown: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const t = useT();
  if (props.total <= props.shown && !props.expanded) return null;
  return (
    <Button size="xs" variant="ghost-muted" className="self-start" onClick={props.onToggle}>
      {props.expanded ? t("Show fewer") : t("Show all ({count})", { count: props.total })}
    </Button>
  );
}

/**
 * In-flight states all present as Working (one steady state, per the
 * monitoring-pill design: detail belongs in the activity sub-line, and a
 * stalled/waiting/queued subagent is still the fleet doing its job, not a
 * user problem). Only settled states differentiate.
 */
const STATUS_VISUALS: Record<RuntimeSubagent["status"], { dotClass: string; label: string }> = {
  pending: { dotClass: "bg-info", label: "Working" },
  running: { dotClass: "bg-info", label: "Working" },
  waiting: { dotClass: "bg-info", label: "Working" },
  // Idle reads as settled (muted, not sky): a resting Codex child looks done
  // unless resumed — live-test: sky idle dots read as stuck in-progress.
  idle: { dotClass: "bg-muted-foreground/50", label: "Idle · resumable" },
  completed: { dotClass: "bg-success", label: "Completed" },
  failed: { dotClass: "bg-destructive", label: "Failed" },
  cancelled: { dotClass: "bg-muted-foreground/60", label: "Stopped" },
  interrupted: { dotClass: "bg-muted-foreground/60", label: "Stopped" },
};

function StatusDot({ status }: { status: RuntimeSubagent["status"] }) {
  return (
    <span
      aria-hidden
      className={cn("size-1.5 shrink-0 rounded-full", STATUS_VISUALS[status].dotClass)}
    />
  );
}

function formatElapsedSeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) {
    return `${seconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours === 0) {
    return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  }
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function elapsedBetween(startedAt: string, endIso: string | null): string {
  const start = Date.parse(startedAt);
  const end = endIso ? Date.parse(endIso) : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end)) {
    return "";
  }
  return formatElapsedSeconds((end - start) / 1000);
}

/**
 * Elapsed time for the current activation. Live agents self-tick via DOM
 * writes (zero React commits per tick); settled agents freeze at completedAt.
 */
function AgentElapsed({ agent }: { agent: RuntimeSubagent }) {
  return (
    <LiveElapsed
      startedAt={agent.startedAt}
      completedAt={agent.completedAt}
      live={agent.status === "running" || agent.status === "waiting"}
    />
  );
}

/** Elapsed time that ticks by DOM writes while live and freezes at completedAt once settled. */
function LiveElapsed({
  startedAt,
  completedAt,
  live,
}: {
  startedAt: string | null;
  completedAt: string | null;
  live: boolean;
}) {
  const textRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!live || !startedAt) {
      return;
    }
    const update = () => {
      if (textRef.current) {
        textRef.current.textContent = elapsedBetween(startedAt, null);
      }
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [live, startedAt]);

  if (!startedAt) {
    return null;
  }
  return (
    <span ref={textRef} className="tabular-nums">
      {elapsedBetween(startedAt, live ? null : completedAt)}
    </span>
  );
}

/**
 * Status-dependent activity line. Live rows lead with what is happening now;
 * settled rows lead with the outcome. Errors are the only inline previews on
 * failed rows because they explain a red row at a glance.
 */
function agentActivityText(agent: RuntimeSubagent): string | null {
  const live =
    agent.status === "running" || agent.status === "pending" || agent.status === "waiting";
  if (live) {
    return (
      agent.progress ??
      (agent.lastToolName ? `▸ ${agent.lastToolName}` : null) ??
      agent.result ??
      agent.error
    );
  }
  return (
    agent.error ??
    agent.result ??
    agent.progress ??
    (agent.lastToolName ? `▸ ${agent.lastToolName}` : null)
  );
}

/** Flat, non-interactive agent status line. No unfold. */
function AgentRow({ agent }: { agent: RuntimeSubagent }) {
  const visuals = STATUS_VISUALS[agent.status];
  const statusLabel =
    agent.kind === "subagent_batch" && agent.status === "idle" ? "Idle" : visuals.label;
  const activity = agentActivityText(agent);
  const modelLabel = formatSubagentModelLabel(agent.model, agent.effort);
  const role =
    agent.role?.trim().toLocaleLowerCase() === agent.title.trim().toLocaleLowerCase()
      ? null
      : agent.role;
  const metadata = [
    modelLabel,
    agent.usage ? `${formatSubagentTokenCount(agent.usage.totalTokens)} tok` : "— tok",
    agent.usage?.toolUses !== undefined ? `${agent.usage.toolUses} tools` : null,
    agent.activationCount > 1 ? `run ${agent.activationCount}` : null,
  ].filter((value): value is string => value !== null);

  return (
    <div className="grid h-[3.875rem] grid-cols-[0.375rem_minmax(0,1fr)_auto] grid-rows-[1.25rem_1.125rem_1rem] items-center gap-x-2 rounded-md px-1.5 py-1">
      <span className="col-start-1 row-start-1 flex items-center">
        <StatusDot status={agent.status} />
      </span>
      <span className="col-start-2 row-start-1 flex min-w-0 items-baseline gap-2">
        <span className="min-w-0 truncate text-sm font-medium">{agent.title}</span>
        {role ? (
          <span className="max-w-28 shrink-0 truncate rounded-sm border border-border/60 px-1 font-mono text-3xs text-muted-foreground">
            {role}
          </span>
        ) : null}
      </span>
      <span className="col-start-3 row-start-1 min-w-14 text-right font-mono text-2xs text-muted-foreground/80">
        <span className="inline-flex items-center gap-1">
          <AgentElapsed agent={agent} />
          {agent.status === "completed" ? (
            <Check aria-hidden className="size-3 text-success" />
          ) : null}
        </span>
      </span>
      <span
        className={cn(
          "col-start-2 col-end-4 row-start-2 block truncate text-xs",
          agent.status === "failed" ? "text-destructive-foreground" : "text-muted-foreground",
        )}
      >
        {activity ?? statusLabel}
      </span>
      <span className="col-start-2 col-end-4 row-start-3 truncate font-mono text-2xs tabular-nums text-muted-foreground/70">
        {metadata.join(" · ")}
      </span>
      <span className="sr-only">{statusLabel}</span>
    </div>
  );
}

function workflowIsLive(group: AgentPanelWorkflowGroup): boolean {
  const status = group.workflow.status;
  return (
    status !== "completed" &&
    status !== "failed" &&
    status !== "cancelled" &&
    status !== "interrupted"
  );
}

function workflowMembers(group: AgentPanelWorkflowGroup): ReadonlyArray<RuntimeSubagent> {
  return [...group.phases.flatMap((phase) => phase.members), ...group.unphasedMembers];
}

/**
 * Phase rail: the run's shape at a glance. One segment per phase in order,
 * separated by chevrons; each segment shows title + one dot per member.
 * The whole arc (done → live → pending) is visible without scrolling the
 * member list.
 */
function PhaseRail({ group }: { group: AgentPanelWorkflowGroup }) {
  if (group.phases.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-1 px-1.5 pb-1 pt-1.5">
      {group.phases.map((phase, index) => (
        <div key={phase.index} className="flex items-center gap-1">
          {index > 0 ? (
            <ChevronRight aria-hidden className="size-3 text-muted-foreground/40" />
          ) : null}
          <div
            className={cn(
              "flex items-center gap-1 rounded-sm border px-1.5 py-0.5",
              phase.state === "running"
                ? "border-info/40"
                : phase.state === "done"
                  ? "border-success/30"
                  : "border-border/50",
            )}
          >
            <span
              className={cn(
                "font-mono text-3xs",
                phase.state === "running"
                  ? "text-info-foreground"
                  : phase.state === "done"
                    ? "text-success-foreground"
                    : "text-muted-foreground/70",
              )}
            >
              {phase.state === "done" ? "✓ " : ""}
              {phase.title}
            </span>
            <span className="flex items-center gap-0.5">
              {phase.members.length === 0 ? (
                <span className="font-mono text-3xs text-muted-foreground/50">–</span>
              ) : (
                phase.members.map((member) => <StatusDot key={member.id} status={member.status} />)
              )}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Read-only workflow script viewer, fetched through the contained
 * getWorkflowScript RPC (never a raw filesystem read from the client).
 */
function WorkflowScriptView({
  environmentId,
  threadId,
  scriptPath,
  onClose,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  scriptPath: string;
  onClose: () => void;
}) {
  const result = useAtomValue(
    orchestrationEnvironment.workflowScript({ environmentId, input: { threadId, scriptPath } }),
  );
  return (
    <div className="mx-1.5 mb-1 rounded-md border border-border/60 bg-background/60">
      <div className="flex items-center gap-2 border-b border-border/50 px-2 py-1">
        <Braces aria-hidden className="size-3 text-muted-foreground" />
        <span className="truncate font-mono text-3xs text-muted-foreground">
          {scriptPath.split("/").at(-1)}
        </span>
        <Button
          size="icon-micro"
          variant="ghost-muted"
          onClick={onClose}
          aria-label="Close script"
          className="ml-auto"
        >
          <X aria-hidden className="size-3" />
        </Button>
      </div>
      <div className="max-h-72 overflow-auto p-2">
        {result._tag === "Success" ? (
          <pre className="whitespace-pre-wrap break-words font-mono text-2xs leading-relaxed text-foreground/90">
            {result.value.contents}
            {result.value.truncated ? "\n… (truncated)" : ""}
          </pre>
        ) : result._tag === "Failure" ? (
          <p className="text-xs text-destructive-foreground">Could not load the script.</p>
        ) : (
          <p className="text-xs text-muted-foreground">Loading…</p>
        )}
      </div>
    </div>
  );
}

/**
 * Collapsible phase section. A phase opens when it becomes active, then keeps
 * that shape as it settles so completion never yanks rows out from under the
 * user. Manual toggles stick until a later activation begins.
 */
function PhaseSection({
  phase,
  defaultOpen = false,
}: {
  phase: AgentPanelWorkflowGroup["phases"][number];
  defaultOpen?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(defaultOpen || phase.state === "running");
  const previousState = useRef(phase.state);
  const failed = phase.members.filter((member) => member.status === "failed").length;
  const done = phase.settledCount - failed;

  useEffect(() => {
    if (previousState.current !== "running" && phase.state === "running") {
      setOpen(true);
    }
    previousState.current = phase.state;
  }, [phase.state]);

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={cn(
          "mt-2 flex w-full items-center gap-1.5 rounded-sm px-1.5 text-left text-3xs font-medium uppercase tracking-wider hover:bg-accent/40",
          phase.state === "done"
            ? "text-success-foreground"
            : phase.state === "running"
              ? "text-info-foreground"
              : "text-muted-foreground/70",
        )}
      >
        {open ? (
          <ChevronDown aria-hidden className="size-3 shrink-0" />
        ) : (
          <ChevronRight aria-hidden className="size-3 shrink-0" />
        )}
        {phase.state === "done" ? <Check aria-hidden className="size-3" /> : null}
        <span>{phase.title}</span>
        <span className="font-normal normal-case text-muted-foreground/70">
          {phase.state === "pending" && phase.members.length === 0
            ? "pending"
            : [
                phase.state === "done" ? null : t("{count} active", { count: phase.activeCount }),
                t("{count} done", { count: done }),
              ]
                .filter(Boolean)
                .join(" · ")}
        </span>
        {failed > 0 ? (
          <span className="font-normal normal-case text-destructive-foreground">
            {t("{count} failed", { count: failed })}
          </span>
        ) : null}
        {!open && phase.members.length > 0 ? (
          <span className="ml-auto flex items-center gap-0.5">
            {phase.members.map((member) => (
              <StatusDot key={member.id} status={member.status} />
            ))}
          </span>
        ) : null}
      </button>
      {open ? phase.members.map((member) => <AgentRow key={member.id} agent={member} />) : null}
    </div>
  );
}

/** Expanded workflow: phase rail + full phase tree. */
function ExpandedWorkflowSection({
  group,
  environmentId,
  threadId,
  onCollapse,
}: {
  group: AgentPanelWorkflowGroup;
  environmentId: EnvironmentId | null;
  threadId: ThreadId | null;
  onCollapse: () => void;
}) {
  const t = useT();
  const [scriptOpen, setScriptOpen] = useState(false);
  const members = workflowMembers(group);
  const settled = members.filter(
    (member) =>
      member.status === "completed" ||
      member.status === "failed" ||
      member.status === "cancelled" ||
      member.status === "interrupted",
  ).length;
  const failedMembers = members.filter((member) => member.status === "failed").length;
  const scriptPath = group.workflow.runHandles?.scriptPath;
  const canShowScript = scriptPath !== undefined && environmentId !== null && threadId !== null;
  return (
    <section className="rounded-lg border border-border/50 bg-card/30 p-1.5">
      <div className="flex items-center gap-2 px-1.5 pt-0.5 text-3xs font-medium uppercase tracking-wider text-muted-foreground">
        <StatusDot status={group.workflow.status} />
        <span className="min-w-0 truncate">
          {group.workflow.workflowName ?? group.workflow.title}
        </span>
        {canShowScript ? (
          <button
            type="button"
            onClick={() => setScriptOpen((value) => !value)}
            className={cn(
              "rounded-sm border border-border/60 px-1 font-mono normal-case hover:text-foreground",
              scriptOpen && "text-foreground",
            )}
            aria-expanded={scriptOpen}
          >
            {"{}"} script
          </button>
        ) : null}
        <span className="ml-auto font-mono normal-case text-muted-foreground/80">
          {settled}/{members.length} settled
          {failedMembers > 0 ? (
            <span className="text-destructive-foreground">
              {" · "}
              {t("{count} failed", { count: failedMembers })}
            </span>
          ) : null}
        </span>
        <Button
          size="icon-micro"
          variant="ghost-muted"
          onClick={onCollapse}
          aria-label="Collapse workflow"
        >
          <ChevronDown aria-hidden className="size-3" />
        </Button>
      </div>
      <PhaseRail group={group} />
      {scriptOpen && canShowScript ? (
        <WorkflowScriptView
          environmentId={environmentId}
          threadId={threadId}
          scriptPath={scriptPath}
          onClose={() => setScriptOpen(false)}
        />
      ) : null}
      {group.phases.map((phase) => (
        <PhaseSection key={phase.index} phase={phase} defaultOpen={!workflowIsLive(group)} />
      ))}
      {group.unphasedMembers.map((member) => (
        <AgentRow key={member.id} agent={member} />
      ))}
      {group.phases.length === 0 && group.unphasedMembers.length === 0 ? (
        <AgentRow agent={group.workflow} />
      ) : null}
    </section>
  );
}

/**
 * Collapsed workflow: one summary line. The parent owns expansion so a live
 * workflow keeps its shape when it settles.
 */
function CollapsedWorkflowSection({
  group,
  onExpand,
}: {
  group: AgentPanelWorkflowGroup;
  onExpand: () => void;
}) {
  const members = workflowMembers(group);
  const failed = members.filter((member) => member.status === "failed").length;
  // Coordinator usage may already aggregate members (panel-footer rule):
  // count it only when there are no member rows to sum.
  const totalTokens = members.reduce(
    (sum, member) => sum + (member.usage?.totalTokens ?? 0),
    members.length === 0 ? (group.workflow.usage?.totalTokens ?? 0) : 0,
  );
  const elapsed =
    group.workflow.startedAt && group.workflow.completedAt
      ? elapsedBetween(group.workflow.startedAt, group.workflow.completedAt)
      : null;
  return (
    <section>
      <button
        type="button"
        onClick={onExpand}
        className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-accent/40"
        aria-expanded={false}
      >
        <StatusDot status={failed > 0 ? "failed" : group.workflow.status} />
        <span className="truncate text-sm">
          {group.workflow.workflowName ?? group.workflow.title}
        </span>
        <span className="ml-auto flex items-center gap-1.5 font-mono text-2xs text-muted-foreground/80">
          {failed > 0 ? <span className="text-destructive-foreground">{failed} failed</span> : null}
          <span>{members.length} agents</span>
          <span className="tabular-nums">· {formatSubagentTokenCount(totalTokens)} tok</span>
          {elapsed ? <span className="tabular-nums">· {elapsed}</span> : null}
          <ChevronRight aria-hidden className="size-3" />
        </span>
      </button>
    </section>
  );
}

/** A workflow's open state is presentation state, not a status derivative. */
function WorkflowSection({
  group,
  environmentId,
  threadId,
}: {
  group: AgentPanelWorkflowGroup;
  environmentId: EnvironmentId | null;
  threadId: ThreadId | null;
}) {
  const [open, setOpen] = useState(() => workflowIsLive(group));
  return open ? (
    <ExpandedWorkflowSection
      group={group}
      environmentId={environmentId}
      threadId={threadId}
      onCollapse={() => setOpen(false)}
    />
  ) : (
    <CollapsedWorkflowSection group={group} onExpand={() => setOpen(true)} />
  );
}

const FLOW_STATE: Record<AgentFlowState, { boxClass: string; label: string }> = {
  working: { boxClass: "text-info", label: "Working" },
  thinking: { boxClass: "text-info", label: "Thinking" },
  waiting: { boxClass: "text-warning", label: "Waiting" },
  done: { boxClass: "text-success", label: "Done" },
  failed: { boxClass: "text-destructive", label: "Failed" },
  stopped: {
    boxClass: "text-muted-foreground/60",
    label: "Stopped",
  },
};
const FALLBACK_AGENT_COLOR = "var(--muted-foreground)";

function isLive(state: AgentFlowState): boolean {
  return state === "working" || state === "thinking";
}

function LiveWorkLight({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-x-0 bottom-0 h-1 overflow-hidden"
    >
      <span
        className="block h-0.5 w-1/3 rounded-full bg-linear-to-r from-transparent via-current to-transparent shadow-xs shadow-current motion-safe:wf-task-underline"
        style={{ color: color === FALLBACK_AGENT_COLOR ? "var(--info)" : color }}
      />
    </span>
  );
}

/**
 * The roster's summary line. The lead says what it is doing and has done in plain words; the
 * others keep the summary the flow built.
 */
function rosterSummary(agent: AgentFlowEntry, t: Translate): string {
  if (agent.kind !== "lead") return agent.summary;
  const tools = toolSummaryText(agent.tools ?? [], t);
  if (agent.doing !== undefined)
    return [doingText(agent.doing, t), tools].filter(Boolean).join(" · ");
  // Live without a current step: the turn ended but background work, such as a monitor, runs on.
  if (isLive(agent.state)) return [t(agent.summary), tools].filter(Boolean).join(" · ");
  return tools === "" ? agent.summary : [t("Finished the turn"), tools].join(" · ");
}

function AgentRosterRow({
  agent,
  color,
  selected,
  onSelect,
}: {
  agent: AgentFlowEntry;
  color: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const t = useT();
  const visuals = FLOW_STATE[agent.state];
  const model = modelText(agent.model ?? undefined);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        "relative flex w-full flex-col gap-0.5 overflow-hidden rounded-md border border-l-4 border-border/60 bg-card/60 px-2 py-1.5 text-left outline-none transition-colors hover:bg-card focus-visible:ring-2 focus-visible:ring-ring",
        selected && "bg-card ring-1 ring-primary/40",
      )}
      style={{ borderLeftColor: color }}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
          <FlowTaskBox state={agent.state} />
          {isLive(agent.state) ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-[3px] overflow-hidden rounded-xs text-info"
            >
              <span className="block h-full w-1/3 rounded-full bg-current shadow-xs shadow-current motion-safe:wf-task-underline" />
            </span>
          ) : null}
        </span>
        <span className="shrink-0 text-xs font-medium">{agent.name}</span>
        {model ? (
          <span className="min-w-0 truncate text-2xs text-muted-foreground">{model}</span>
        ) : null}
        <span className="ml-auto shrink-0 font-mono text-3xs uppercase tracking-wide text-muted-foreground">
          {visuals.label}
        </span>
      </span>
      {agent.task ? (
        <span className="truncate text-2xs text-foreground/90">{agent.task}</span>
      ) : null}
      <span className="truncate text-2xs text-muted-foreground">
        {rosterSummary(agent, t)}
        {agent.kind !== "lead" && agent.startedAt ? (
          <>
            {" · "}
            <LiveElapsed
              startedAt={agent.startedAt}
              completedAt={agent.completedAt}
              live={isLive(agent.state) || agent.state === "waiting"}
            />
          </>
        ) : null}
      </span>
    </button>
  );
}

/**
 * The step's checkbox: empty while open, a drawn check when done, a cross when failed, a dash
 * when stopped.
 */
function FlowTaskBox({ state }: { state: AgentFlowState }) {
  const mark =
    state === "done"
      ? "M 3.5 7.5 L 6 10 L 10.5 4.5"
      : state === "failed"
        ? "M 5 5 L 9 9 M 9 5 L 5 9"
        : state === "stopped"
          ? "M 4.5 7 L 9.5 7"
          : null;
  return (
    <svg
      aria-hidden
      viewBox="0 0 14 14"
      className={cn(
        "mt-px size-3.5 shrink-0 transition-colors duration-200 motion-reduce:transition-none",
        FLOW_STATE[state].boxClass,
      )}
    >
      <rect
        x={1}
        y={1}
        width={12}
        height={12}
        rx={3.5}
        fill="currentColor"
        fillOpacity={state === "done" ? 0.12 : 0}
        stroke="currentColor"
        strokeWidth={1.4}
      />
      {mark === null ? null : (
        <path
          key={state}
          d={mark}
          pathLength={1}
          strokeDasharray="1 1"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="motion-safe:wf-task-draw"
        />
      )}
    </svg>
  );
}

/** A box's words: what the lead is doing or did by category, or the agent's own task. */
function boxText(box: AgentFlowBox, t: Translate): { title: string; detail: string | null } {
  const tools = toolSummaryText(box.tools ?? [], t);
  if (box.doing !== undefined) return { title: doingText(box.doing, t), detail: tools || null };
  if (tools !== "") return { title: tools, detail: null };
  return { title: box.agentId === LEAD_AGENT_ID ? t(box.title) : box.title, detail: box.detail };
}

/**
 * The latest turn's core work as a checklist in the order it happened. The header count is
 * derived from the rows; done steps go quiet so the live one stands out. Presentation adapted
 * from SmoothUI's ai-task-list (MIT).
 */
function AgentFlowLane({
  boxes,
  colorOf,
  highlighted,
}: {
  boxes: ReadonlyArray<AgentFlowBox>;
  colorOf: (agentId: string) => string;
  highlighted: string | null;
}) {
  const t = useT();
  if (boxes.length === 0) {
    return <p className="px-1 text-2xs text-muted-foreground">No work in this turn yet.</p>;
  }
  const done = boxes.filter((box) => box.state === "done").length;
  return (
    <div className="rounded-lg border border-border/70 bg-card p-2.5">
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <p className="text-xs font-medium">{t("Work")}</p>
        <p className="text-2xs tabular-nums text-muted-foreground">
          {done}/{boxes.length}
        </p>
      </div>
      <ol className="flex flex-col" aria-label="Work flow">
        {boxes.map((box) => {
          const live = isLive(box.state);
          const color = colorOf(box.agentId);
          const dimmed = highlighted !== null && highlighted !== box.agentId;
          const text = boxText(box, t);
          return (
            <li
              key={box.id}
              className={cn(
                "relative flex items-start gap-2 border-l-2 py-1 pl-2 transition-[opacity,translate] duration-200 motion-reduce:transition-none",
                box.state === "done" && "opacity-65 motion-safe:translate-y-px",
                dimmed && "opacity-40",
              )}
              style={{ borderLeftColor: color }}
            >
              <FlowTaskBox state={box.state} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-xs font-medium">{text.title}</span>
                {text.detail ? (
                  <span className="truncate text-2xs text-muted-foreground">{text.detail}</span>
                ) : null}
              </span>
              <span className="shrink-0 text-2xs text-muted-foreground">
                {FLOW_STATE[box.state].label}
              </span>
              {live ? <LiveWorkLight color={color} /> : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function isSettledAgent(status: RuntimeSubagent["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

/** How the settled agents ended, so a failure never hides inside a "settled" total. */
function settledBreakdown(model: AgentPanelModel) {
  // A workflow with members is a container for them, as in the model's own counts.
  const agents = [
    ...model.workflows.flatMap((group) => {
      const members = workflowMembers(group);
      return members.length > 0 ? members : [group.workflow];
    }),
    ...model.directAgents,
  ];
  const count = (...statuses: ReadonlyArray<RuntimeSubagent["status"]>) =>
    agents.filter((agent) => statuses.includes(agent.status)).length;
  return {
    completed: count("completed"),
    failed: count("failed"),
    stopped: count("cancelled", "interrupted"),
  };
}

export function AgentsPanel({
  model,
  environmentId = null,
  threadId = null,
  activities,
  backgroundLiveness = null,
  activeTurnId = null,
  activeTurnStartedAt = null,
  lead = null,
  accentColors,
}: {
  model: AgentPanelModel;
  environmentId?: EnvironmentId | null;
  threadId?: ThreadId | null;
  /** The thread's activities; with them the panel shows every agent's flow, the lead's included. */
  activities?: ReadonlyArray<OrchestrationThreadActivity>;
  /** The thread's background work after its turn settled; keeps a watched step running. */
  backgroundLiveness?: "working" | "monitoring" | null;
  activeTurnId?: string | null;
  activeTurnStartedAt?: string | null;
  /** The lead's model and provider instance, as the composer selected them. */
  lead?: { readonly model: string | null; readonly instanceId: string | null } | null;
  /** Accent color per provider instance, as chosen in Settings. */
  accentColors?: ReadonlyMap<string, string>;
}) {
  const t = useT();
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [showAllAgents, setShowAllAgents] = useState(false);
  const [showAllDetails, setShowAllDetails] = useState(false);
  const flow = useMemo(
    () =>
      activities === undefined
        ? null
        : agentFlow({
            activities,
            agents: model,
            backgroundLiveness,
            activeTurnId,
            activeTurnStartedAt,
            lead: lead ?? { model: null, instanceId: null },
          }),
    [activities, model, backgroundLiveness, activeTurnId, activeTurnStartedAt, lead],
  );
  const colorOf = useMemo(() => {
    const byAgent = new Map(
      (flow?.agents ?? []).map((agent) => [
        agent.id,
        (agent.instanceId ? accentColors?.get(agent.instanceId) : undefined) ??
          FALLBACK_AGENT_COLOR,
      ]),
    );
    return (agentId: string) => byAgent.get(agentId) ?? FALLBACK_AGENT_COLOR;
  }, [flow, accentColors]);

  // The lead row stays; settled agents beyond the newest few fold behind "Show all".
  const roster = (flow?.agents ?? []).filter(
    (agent, index) =>
      showAllAgents ||
      index <= ROSTER_LIMIT ||
      agent.state === "working" ||
      agent.state === "thinking" ||
      agent.state === "waiting",
  );
  const workflows = showAllDetails
    ? model.workflows
    : newestOrLive(model.workflows, DETAILS_LIMIT, workflowIsLive);
  const directAgents = showAllDetails
    ? model.directAgents
    : newestOrLive(model.directAgents, DETAILS_LIMIT, (agent) => !isSettledAgent(agent.status));
  const detailsTotal = model.workflows.length + model.directAgents.length;
  const breakdown = settledBreakdown(model);
  const hasFlow = flow !== null && (flow.boxes.length > 0 || flow.agents.length > 1);
  if (!model.hasAgents && !hasFlow) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <Bot aria-hidden className="size-6 text-muted-foreground/60" />
        <p className="text-sm font-medium">No agents yet</p>
        <p className="max-w-56 text-xs text-muted-foreground">
          When this thread runs, its agent and any subagents or workflows show up here with live
          status, activity, and token usage.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-3 p-2">
          {flow !== null ? (
            <div className="@container">
              <div className="grid gap-2 @md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <section aria-label="Agents" className="flex flex-col gap-1">
                  {roster.map((agent) => (
                    <AgentRosterRow
                      key={agent.id}
                      agent={agent}
                      color={colorOf(agent.id)}
                      selected={highlighted === agent.id}
                      onSelect={() =>
                        setHighlighted((current) => (current === agent.id ? null : agent.id))
                      }
                    />
                  ))}
                  <ShowAllToggle
                    total={flow.agents.length - 1}
                    shown={roster.length - 1}
                    expanded={showAllAgents}
                    onToggle={() => setShowAllAgents((value) => !value)}
                  />
                </section>
                <section aria-label="Flow" className="min-w-0">
                  <AgentFlowLane boxes={flow.boxes} colorOf={colorOf} highlighted={highlighted} />
                </section>
              </div>
            </div>
          ) : null}
          {model.hasAgents ? (
            <div className="flex flex-col gap-2">
              <div className="px-1.5 text-3xs font-medium uppercase tracking-wider text-muted-foreground">
                Details
              </div>
              {workflows.map((group) => (
                <WorkflowSection
                  key={group.workflow.id}
                  group={group}
                  environmentId={environmentId}
                  threadId={threadId}
                />
              ))}
              {directAgents.length > 0 ? (
                <section>
                  <div className="px-1.5 pt-1 text-3xs font-medium uppercase tracking-wider text-muted-foreground">
                    Direct spawns
                  </div>
                  {directAgents.map((agent) => (
                    <AgentRow key={agent.id} agent={agent} />
                  ))}
                </section>
              ) : null}
              <ShowAllToggle
                total={detailsTotal}
                shown={workflows.length + directAgents.length}
                expanded={showAllDetails}
                onToggle={() => setShowAllDetails((value) => !value)}
              />
            </div>
          ) : null}
        </div>
      </ScrollArea>
      {model.hasAgents ? (
        <footer className="flex items-center justify-between border-t border-border/60 px-3 py-1.5 font-mono text-2xs text-muted-foreground">
          <span className="flex items-center gap-2">
            {model.runningCount + model.waitingCount > 0 ? (
              <span className="text-info-foreground">
                ● {model.runningCount + model.waitingCount} working
              </span>
            ) : null}
            {model.idleCount > 0 ? <span>{model.idleCount} idle</span> : null}
            {breakdown.completed > 0 ? (
              <span>{t("{count} done", { count: breakdown.completed })}</span>
            ) : null}
            {breakdown.failed > 0 ? (
              <span className="text-destructive-foreground">
                {t("{count} failed", { count: breakdown.failed })}
              </span>
            ) : null}
            {breakdown.stopped > 0 ? (
              <span>{t("{count} stopped", { count: breakdown.stopped })}</span>
            ) : null}
          </span>
          <span className="tabular-nums">Σ {formatSubagentTokenCount(model.totalTokens)} tok</span>
        </footer>
      ) : null}
    </div>
  );
}
