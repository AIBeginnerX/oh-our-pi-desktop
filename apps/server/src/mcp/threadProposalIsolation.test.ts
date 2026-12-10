// @effect-diagnostics nodeBuiltinImport:off - pins the MCP sources by reading them from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import { AuthMcpClientAccess } from "@t3tools/contracts";

import { mcpClientScopes } from "../auth/EnvironmentAuth.ts";

// A "view and suggest" proposal is text nobody has approved. An MCP client (an agent) must have
// no way to read, resolve, or even name one, or its text could reach an agent before approval.

const sourcesUnder = (directory: string): ReadonlyArray<string> =>
  NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return sourcesUnder(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });

it("gives MCP client sessions no proposal scope", () => {
  for (const access of AuthMcpClientAccess.literals) {
    expect(mcpClientScopes(access)).not.toContain("orchestration:propose");
  }
});

it("has no MCP tool, handler or toolkit that touches thread proposals", () => {
  const offenders = sourcesUnder(NodePath.dirname(new URL(import.meta.url).pathname)).filter(
    (file) =>
      /ThreadProposal|threadProposal|proposalResolve|subscribeThreadProposals|thread_proposals/.test(
        NodeFS.readFileSync(file, "utf8"),
      ),
  );
  expect(offenders).toEqual([]);
});
