// @effect-diagnostics nodeBuiltinImport:off - fd ownership checks and POSIX process groups require Node APIs.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const connectorId = /^[a-zA-Z0-9_-]+$/;
const Registry = Schema.Struct({
  connectors: Schema.Record(
    Schema.String,
    Schema.Struct({
      label: Schema.String,
      command: Schema.TupleWithRest(Schema.Tuple([Schema.String]), [Schema.String]),
      autoWake: Schema.Boolean,
    }),
  ),
});

const decodeRegistry = Schema.decodeSync(Schema.fromJsonString(Registry));

export interface Connector {
  readonly id: string;
  readonly label: string;
  readonly command: readonly [string, ...string[]];
  readonly autoWake: boolean;
  readonly cwd: string;
}

const validArg = (arg: string) => {
  const value = arg.startsWith("-") && arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;
  return (
    !arg.includes("\0") &&
    (NodePath.isAbsolute(value) || !/[/\\]|^\.|^~|\.[a-zA-Z0-9]+$/.test(value))
  );
};

export async function readRegistry(
  path = NodePath.join(NodeOS.homedir(), ".oop-assistants", "connectors.json"),
): Promise<readonly Connector[]> {
  let file;
  try {
    file = await NodeFSP.open(
      path,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o022) !== 0 ||
      stat.size > 1_048_576
    ) {
      throw new Error("Unsafe assistant connector registry");
    }
    const cwd = await NodeFSP.realpath(NodePath.dirname(path));
    const { connectors } = decodeRegistry(await file.readFile("utf8"));
    return Object.entries(connectors).map(([id, config]) => {
      if (
        !connectorId.test(id) ||
        !NodePath.isAbsolute(config.command[0]) ||
        !config.command.every(validArg)
      ) {
        throw new Error("Invalid assistant connector command");
      }
      return { id, ...config, cwd };
    });
  } finally {
    await file.close();
  }
}

type LoginMethod = "phone" | "kakao";

export type Request =
  | { readonly command: "describe" }
  | { readonly command: "accounts"; readonly account?: string }
  | { readonly command: "poll" | "status" | "logout" | "account-default"; readonly account: string }
  | { readonly command: "account-add"; readonly account: string; readonly label?: string }
  | { readonly command: "account-remove"; readonly account: string; readonly purge: boolean }
  | {
      readonly command: "login-start";
      readonly account: string;
      readonly method: LoginMethod;
      readonly phone?: string;
    }
  | {
      readonly command: "login-finish";
      readonly account: string;
      readonly method: LoginMethod;
      readonly code: string;
    }
  | { readonly command: "view"; readonly account: string; readonly limit: number }
  | {
      readonly command: "read";
      readonly account: string;
      readonly after: number;
      readonly limit: number;
    }
  | { readonly command: "send"; readonly account: string; readonly text: string }
  | ({
      readonly command: "answer";
      readonly account: string;
      readonly cardN: number;
    } & ({ readonly choice: number } | { readonly text: string }));

export class InboxError extends Schema.TaggedError<InboxError>()("AssistantInboxError", {
  code: Schema.String,
  retryable: Schema.Boolean,
  execution: Schema.Boolean,
}) {}

export const inboxError = (code: string, retryable = false, execution = false) =>
  new InboxError({ code, retryable, execution });

export type Runner = (connector: Connector, request: Request) => Effect.Effect<unknown, InboxError>;

const Envelope = Schema.Struct({
  v: Schema.Int,
  id: Schema.String,
  ok: Schema.Boolean,
  error: Schema.optional(Schema.String),
  retryable: Schema.optional(Schema.Boolean),
});

const Json = Schema.fromJsonString(Schema.Unknown);
const encodeRequest = Schema.encodeSync(Json);
const decodeJson = Schema.decodeSync(Json);
const decodeEnvelope = Schema.decodeUnknownSync(Envelope);
const safeError = /^[a-z][a-z0-9_]{0,63}$/;
const maxOutput = 1024 * 1024;

export const processRunner =
  (timeoutMs = 25_000): Runner =>
  (connector, request) =>
    Effect.flatMap(HostProcessPlatform, (platform) =>
      Effect.callback<unknown, InboxError>((resume) => {
        const fail = (code: string) => Effect.fail(inboxError(code, true, true));
        if (platform === "win32") {
          resume(Effect.fail(inboxError("unsupported_platform")));
          return;
        }

        const id = NodeCrypto.randomUUID();
        const [command, ...args] = connector.command;
        const env: NodeJS.ProcessEnv = {};
        for (const key of ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR"]) {
          const value = process.env[key];
          if (value !== undefined) env[key] = value;
        }
        const child = NodeChildProcess.spawn(command, args, {
          cwd: connector.cwd,
          env,
          detached: true,
          shell: false,
          stdio: ["pipe", "pipe", "ignore"],
        });
        const pid = child.pid;
        const killGroup = () => {
          if (pid === undefined) return;
          try {
            process.kill(-pid, "SIGKILL");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") child.kill("SIGKILL");
          }
        };
        let settled = false;
        const finish = (effect: Effect.Effect<unknown, InboxError>, kill = false) => {
          if (settled) return;
          settled = true;
          if (kill) killGroup();
          resume(effect);
        };

        const chunks: Buffer[] = [];
        let size = 0;
        child.stdout.on("data", (chunk: Buffer) => {
          size += chunk.byteLength;
          if (size > maxOutput) finish(fail("connector_output_too_large"), true);
          else if (!settled) chunks.push(chunk);
        });
        child.stdin.on("error", () => finish(fail("connector_stdin"), true));
        child.on("error", () => finish(fail("connector_spawn"), true));
        child.on("close", (code) => {
          if (settled) return;
          if (code !== 0) {
            finish(fail("connector_exit"), true);
            return;
          }
          try {
            const frame = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
            if (!frame.endsWith("\n")) throw new Error("Incomplete response");
            const line = frame.replace(/\r?\n$/, "");
            if (/[\r\n]/.test(line)) throw new Error("Multiple lines");
            const value = decodeJson(line);
            const envelope = decodeEnvelope(value);
            if (envelope.id !== id) throw new Error("Mismatched response id");
            if (envelope.v !== 1) {
              finish(
                request.command === "describe"
                  ? Effect.fail(inboxError("unsupported_version"))
                  : fail("connector_framing"),
                true,
              );
            } else if (envelope.ok) {
              finish(Effect.succeed(value));
            } else if (envelope.error !== undefined && typeof envelope.retryable === "boolean") {
              finish(
                Effect.fail(
                  inboxError(
                    safeError.test(envelope.error) ? envelope.error : "connector_error",
                    envelope.retryable,
                  ),
                ),
              );
            } else {
              finish(fail("connector_framing"), true);
            }
          } catch {
            finish(fail("connector_framing"), true);
          }
        });
        child.stdin.end(encodeRequest({ v: 1, id, ...request }));
        return Effect.sync(() => {
          if (settled) return;
          settled = true;
          killGroup();
        });
      }).pipe(
        Effect.timeoutOrElse({
          duration: timeoutMs,
          orElse: () => Effect.fail(inboxError("connector_timeout", true, true)),
        }),
      ),
    );

const supported = Schema.is(Schema.Struct({ protocol: Schema.Literal(1) }));

export function negotiate(run: Runner): Runner {
  const gates = new Map<string, { lock: Semaphore.Semaphore; protocol?: boolean }>();
  return (connector, request) =>
    Effect.gen(function* () {
      let gate = gates.get(connector.id);
      if (!gate) {
        gate = { lock: Semaphore.makeUnsafe(1) };
        gates.set(connector.id, gate);
      }
      yield* gate.lock.withPermit(
        Effect.gen(function* () {
          if (gate.protocol === undefined) {
            gate.protocol = yield* run(connector, { command: "describe" }).pipe(
              Effect.map(supported),
              Effect.catchIf(
                (error) => error.code === "unsupported_version",
                () => Effect.succeed(false),
              ),
            );
          }
          if (!gate.protocol) return yield* inboxError("unsupported_version");
        }),
      );
      return yield* run(connector, request);
    });
}
