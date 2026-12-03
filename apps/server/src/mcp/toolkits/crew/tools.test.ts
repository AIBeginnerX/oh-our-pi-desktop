import { CREW_WHY_MAX_LENGTH } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { CrewToolkit } from "./tools.ts";

describe("crew tool schemas: why", () => {
  const stop = CrewToolkit.tools.crew_stop.parametersSchema;
  const delegate = CrewToolkit.tools.crew_delegate.parametersSchema;

  it("accepts any why and leaves bounding to the server", () => {
    for (const why of ["", "  ", "x".repeat(CREW_WHY_MAX_LENGTH + 100), "Too slow."]) {
      assert.strictEqual(Schema.decodeUnknownSync(stop)({ all: true, why }).why, why);
      const input = { role: "worker", task: "Do it", title: "Do it", why };
      assert.strictEqual(Schema.decodeUnknownSync(delegate)(input).why, why);
    }
  });
});

describe("crew tool schemas: size", () => {
  const delegate = CrewToolkit.tools.crew_delegate.parametersSchema;
  const input = { role: "worker", task: "Do it" };

  it("accepts small and normal, defaults to neither, and rejects anything else", () => {
    for (const size of ["small", "normal"]) {
      assert.strictEqual(Schema.decodeUnknownSync(delegate)({ ...input, size }).size, size);
    }
    assert.isUndefined(Schema.decodeUnknownSync(delegate)(input).size);
    assert.throws(() => Schema.decodeUnknownSync(delegate)({ ...input, size: "tiny" }));
  });
});

describe("crew tool schemas: doNot", () => {
  const delegate = CrewToolkit.tools.crew_delegate.parametersSchema;
  const input = { role: "worker", task: "Do it" };

  it("takes a list of strings, and leaves bounding to the server", () => {
    const doNot = Array.from({ length: 12 }, () => "x".repeat(500));
    assert.deepStrictEqual(Schema.decodeUnknownSync(delegate)({ ...input, doNot }).doNot, doNot);
    assert.isUndefined(Schema.decodeUnknownSync(delegate)(input).doNot);
    assert.throws(() => Schema.decodeUnknownSync(delegate)({ ...input, doNot: "no" }));
  });
});
