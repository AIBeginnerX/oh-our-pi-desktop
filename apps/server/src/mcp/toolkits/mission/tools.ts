import { McpCapabilityUnavailableError, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Tool from "effect/unstable/ai/Tool";
import * as Toolkit from "effect/unstable/ai/Toolkit";

import { MissionError } from "../../../mission/MissionService.ts";
import { MISSION_DEFAULT_HOURS, MISSION_MAX_TASKS } from "../../../mission/missionPolicy.ts";
import { Mission, MissionTask } from "../../../mission/missionRecord.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [McpInvocationContext.McpInvocationContext];

const MissionToolError = Schema.Union([McpCapabilityUnavailableError, MissionError]);

const taskFields = {
  title: TrimmedNonEmptyString.annotate({
    description:
      "What the task changes, in a few words; the subject line of its commit, so follow the repository's commit style.",
  }),
  task: TrimmedNonEmptyString.annotate({
    description:
      "Everything the member needs, written for someone who has not seen this conversation: goal, context, and constraints.",
  }),
  role: Schema.Literals(["worker", "expert"]).annotate({
    description: "worker for well-specified work; expert for hard implementation or debugging.",
  }),
  size: Schema.optional(
    Schema.Literals(["small", "normal"]).annotate({
      description: "small for a mechanical one-file edit; it goes to a cheaper, faster model.",
    }),
  ),
  writeScope: Schema.Array(TrimmedNonEmptyString).annotate({
    description:
      'Repo-relative files or directories the task may change; end a directory with "/". Tasks whose scopes overlap run one after the other, in the order given, and the later one starts from the earlier one\'s result. Keep scopes narrow, so tasks can run side by side.',
  }),
  verify: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "One shell command that proves this task, run from the repository root on the combined result; it must fail while the task is not done.",
    }),
  ),
  doneWhen: Schema.optional(
    TrimmedNonEmptyString.annotate({ description: "What must be true for the task to be done." }),
  ),
};

const Hours = Schema.optional(
  Schema.Number.check(Schema.isBetween({ minimum: 0.1, maximum: 72 })).annotate({
    description: `How long it may start new tasks; ${MISSION_DEFAULT_HOURS} by default.`,
  }),
);

const MissionSummary = Schema.Struct({
  title: Schema.String,
  status: Mission.fields.status,
  reason: Schema.optional(
    Schema.String.annotate({ description: "Why it is paused, or why nothing starts right now." }),
  ),
  branch: Schema.String,
  deadline: Schema.String,
  replansLeft: Schema.Number,
  pullRequestUrl: Schema.optional(Schema.String),
  counts: Schema.Record(Schema.String, Schema.Number),
  tasks: Schema.Array(
    Schema.Struct({
      taskId: Schema.String,
      title: Schema.String,
      status: MissionTask.fields.status,
      attempts: Schema.Number,
      model: Schema.optional(Schema.String),
      problem: Schema.optional(Schema.String),
      outsideScope: Schema.optional(Schema.Array(Schema.String)),
      replacedBy: Schema.optional(Schema.String),
    }),
  ),
});

const StartTool = Tool.make("mission_start", {
  description: `Works through up to ${MISSION_MAX_TASKS} independent coding tasks with the crew, a few at a time, without you waiting on it. OOP starts the tasks, retries a failed one once, combines each result with what was accepted before, runs the checks on that, and keeps only what passes, one commit per task, on a branch of its own. Before you call this, show the user the goal, the tasks, the checks, and the time limit, and call it only once they have agreed to them. It starts from this chat's last commit, so commit what the tasks need first. It goes on after your turn ends and while this chat is stopped: end your turn, and do not poll. For one or two tasks, or work whose steps depend on what the last one found, use crew_delegate.`,
  parameters: Schema.Struct({
    title: TrimmedNonEmptyString,
    tasks: Schema.Array(Schema.Struct(taskFields)),
    checks: Schema.Array(TrimmedNonEmptyString).annotate({
      description:
        'Shell commands every result must pass, run from the repository root in a separate checkout, in this order, so put the one that installs dependencies first. They must pass on the starting commit. "{files}" becomes the changed files; a command with it is skipped when no file is left to name.',
    }),
    hours: Hours,
  }),
  success: MissionSummary,
  failure: MissionToolError,
  dependencies,
})
  .annotate(Tool.Title, "Start a mission")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

const StatusTool = Tool.make("mission_status", {
  description:
    "Shows this repository's latest mission: its state, and each task with what went wrong. Only a merged task passed the checks. A needs_you task waits for a decision of the user; bring it to them with its problem.",
  success: Schema.Struct({ mission: Schema.NullOr(MissionSummary) }),
  failure: MissionToolError,
  dependencies,
})
  .annotate(Tool.Title, "Show the mission")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const StopTool = Tool.make("mission_stop", {
  description:
    "Stops the mission and its members at once; what was merged stays on its branch. It can be resumed, unless cancel is true: that ends it for good and drops its unfinished work.",
  parameters: Schema.Struct({ cancel: Schema.optional(Schema.Boolean) }),
  success: MissionSummary,
  failure: MissionToolError,
  dependencies,
})
  .annotate(Tool.Title, "Stop the mission")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ResumeTool = Tool.make("mission_resume", {
  description:
    "Goes on with a paused mission, with a new time limit. When it paused itself, first fix the reason and ask the user.",
  parameters: Schema.Struct({ hours: Hours }),
  success: MissionSummary,
  failure: MissionToolError,
  dependencies,
})
  .annotate(Tool.Title, "Resume the mission")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

const ReplanTool = Tool.make("mission_replan", {
  description:
    "Adds tasks to the mission, or replaces ones that failed, need a decision, or have not started. A replacement keeps the count of tries of the task it replaces and gets one more, so change what made it fail. Tell the user what you change. Allowed twice per mission.",
  parameters: Schema.Struct({
    tasks: Schema.Array(
      Schema.Struct({
        ...taskFields,
        replaces: Schema.optional(
          TrimmedNonEmptyString.annotate({ description: "The taskId this one takes over from." }),
        ),
      }),
    ),
  }),
  success: MissionSummary,
  failure: MissionToolError,
  dependencies,
})
  .annotate(Tool.Title, "Change the mission's tasks")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false);

const OpenPrTool = Tool.make("mission_open_pr", {
  description:
    "Pushes the mission's branch and opens one pull request with everything it merged. Only when the user asked for the pull request, and once the mission no longer runs.",
  success: Schema.Struct({ url: Schema.String }),
  failure: MissionToolError,
  dependencies,
})
  .annotate(Tool.Title, "Open the mission's pull request")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true);

export const MissionToolkit = Toolkit.make(
  StartTool,
  StatusTool,
  StopTool,
  ResumeTool,
  ReplanTool,
  OpenPrTool,
);
