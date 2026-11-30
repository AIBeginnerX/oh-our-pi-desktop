/**
 * A failed shell command that is only a query's "no" answer — a grep that found nothing, a false
 * `test`, a `kill -0` probe — reads as a failure in every tool view, though nothing broke.
 * `isQuietCommandExit` decides, conservatively: an item stays a real failure unless the exit code
 * is known to be exactly 1, the output reports no trouble, and the last command is one whose exit
 * 1 only means "no". Pure: it reads the item it is given and nothing else.
 */

interface QuietExitFacts {
  readonly output: string | null;
  readonly command: unknown;
}

const QUIET_PROGRAMS: ReadonlySet<string> = new Set([
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "ack",
  "test",
  "[",
  "[[",
  "pgrep",
  "which",
  "diff",
  "cmp",
]);

const COMMAND_PREFIXES: ReadonlySet<string> = new Set(["sudo", "time", "env"]);

/** Output carrying any of these reports trouble, so an exit 1 beside them is a real failure. */
const ERROR_WORDS: ReadonlyArray<string> = [
  "error",
  "fail",
  "fatal",
  "no such file",
  "not found",
  "denied",
  "traceback",
  "panic",
  "exception",
  "enoent",
  "eacces",
  "cannot",
  "can't",
  "unable",
  "invalid",
  "refused",
  "timeout",
  "timed out",
  "abort",
  "segmentation",
  "killed",
  "blocked",
  "✗",
  "×",
  "no matches found",
  "bad pattern",
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Claude results carry text either as one string or as `{type: "text", text}` blocks. */
function resultText(content: unknown): string | null {
  if (typeof content === "string") return content;
  const blocks = Array.isArray(content) ? content : null;
  if (blocks === null) return null;
  const chunks = blocks.flatMap((blockValue) => {
    const block = asRecord(blockValue);
    const text = block?.type === "text" && typeof block.text === "string" ? block.text : null;
    return text === null ? [] : [text];
  });
  return chunks.length > 0 ? chunks.join("\n") : null;
}

/**
 * The exit facts a payload must state outright: a Codex item's numeric `exitCode`, or a Claude
 * result (or raw output) whose first line is the code. Any other shape (ACP records without a code) proves
 * nothing and stays a real failure.
 */
function quietExitFacts(dataValue: unknown): QuietExitFacts | null {
  const data = asRecord(dataValue);
  if (data === null) return null;
  const item = asRecord(data.item);
  const itemExitCode = typeof item?.exitCode === "number" ? item.exitCode : undefined;
  if (itemExitCode !== undefined) {
    if (itemExitCode !== 1) return null;
    return {
      output: typeof item?.aggregatedOutput === "string" ? item.aggregatedOutput : null,
      command: item?.command,
    };
  }
  // Claude states the code as the first line of its result, under `result` or `rawOutput`.
  const original = resultText(asRecord(data.result)?.content);
  const content = original ?? resultText(asRecord(data.rawOutput)?.content);
  if (content !== null) {
    const newlineAt = content.indexOf("\n");
    const firstLine = (newlineAt === -1 ? content : content.slice(0, newlineAt)).trim();
    if (firstLine !== "Exit code 1") return null;
    const body = newlineAt >= 0 ? content.slice(newlineAt + 1) : "";
    return {
      // A projection can retain just the exit-code heading after dropping diagnostics.
      output: original === null && body.trim() === "" ? null : body,
      command: asRecord(data.input)?.command ?? data.command,
    };
  }
  return null;
}

/** Extract the output following Claude's exit-code header before it is summarized. */
export function exitOneToolOutput(result: unknown): string | null {
  const content = resultText(asRecord(result)?.content);
  if (content === "Exit code 1") return "";
  return content?.startsWith("Exit code 1\n") ? content.slice("Exit code 1\n".length) : null;
}

/** Unwraps a `/bin/zsh -lc '…'` / `bash -lc "…"` wrapper; an unterminated quote leaves it on. */
function unwrapShellWrapper(command: string): string {
  const wrapper = /^(?:(?:[\w.-]+)?\/)*(?:zsh|bash|sh)\s+-l?c\s+(?:'([^']*)'|"([^"]*)")\s*$/.exec(
    command.trim(),
  );
  return wrapper?.[1] ?? wrapper?.[2] ?? command;
}

function stripLeadingAssignments(segment: string): string {
  let current = segment.trim();
  for (;;) {
    const assignment = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)(?:\s+|$)/.exec(current);
    if (assignment === null) return current;
    current = current.slice(assignment[0].length).trim();
    if (current.length === 0) return current;
  }
}

function stripLeadingPrefixes(segment: string): string {
  let current = segment.trim();
  for (;;) {
    const space = current.search(/\s/);
    const first = space === -1 ? current : current.slice(0, space);
    if (!COMMAND_PREFIXES.has(first)) return current;
    current = space === -1 ? "" : current.slice(space + 1).trim();
    if (current.length === 0) return current;
  }
}

function unquote(token: string): string {
  return /^(['"]).*\1$/.test(token) ? token.slice(1, -1) : token;
}

/** Whether a standalone command's exit 1 can only mean "no": a query tool, probe, or quiet git check. */
function isStandaloneQuery(commandValue: unknown, hasOutputEvidence = false): boolean {
  if (typeof commandValue !== "string") return false;
  const script = unwrapShellWrapper(commandValue).trim();
  // A compound script's exit code does not identify the command that returned it.
  const simpleCommand =
    /^(?:[^\s'"\\;&|<>()`$]|[ \t]|'[^']*'|"(?:[^"\\$`]|\$(?=[A-Za-z_])|\$\{[A-Za-z_][A-Za-z0-9_]*\})*")+$/;
  if (!simpleCommand.test(script)) return false;
  const segment = stripLeadingPrefixes(stripLeadingAssignments(script));
  if (segment.trimStart().startsWith("!")) return false;
  const tokens = segment
    .trim()
    .split(/\s+/)
    .map((token) => unquote(token));
  const program = tokens[0]?.replace(/^.*[/\\]/, "").toLowerCase();
  if (program === undefined || program.length === 0) return false;
  // Unquoted bracket arguments may fail during shell expansion, before the query runs.
  // Quoted text cannot open a glob, but still forms part of the same shell word.
  const unquotedArguments = segment
    .replace(/^\S+\s*/, "")
    .replace(/'[^']*'|"[^"]*"/g, (quoted) => (quoted.length > 2 ? "x" : ""));
  // A lone `[` is literal in Bash and zsh; `[abc` can be a zsh parse error.
  // With actual output, diagnostics decide instead of guessing the user's shell.
  if (!hasOutputEvidence && /(?:\S\[[^\]\s]*|\[[^\]\s]+)(?:\s|$)/.test(unquotedArguments))
    return false;
  if (QUIET_PROGRAMS.has(program)) return true;
  switch (program) {
    case "kill":
      return tokens[1] === "-0";
    case "command":
      return tokens[1] === "-v";
    case "type":
      return true;
    case "git":
      if (tokens[1] === "grep") return true;
      return tokens[1] === "diff" && (tokens.includes("--quiet") || tokens.includes("--exit-code"));
    default:
      return false;
  }
}

function hasErrorOutput(text: string): boolean {
  const lower = text.toLowerCase();
  return ERROR_WORDS.some((word) => lower.includes(word));
}

export interface QuietExitCandidate {
  /** The canonical item type; only `command_execution` can be a quiet exit. */
  readonly itemType?: unknown;
  /** The runtime item status; only `failed` items are candidates. */
  readonly status?: unknown;
  /** The tool payload `data`, in its Codex (`item`) or Claude (`result`/`input`) shape. */
  readonly data?: unknown;
}

/**
 * Whether a failed command item is a quiet exit: an intended "no" to show muted as "exit 1"
 * instead of failed. Everything it cannot prove — an unknown or non-1 exit code, error words in
 * the output, a last command that mutates rather than queries — stays a real failure.
 */
export function isQuietCommandExit(candidate: QuietExitCandidate): boolean {
  if (candidate.itemType !== "command_execution" || candidate.status !== "failed") return false;
  const data = asRecord(candidate.data);
  const projected = data?.quietExit;
  const facts = quietExitFacts(candidate.data);
  const rawOutput = asRecord(data?.rawOutput);
  const output = [
    asRecord(data?.item)?.aggregatedOutput,
    resultText(asRecord(data?.result)?.content),
    resultText(rawOutput?.content ?? data?.rawOutput),
    rawOutput?.stdout,
    rawOutput?.stderr,
  ];
  if (output.some((text) => typeof text === "string" && hasErrorOutput(text))) return false;
  // Full exit/output facts can repair an old false verdict. Missing output is not
  // evidence of silence: slimming drops empty output and may have dropped diagnostics.
  const confirmedSilence =
    facts?.output === "" &&
    (asRecord(data?.item)?.aggregatedOutput === "" || data?.result !== undefined);
  if (facts !== null && facts.output !== null && (projected !== false || confirmedSilence)) {
    return !hasErrorOutput(facts.output) && isStandaloneQuery(facts.command, true);
  }
  if (typeof projected === "boolean") {
    if (!projected) return false;
    const exitCode = asRecord(data?.item)?.exitCode;
    if (typeof exitCode === "number" && exitCode !== 1) return false;
    return isStandaloneQuery(
      asRecord(data?.item)?.command ?? asRecord(data?.input)?.command ?? data?.command,
    );
  }
  return facts !== null && isStandaloneQuery(facts.command);
}
