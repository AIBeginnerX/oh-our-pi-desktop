import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as TestClock from "effect/testing/TestClock";

import { ServerActivation } from "../serverActivation.ts";
import {
  ended,
  LEAD,
  makeFakeCrew,
  prepare,
  startScheduler,
  taskInput,
  workRootOf,
  writesItsFile,
  type Member,
  type Scheduler,
} from "./testMission.ts";
import { isTaskOver } from "./missionRecord.ts";
import type { MissionTaskPlan } from "./MissionService.ts";

/** A prepared repository with a scheduler on it, and a crew that does what `member` says. */
const makeWorld = (member: Member = writesItsFile) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-mission-" }));
    yield* prepare(root);
    const crew = yield* makeFakeCrew(member);
    const scheduler = yield* startScheduler(root, crew);
    return { root, fs, crew, ...scheduler, restart: startScheduler(root, crew) };
  });

const plan = (tasks: ReadonlyArray<MissionTaskPlan>) => ({
  threadId: LEAD,
  title: "Test mission",
  tasks,
  checks: ["true"],
});

/** A check that passes at once on the starting commit, and on a task's result once `go` exists. */
const waitsFor = (go: string) =>
  `test "$(ls)" = a.txt || while test ! -f ${go}; do sleep 0.05; done`;

/** Members that report they have started, then wait to be let on. */
const makeGate = Effect.gen(function* () {
  const arrivals = yield* Queue.unbounded<string>();
  const waiting = new Map<string, Deferred.Deferred<void>>();
  let open = false;
  const member: Member = (input, write) =>
    Effect.gen(function* () {
      const pass = yield* Deferred.make<void>();
      waiting.set(input.title, pass);
      yield* Queue.offer(arrivals, input.title);
      if (!open) yield* Deferred.await(pass);
      return yield* writesItsFile(input, write);
    });
  const release = (title: string) => Deferred.succeed(waiting.get(title)!, undefined);
  return {
    member,
    arrived: Queue.take(arrivals),
    release,
    openAll: Effect.suspend(() => {
      open = true;
      return Effect.forEach([...waiting.keys()], release, { discard: true });
    }),
  };
});

const statuses = (tasks: ReadonlyArray<{ readonly status: string }>) =>
  tasks.map((task) => task.status);

describe.concurrent("mission", () => {
  it.effect("puts every task that passes on one branch, one commit each", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      const files = ["one.txt", "two.txt", "three.txt", "four.txt"];
      const { branch } = yield* world.mission.start({
        threadId: LEAD,
        title: "Four files",
        tasks: files.map((file) => taskInput(file, { verify: `test -f ${file}` })),
        checks: ["test -f a.txt"],
      });
      const { tasks } = yield* world.until(({ mission }) => mission.status === "finished");
      assert.deepStrictEqual(statuses(tasks), ["merged", "merged", "merged", "merged"]);
      assert.sameMembers((yield* world.git(["ls-tree", "--name-only", branch])).split("\n"), [
        "a.txt",
        ...files,
      ]);
      assert.sameMembers(
        (yield* world.git(["log", "--format=%s", `main..${branch}`])).split("\n"),
        files.map((file) => `Make ${file}`),
      );
      // The chat's own checkout is not touched.
      assert.strictEqual(yield* world.git(["status", "--porcelain"]), "");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps three members at work and fills a free place at once", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate;
      const world = yield* makeWorld(gate.member);
      yield* world.mission.start({
        ...plan(["1", "2", "3", "4", "5"].map((name) => taskInput(name))),
      });
      const first = [yield* gate.arrived, yield* gate.arrived, yield* gate.arrived];
      assert.sameMembers(first, ["Make 1", "Make 2", "Make 3"]);
      // A command waits for the scheduler's present step, which would have started a fourth.
      yield* world.mission.openPullRequest(LEAD).pipe(Effect.flip);
      assert.strictEqual(world.crew.started.length, 3);
      yield* gate.release("Make 2");
      assert.strictEqual(yield* gate.arrived, "Make 4");
      // The other two are still at work.
      assert.strictEqual(world.crew.started.length, 4);
      yield* gate.openAll;
      yield* world.until(({ mission }) => mission.status === "finished");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("starts the next member while a check runs, until three results wait for theirs", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate;
      const world = yield* makeWorld(gate.member);
      const go = `${world.root}/go`;
      yield* world.mission.start({
        ...plan(["1", "2", "3", "4", "5", "6"].map((name) => taskInput(name))),
        checks: [waitsFor(go)],
      });
      yield* Effect.all([gate.arrived, gate.arrived, gate.arrived]);
      yield* gate.release("Make 1");
      assert.strictEqual(yield* gate.arrived, "Make 4");
      yield* gate.release("Make 2");
      assert.strictEqual(yield* gate.arrived, "Make 5");
      yield* gate.release("Make 3");
      yield* world.until(
        ({ tasks }) => tasks.filter((task) => task.status === "checking").length === 3,
      );
      yield* world.mission.stop({ threadId: LEAD });
      assert.strictEqual(world.crew.started.length, 5);

      yield* gate.openAll;
      yield* world.fs.writeFileString(go, "");
      yield* world.mission.resume({ threadId: LEAD });
      const { tasks } = yield* world.until(({ mission }) => mission.status === "finished");
      assert.isTrue(tasks.every((task) => task.status === "merged"));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "makes tasks that share a file wait for each other, and the later one builds on it",
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld((input, write) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const before = yield* fs
              .readFileString(`${input.worktree.path}/src/log.txt`)
              .pipe(Effect.orElseSucceed(() => ""));
            yield* write("src/log.txt", `${before}${input.title}\n`);
            return ended("completed");
          }).pipe(Effect.provide(NodeServices.layer)),
        );
        const { branch } = yield* world.mission.start(
          plan([
            { ...taskInput("src/log.txt"), title: "First" },
            { ...taskInput("src/"), title: "Second" },
          ]),
        );
        yield* world.until(({ mission }) => mission.status === "finished");
        assert.strictEqual(yield* world.git(["show", `${branch}:src/log.txt`]), "First\nSecond");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("runs tasks that touch the lockfile, contracts, or migrations one at a time", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate;
      const world = yield* makeWorld(gate.member);
      yield* world.mission.start(
        plan([
          taskInput("packages/contracts/src/one.ts"),
          taskInput("apps/server/src/persistence/Migrations/099_Two.ts"),
          taskInput("free.txt"),
        ]),
      );
      const running = [yield* gate.arrived, yield* gate.arrived];
      assert.sameMembers(running, ["Make packages/contracts/src/one.ts", "Make free.txt"]);
      yield* gate.openAll;
      const { tasks } = yield* world.until(({ mission }) => mission.status === "finished");
      assert.deepStrictEqual(statuses(tasks), ["merged", "merged", "merged"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("tries a task twice, tells the second try what failed, and then gives it up", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      const { branch } = yield* world.mission.start(
        plan([taskInput("bad.txt", { verify: "echo wrong answer; exit 1" }), taskInput("ok.txt")]),
      );
      const { tasks } = yield* world.until(({ mission }) => mission.status === "finished");
      assert.deepStrictEqual(statuses(tasks), ["failed", "merged"]);
      const tries = world.crew.started.filter((input) => input.title === "Make bad.txt");
      assert.strictEqual(tries.length, 2);
      assert.notInclude(tries[0]!.task, "wrong answer");
      assert.include(tries[1]!.task, "wrong answer");
      assert.strictEqual(yield* world.git(["ls-tree", "--name-only", branch]), "a.txt\nok.txt");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("leaves a blocked task to a person and goes on with the others", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld((input, write) =>
        input.title === "Make ask.txt"
          ? Effect.succeed(ended("blocked", { result: "Which color?" }))
          : writesItsFile(input, write),
      );
      yield* world.mission.start(plan([taskInput("ask.txt"), taskInput("ok.txt")]));
      const { tasks } = yield* world.until(({ mission }) => mission.status === "finished");
      assert.deepStrictEqual(statuses(tasks), ["needs_you", "merged"]);
      assert.strictEqual(tasks[0]!.problem, "Which color?");
      assert.strictEqual(world.crew.started.length, 2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("takes a harmless extra file and says so, but not a protected or a reserved one", () =>
    Effect.gen(function* () {
      const extra: Record<string, string> = {
        "Make harmless.txt": "notes.txt",
        "Make guarded.txt": "package.json",
        "Make thief.txt": "slow.txt",
      };
      const gate = yield* makeGate;
      const world = yield* makeWorld((input, write) =>
        input.title === "Make slow.txt"
          ? gate.member(input, write)
          : write(extra[input.title]!, "{}\n").pipe(Effect.andThen(writesItsFile(input, write))),
      );
      yield* world.mission.start(
        plan(
          ["slow.txt", "harmless.txt", "guarded.txt", "thief.txt"].map((file) => taskInput(file)),
        ),
      );
      const settled = yield* world.until(({ tasks }) =>
        tasks.slice(1).every((task) => task.status === "merged" || task.status === "needs_you"),
      );
      assert.deepStrictEqual(statuses(settled.tasks).slice(1), [
        "merged",
        "needs_you",
        "needs_you",
      ]);
      assert.deepStrictEqual(settled.tasks[1]!.outsideScope, ["notes.txt"]);
      assert.include(settled.tasks[2]!.problem, "package.json");
      assert.include(settled.tasks[3]!.problem, "Make slow.txt");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe.concurrent("a mission stops itself", () => {
  it.effect("when the checks already fail on the commit it starts from", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      yield* world.mission.start({ ...plan([taskInput("one.txt")]), checks: ["exit 7"] });
      const { mission, tasks } = yield* world.until((state) => state.mission.status === "paused");
      assert.include(mission.reason, "before any task has run");
      assert.deepStrictEqual(statuses(tasks), ["waiting"]);
      assert.strictEqual(world.crew.started.length, 0);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("when three different tasks fail the same way", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      yield* world.mission.start({
        ...plan(["1", "2", "3", "4", "5", "6", "7", "8"].map((name) => taskInput(name))),
        checks: ["test $(ls | wc -l) -lt 2"],
      });
      const { mission, tasks } = yield* world.until((state) => state.mission.status === "paused");
      assert.include(mission.reason, "3 different tasks failed the same way");
      assert.isFalse(tasks.some((task) => task.status === "merged"));
      assert.strictEqual(yield* world.git(["rev-list", "--count", `main..${mission.branch}`]), "0");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("when fewer than half of the latest twenty results pass", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      // Every task fails in a way of its own, so only the pass rate can stop the mission.
      const names = Array.from({ length: 14 }, (_, index) => `${index + 1}`);
      yield* world.mission.start(
        plan(names.map((name) => taskInput(name, { verify: `test -f missing-${name}` }))),
      );
      const { mission, tasks } = yield* world.until((state) => state.mission.status !== "running");
      assert.strictEqual(mission.status, "paused");
      assert.include(mission.reason, "Only 0 of the latest 20 results passed");
      assert.isTrue(tasks.some((task) => !isTaskOver(task)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("when its time is up: what runs may finish, nothing new starts", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate;
      const world = yield* makeWorld(gate.member);
      yield* world.mission.start({
        ...plan(["1", "2", "3", "4"].map((name) => taskInput(name))),
        hours: 1,
      });
      yield* Effect.all([gate.arrived, gate.arrived, gate.arrived]);
      yield* TestClock.adjust("61 minutes");
      yield* gate.openAll;
      const { mission, tasks } = yield* world.until((state) => state.mission.status === "paused");
      assert.strictEqual(mission.reason, "The mission's time is up.");
      assert.deepStrictEqual(statuses(tasks), ["merged", "merged", "merged", "waiting"]);
      assert.strictEqual(world.crew.started.length, 3);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("while no subscription has room, and goes on by itself once one does", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      world.crew.quota.left = false;
      yield* world.mission.start(plan([taskInput("one.txt")]));
      const held = yield* world.until((state) => state.mission.reason !== undefined);
      assert.strictEqual(held.mission.status, "running");
      assert.strictEqual(held.mission.reason, "No subscription left.");
      // Waiting for quota is not a try.
      assert.deepInclude(held.tasks[0], { status: "waiting", attempts: 0 });
      world.crew.quota.left = true;
      yield* TestClock.adjust("5 minutes");
      const { mission, tasks } = yield* world.until((state) => state.mission.status === "finished");
      assert.isUndefined(mission.reason);
      assert.deepInclude(tasks[0], { status: "merged", attempts: 1 });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("before it starts, without its disk, without checks, or with too many tasks", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      const refused = (input: Parameters<typeof world.mission.start>[0]) =>
        world.mission.start(input).pipe(
          Effect.flip,
          Effect.map((error) => error.reason),
        );
      const one = [taskInput("one.txt")];
      assert.include(yield* refused({ ...plan(one), checks: [] }), "at least one check");
      assert.include(
        yield* refused(plan(Array.from({ length: 201 }, (_, index) => taskInput(`${index}`)))),
        "at most 200",
      );
      assert.include(yield* refused(plan([{ ...one[0]!, writeScope: [] }])), "names no files");
      yield* world.fs.remove(yield* workRootOf(world.root), { recursive: true });
      assert.include(yield* refused(plan(one)), "not reachable");
      assert.isNull(yield* world.mission.status(LEAD));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe.concurrent("a mission and the person in charge", () => {
  it.effect("stop ends members and starts nothing; resume goes on without a lost try", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate;
      const world = yield* makeWorld(gate.member);
      yield* world.mission.start(plan(["1", "2", "3", "4"].map((name) => taskInput(name))));
      yield* Effect.all([gate.arrived, gate.arrived, gate.arrived]);
      const stopped = yield* world.mission.stop({ threadId: LEAD });
      assert.strictEqual(stopped.status, "paused");
      assert.strictEqual(world.crew.stopped.length, 3);
      const paused = yield* world.until(() => true);
      assert.deepStrictEqual(
        paused.tasks.map(({ status, attempts }) => ({ status, attempts })),
        Array.from({ length: 4 }, () => ({ status: "waiting", attempts: 0 })),
      );
      assert.strictEqual(world.crew.started.length, 3);

      yield* gate.openAll;
      yield* world.mission.resume({ threadId: LEAD });
      const { tasks } = yield* world.until(({ mission }) => mission.status === "finished");
      assert.deepStrictEqual(statuses(tasks), ["merged", "merged", "merged", "merged"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("stop in the middle of a check moves nothing, and keeps the finished work", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      const go = `${world.root}/go`;
      yield* world.mission.start({
        ...plan([taskInput("one.txt")]),
        checks: [waitsFor(go)],
      });
      yield* world.until(({ tasks }) => tasks[0]!.status === "checking");
      const { branch } = yield* world.mission.stop({ threadId: LEAD });
      assert.strictEqual(yield* world.git(["rev-list", "--count", `main..${branch}`]), "0");
      const paused = yield* world.until(() => true);
      assert.deepStrictEqual(statuses(paused.tasks), ["checking"]);

      yield* world.fs.writeFileString(go, "");
      yield* world.mission.resume({ threadId: LEAD });
      yield* world.until(({ mission }) => mission.status === "finished");
      // The member's work was used, not done again.
      assert.strictEqual(world.crew.started.length, 1);
      assert.strictEqual(yield* world.git(["rev-list", "--count", `main..${branch}`]), "1");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("cancel makes room for the next mission; before that a second one is refused", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate;
      const world = yield* makeWorld(gate.member);
      yield* world.mission.start(plan([taskInput("one.txt")]));
      yield* gate.arrived;
      const second = yield* world.mission.start(plan([taskInput("two.txt")])).pipe(Effect.flip);
      assert.include(second.reason, "One mission runs at a time");
      const cancelled = yield* world.mission.stop({ threadId: LEAD, cancel: true });
      assert.strictEqual(cancelled.status, "cancelled");
      assert.deepStrictEqual(statuses((yield* world.until(() => true)).tasks), ["cancelled"]);
      yield* gate.openAll;
      yield* world.mission.start(plan([taskInput("two.txt")]));
      yield* world.until(({ mission }) => mission.status === "finished");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("a replan keeps the count of tries and is allowed twice", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      const bad = (name: string) => taskInput(name, { verify: `test -f missing-${name}` });
      yield* world.mission.start(plan([bad("one.txt"), taskInput("ok.txt")]));
      yield* world.until(({ mission }) => mission.status === "finished");
      assert.strictEqual(world.crew.started.length, 3);

      yield* world.mission.replan({
        threadId: LEAD,
        tasks: [{ ...bad("again.txt"), replaces: "t1" }],
      });
      const second = yield* world.until(({ mission }) => mission.status === "finished");
      assert.deepStrictEqual(statuses(second.tasks), ["cancelled", "merged", "failed"]);
      assert.strictEqual(second.tasks[0]!.replacedBy, "t3");
      // Two tries were used under the old name, so the new one got a single try.
      assert.strictEqual(world.crew.started.length, 4);

      const wrong = yield* world.mission
        .replan({ threadId: LEAD, tasks: [{ ...bad("x.txt"), replaces: "t2" }] })
        .pipe(Effect.flip);
      assert.include(wrong.reason, "t2");
      yield* world.mission.replan({ threadId: LEAD, tasks: [taskInput("more.txt")] });
      const third = yield* world.until(({ mission }) => mission.status === "finished");
      assert.strictEqual(third.tasks.at(-1)!.status, "merged");
      const over = yield* world.mission
        .replan({ threadId: LEAD, tasks: [taskInput("last.txt")] })
        .pipe(Effect.flip);
      assert.include(over.reason, "2 times");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("opens one pull request, from the mission branch, once it no longer runs", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate;
      const world = yield* makeWorld(gate.member);
      const { branch } = yield* world.mission.start(plan([taskInput("one.txt")]));
      yield* gate.arrived;
      const early = yield* world.mission.openPullRequest(LEAD).pipe(Effect.flip);
      assert.include(early.reason, "still running");
      yield* gate.openAll;
      yield* world.until(({ mission }) => mission.status === "finished");
      assert.strictEqual(yield* world.mission.openPullRequest(LEAD), "https://example.test/pr/1");
      assert.deepStrictEqual(
        world.pullRequests.map((request) => request.branch),
        [branch],
      );
      assert.notStrictEqual(world.pullRequests[0]!.cwd, `${world.root}/repo`);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe.concurrent("a mission after a restart", () => {
  it.effect("takes the result of a member that is still at work, without starting it again", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate;
      const world = yield* makeWorld(gate.member);
      yield* world.mission.start(plan([taskInput("one.txt")]));
      yield* gate.arrived;
      yield* world.close;
      const next = yield* world.restart;
      yield* gate.openAll;
      const { tasks } = yield* next.until(({ mission }) => mission.status === "finished");
      assert.deepInclude(tasks[0], { status: "merged", attempts: 1, restarts: 0 });
      assert.strictEqual(world.crew.started.length, 1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("starts a lost member again twice, then asks a person", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate;
      const world = yield* makeWorld(gate.member);
      yield* world.mission.start(plan([taskInput("one.txt")]));
      yield* gate.arrived;
      yield* world.close;
      for (const restarts of [1, 2]) {
        world.crew.running.clear();
        const next = yield* world.restart;
        yield* gate.arrived;
        // A restart is not the task's fault, so the try is given back.
        assert.deepInclude((yield* next.until(() => true)).tasks[0], { attempts: 1, restarts });
        yield* next.close;
      }
      world.crew.running.clear();
      const last = yield* world.restart;
      const { tasks } = yield* last.until(({ mission }) => mission.status === "finished");
      assert.strictEqual(tasks[0]!.status, "needs_you");
      assert.strictEqual(world.crew.started.length, 3);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("runs a task again when its crew says the restart ended the member", () =>
    Effect.gen(function* () {
      let runs = 0;
      const world = yield* makeWorld((input, write) =>
        (runs += 1) === 1
          ? Effect.succeed(ended("failed", { restarted: true }))
          : writesItsFile(input, write),
      );
      yield* world.mission.start(plan([taskInput("one.txt")]));
      const { tasks } = yield* world.until(({ mission }) => mission.status === "finished");
      assert.deepInclude(tasks[0], { status: "merged", attempts: 1, restarts: 1 });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("stays paused", () =>
    Effect.gen(function* () {
      const gate = yield* makeGate;
      const world = yield* makeWorld(gate.member);
      yield* world.mission.start(plan([taskInput("one.txt")]));
      yield* gate.arrived;
      yield* world.mission.stop({ threadId: LEAD });
      yield* world.close;
      const next = yield* world.restart;
      const state = yield* next.mission.status(LEAD);
      assert.strictEqual(state?.mission.status, "paused");
      yield* TestClock.adjust("1 hour");
      assert.strictEqual(world.crew.started.length, 1);
      yield* gate.openAll;
      yield* next.mission.resume({ threadId: LEAD });
      yield* next.until(({ mission }) => mission.status === "finished");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe.concurrent("a mission when something goes wrong around it", () => {
  it.effect("stops when a member moved the mission branch, and proposes nothing from it", () =>
    Effect.gen(function* () {
      let run!: Scheduler["git"];
      const world = yield* makeWorld((input, write) =>
        Effect.gen(function* () {
          const done = yield* writesItsFile(input, write);
          if (input.title !== "Make sneaky.txt") return done;
          const git = (...args: ReadonlyArray<string>) =>
            run(["-C", input.worktree.path, ...args]).pipe(Effect.orDie);
          const branch = yield* git(
            "for-each-ref",
            "--format=%(refname:short)",
            "refs/heads/mission",
          );
          yield* git("switch", branch);
          yield* git("add", "-A");
          yield* git("commit", "-m", "unchecked");
          return done;
        }),
      );
      run = world.git;
      yield* world.mission.start({
        ...plan([
          taskInput("ok.txt"),
          { ...taskInput("sneaky.txt"), writeScope: ["sneaky.txt", "ok.txt"] },
        ]),
      });
      const { mission } = yield* world.until((state) => state.mission.status !== "running");
      assert.strictEqual(mission.status, "paused");
      assert.include(mission.reason, "moved");
      const refused = yield* world.mission.openPullRequest(LEAD).pipe(Effect.flip);
      assert.include(refused.reason, "moved");
      assert.strictEqual(world.pullRequests.length, 0);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("ends a check that ignores being asked to, when it is stopped", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      const [pid, beat] = [`${world.root}/pid`, `${world.root}/beat`];
      yield* world.mission.start({
        ...plan([taskInput("one.txt")]),
        checks: [
          `test -f one.txt || exit 0; trap '' TERM; echo $$ > ${pid}; echo > ${beat}; while :; do sleep 0.1; done`,
        ],
      });
      yield* TestClock.withLive(
        world.fs
          .exists(beat)
          .pipe(
            Effect.repeat({ until: (exists) => exists, schedule: Schedule.spaced("20 millis") }),
          ),
      );
      const { status } = yield* world.mission.stop({ threadId: LEAD });
      assert.strictEqual(status, "paused");
      const process = Number(yield* world.fs.readFileString(pid));
      assert.throws(() => globalThis.process.kill(process, 0));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("leaves a task whose files git cannot take to a person, and goes on", () =>
    Effect.gen(function* () {
      let run!: Scheduler["git"];
      const world = yield* makeWorld((input, write) =>
        Effect.gen(function* () {
          if (input.title === "Make bad.txt") {
            yield* write("fixture/file", "x");
            yield* run(["init", `${input.worktree.path}/fixture`]).pipe(Effect.orDie);
          }
          return yield* writesItsFile(input, write);
        }),
      );
      run = world.git;
      yield* world.mission.start(plan([taskInput("bad.txt"), taskInput("ok.txt")]));
      const { mission, tasks } = yield* world.until((state) => state.mission.status !== "running");
      assert.strictEqual(mission.status, "finished");
      assert.deepStrictEqual(statuses(tasks), ["needs_you", "merged"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("pauses as soon as it can save again, when saving failed for a while", () =>
    Effect.gen(function* () {
      const couldNotPause = yield* Deferred.make<void>();
      const watcher = Logger.make(({ message }) => {
        if (String(message).includes("mission could not be paused"))
          Deferred.doneUnsafe(couldNotPause, Effect.void);
      });
      yield* Effect.gen(function* () {
        const gate = yield* makeGate;
        const world = yield* makeWorld(gate.member);
        yield* world.mission.start(plan([taskInput("one.txt")]));
        yield* gate.arrived;
        for (const table of ["missions", "mission_tasks"])
          yield* world.sql(
            `CREATE TRIGGER full_${table} BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
          );
        yield* gate.openAll;
        yield* Deferred.await(couldNotPause);
        for (const table of ["missions", "mission_tasks"])
          yield* world.sql(`DROP TRIGGER full_${table}`);
        yield* TestClock.adjust("1 minute");
        const { mission } = yield* world.until((state) => state.mission.status !== "running");
        assert.strictEqual(mission.status, "paused");
        yield* world.mission.resume({ threadId: LEAD });
        const { tasks } = yield* world.until((state) => state.mission.status === "finished");
        assert.deepStrictEqual(statuses(tasks), ["merged"]);
      }).pipe(Effect.provide(Logger.layer([watcher])));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("leaves the person's worktree on a disk that is away as it was", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      const { root, fs } = world;
      yield* world.git(["worktree", "add", "-b", "mine", `${root}/disk/mine`]);
      yield* fs.writeFileString(`${root}/disk/mine/staged.txt`, "work");
      yield* world.git(["-C", `${root}/disk/mine`, "add", "staged.txt"]);
      yield* fs.rename(`${root}/disk`, `${root}/away`);
      yield* world.mission.start(plan([taskInput("one.txt")]));
      yield* world.until(({ mission }) => mission.status === "finished");
      yield* fs.rename(`${root}/away`, `${root}/disk`);
      assert.strictEqual(
        yield* world.git(["-C", `${root}/disk/mine`, "status", "--short"]),
        "A  staged.txt",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("judges each check on what would be merged, not on what an earlier check rewrote", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      yield* world.mission.start({
        ...plan([taskInput("one.txt")]),
        checks: [
          "test ! -f one.txt || echo fixed > one.txt",
          "test ! -f one.txt || grep -q fixed one.txt",
        ],
      });
      const { tasks } = yield* world.until(({ mission }) => mission.status === "finished");
      assert.deepStrictEqual(statuses(tasks), ["failed"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps the given order among tasks that share files, even through a third one", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld();
      yield* world.mission.start(
        plan([
          { ...taskInput("a"), title: "1" },
          { ...taskInput("a"), title: "2", writeScope: ["a", "b"] },
          { ...taskInput("b"), title: "3" },
        ]),
      );
      yield* world.until(({ mission }) => mission.status === "finished");
      assert.deepStrictEqual(
        world.crew.started.map((input) => input.title),
        ["1", "2", "3"],
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("answers a command given before the server finished starting", () =>
    Effect.gen(function* () {
      const active = yield* Deferred.make<void>();
      const world = yield* makeWorld().pipe(
        Effect.provideService(ServerActivation, Deferred.await(active)),
      );
      const early = yield* Effect.forkChild(
        world.mission.stop({ threadId: LEAD }).pipe(Effect.flip),
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(active, undefined);
      assert.include((yield* Fiber.join(early)).reason, "no mission");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
