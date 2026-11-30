import { isQuietCommandExit } from "@t3tools/shared/quietExit";
import { describe, expect, it } from "vite-plus/test";
import type { OrchestrationThreadActivity } from "@t3tools/contracts";
import { projectActivityPayload } from "./ActivityPayloadProjection.ts";

function activity(payload: Record<string, unknown>): OrchestrationThreadActivity {
  return {
    id: "activity-1",
    tone: "tool",
    kind: "tool.completed",
    summary: "Tool",
    payload,
    turnId: null,
    createdAt: "2026-08-01T10:00:00.000Z",
  } as unknown as OrchestrationThreadActivity;
}

/**
 * Wire-survival regression: the slimming pass rewrites payload.data but must
 * never strip the top-level per-agent fields the subagent fold depends on.
 * If slimming ever moves to an allowlist over the whole payload, these
 * assertions are the tripwire.
 */
describe("projectActivityPayload", () => {
  it("preserves tool attribution (agentId/parentToolUseId) through data slimming", () => {
    const projected = projectActivityPayload(
      activity({
        itemType: "command_execution",
        agentId: "task-123",
        parentToolUseId: "toolu_abc",
        data: {
          toolName: "Bash",
          input: { command: "ls" },
          command: "ls",
          rawOutput: { content: "x".repeat(10) },
          somethingClientNeverReads: { big: "blob" },
        },
      }),
    );
    const payload = projected.payload as Record<string, unknown>;
    expect(payload.agentId).toBe("task-123");
    expect(payload.parentToolUseId).toBe("toolu_abc");
    // Slimming itself still applies to data.
    const data = payload.data as Record<string, unknown>;
    expect(data.somethingClientNeverReads).toBeUndefined();
  });

  it.each([
    [1, "", true],
    [2, "", false],
    [1, "first line\npermission denied", false],
    [null, "", false],
  ] as const)(
    "retains the query verdict across projections (%s, %s)",
    (exitCode, output, quietExit) => {
      const source = activity({
        itemType: "command_execution",
        status: "failed",
        data: { item: { command: "rg missing src", exitCode, aggregatedOutput: output } },
      });
      const projected = projectActivityPayload(source);
      expect(projected.payload).toMatchObject({ data: { quietExit } });
      expect(projectActivityPayload(projected).payload).toEqual(projected.payload);
    },
  );

  it.each([
    ['grep "$HOME" /dev/null', true],
    ['grep "${HOME}" /dev/null', true],
    ['false && grep "$HOME" /dev/null', false],
    ['grep "$(false)" /dev/null', false],
  ] as const)("replays the search verdict for %s", (command, expected) => {
    const source = activity({
      itemType: "command_execution",
      status: "failed",
      data: { item: { command, exitCode: 1, aggregatedOutput: "" } },
    });
    const replay = projectActivityPayload(projectActivityPayload(source));
    expect(replay.payload).toMatchObject({ data: { quietExit: expected } });
    expect(isQuietCommandExit(replay.payload as Parameters<typeof isQuietCommandExit>[0])).toBe(
      expected,
    );
  });

  it.each([
    { item: { command: "grep -Fc [abc /dev/null", exitCode: 1, aggregatedOutput: "0" } },
    { command: "grep -Fc [abc /dev/null", rawOutput: { content: "Exit code 1\n0", stderr: "" } },
    {
      input: { command: "grep -Fc [abc /dev/null" },
      result: { content: "Exit code 1\n0" },
    },
  ])("retains a reported zero count through reload and reprojection", (data) => {
    const source = activity({ itemType: "command_execution", status: "failed", data });
    expect(isQuietCommandExit(source.payload as Parameters<typeof isQuietCommandExit>[0])).toBe(
      true,
    );
    const projected = projectActivityPayload(source);
    expect(projected.payload).toMatchObject({ data: { quietExit: true } });
    const reloaded = projectActivityPayload(JSON.parse(JSON.stringify(projected)));
    expect(reloaded.payload).toMatchObject({ data: { quietExit: true } });
    expect(isQuietCommandExit(reloaded.payload as Parameters<typeof isQuietCommandExit>[0])).toBe(
      true,
    );
  });

  it.each([undefined, true])(
    "keeps quoted-prefix malformed brackets conservative when output was lost (%s)",
    (quietExit) => {
      for (const command of ['grep -F "prefix"[ /dev/null', "grep -F 'prefix'[ /dev/null"]) {
        for (const data of [
          { quietExit, item: { command, exitCode: 1 } },
          { quietExit, command, rawOutput: { content: "Exit code 1" } },
        ]) {
          const source = activity({ itemType: "command_execution", status: "failed", data });
          expect(
            isQuietCommandExit(source.payload as Parameters<typeof isQuietCommandExit>[0]),
          ).toBe(false);
          const projected = projectActivityPayload(source);
          expect(projected.payload).toMatchObject({ data: { quietExit: false } });
          const reloaded = projectActivityPayload(JSON.parse(JSON.stringify(projected)));
          expect(reloaded.payload).toMatchObject({ data: { quietExit: false } });
          expect(
            isQuietCommandExit(reloaded.payload as Parameters<typeof isQuietCommandExit>[0]),
          ).toBe(false);
        }
      }
    },
  );

  it("retains an explicitly silent Claude bracket search through projection", () => {
    const source = activity({
      itemType: "command_execution",
      status: "failed",
      data: { input: { command: "grep -F [abc /dev/null" }, result: { content: "Exit code 1" } },
    });
    expect(projectActivityPayload(projectActivityPayload(source)).payload).toMatchObject({
      data: { quietExit: true },
    });
  });

  it("keeps a stored failure when only the Claude exit-code header survived", () => {
    const source = activity({
      itemType: "command_execution",
      status: "failed",
      data: { quietExit: false, command: "grep absent src", rawOutput: { content: "Exit code 1" } },
    });
    expect(projectActivityPayload(source).payload).toMatchObject({ data: { quietExit: false } });
  });

  it.each([undefined, false, true])(
    "uses raw search output before cached verdicts (%s)",
    (quietExit) => {
      for (const command of ["grep -F [ /dev/null", "/bin/bash -lc 'grep -F [ /dev/null'"]) {
        for (const output of [
          "",
          "zsh:1: bad pattern: [abc",
          "search starting\nzsh:1: bad pattern: [abc",
        ]) {
          const expected = output === "";
          for (const data of [
            { quietExit, item: { command, exitCode: 1, aggregatedOutput: output } },
            { quietExit, input: { command }, result: { content: `Exit code 1\n${output}` } },
          ]) {
            const source = activity({ itemType: "command_execution", status: "failed", data });
            expect(
              isQuietCommandExit(source.payload as Parameters<typeof isQuietCommandExit>[0]),
            ).toBe(expected);
            const projected = projectActivityPayload(source);
            const reloaded = projectActivityPayload(JSON.parse(JSON.stringify(projected)));
            expect(reloaded.payload).toMatchObject({ data: { quietExit: expected } });
            expect(
              isQuietCommandExit(reloaded.payload as Parameters<typeof isQuietCommandExit>[0]),
            ).toBe(expected);
          }
        }
      }
    },
  );

  it.each([
    { command: "grep -F [abc /dev/null", content: "Exit code 1\n" },
    { command: "grep needle /dev/null", content: "Exit code 1" },
    { command: "grep -F [abc /dev/null", content: "Exit code 1\n", aggregatedOutput: "" },
  ])(
    "retains separate stderr failures through server replay (%j)",
    ({ command, content, aggregatedOutput }) => {
      const source = activity({
        itemType: "command_execution",
        status: "failed",
        data: {
          quietExit: true,
          command,
          ...(aggregatedOutput === undefined
            ? {}
            : { item: { command, exitCode: 1, aggregatedOutput } }),
          rawOutput: { content, stderr: "zsh:1: bad pattern: [abc" },
        },
      });
      expect(isQuietCommandExit(source.payload as Parameters<typeof isQuietCommandExit>[0])).toBe(
        false,
      );
      const projected = projectActivityPayload(source);
      expect(projected.payload).toMatchObject({ status: "failed", data: { quietExit: false } });
      const reloaded = projectActivityPayload(JSON.parse(JSON.stringify(projected)));
      expect(reloaded.payload).toMatchObject({ status: "failed", data: { quietExit: false } });
      expect(isQuietCommandExit(reloaded.payload as Parameters<typeof isQuietCommandExit>[0])).toBe(
        false,
      );
    },
  );

  it.each([undefined, false, true])(
    "keeps ambiguous legacy output conservative (%s)",
    (quietExit) => {
      for (const command of ["grep -F [abc /dev/null", "/bin/zsh -lc 'grep -F [abc /dev/null'"]) {
        const source = activity({
          itemType: "command_execution",
          status: "failed",
          data: { quietExit, item: { command, exitCode: 1 } },
        });
        const reloaded = projectActivityPayload(
          JSON.parse(JSON.stringify(projectActivityPayload(source))),
        );
        expect(reloaded.payload).toMatchObject({ data: { quietExit: false } });
      }
      const mistaken = activity({
        itemType: "command_execution",
        status: "failed",
        data: { quietExit: false, item: { command: "grep -F [ /dev/null", exitCode: 1 } },
      });
      expect(projectActivityPayload(mistaken).payload).toMatchObject({
        data: { quietExit: false },
      });
    },
  );

  it.each([undefined, true])("preserves shell pattern failures on reload (%s)", (quietExit) => {
    for (const [command, output, expected] of [
      ["rg [ src", "zsh:1: bad pattern: [", false],
      ["rg [ src", "", true],
      ["rg prefix[ src", "", true],
      ["rg absent file[12]", "", true],
      ['rg -F "[" src', "zsh:1: bad pattern: [", false],
      ['rg -F "[" src', "", true],
      ["rg -F '[' src", "", true],
      ['rg -F pre"["fix src', "", true],
      ["[ -e missing ]", "", true],
      ["[[ -e missing ]]", "", true],
    ] as const) {
      const source = activity({
        itemType: "command_execution",
        status: "failed",
        data: { quietExit, item: { command, exitCode: 1, aggregatedOutput: output } },
      });
      expect(isQuietCommandExit(source.payload as Parameters<typeof isQuietCommandExit>[0])).toBe(
        expected,
      );
      const projected = projectActivityPayload(source);
      const reloaded = projectActivityPayload(JSON.parse(JSON.stringify(projected)));
      expect(reloaded.payload).toMatchObject({ data: { quietExit: expected } });
      expect(isQuietCommandExit(reloaded.payload as Parameters<typeof isQuietCommandExit>[0])).toBe(
        expected,
      );
    }
  });

  it.each([undefined, true])(
    "preserves a failure before a skipped search on replay (%s)",
    (quietExit) => {
      const data = {
        item: { command: 'sh -c "exit 1" && grep present /dev/null', exitCode: 1 },
        quietExit,
      };
      const source = activity({ itemType: "command_execution", status: "failed", data });
      const projected = projectActivityPayload(projectActivityPayload(source));
      expect(projected.payload).toMatchObject({ data: { quietExit: false } });
      expect(
        isQuietCommandExit(projected.payload as Parameters<typeof isQuietCommandExit>[0]),
      ).toBe(false);
    },
  );

  it.each([
    ["mcp_tool_call", { result: { is_error: true } }],
    ["mcp_tool_call", { item: { status: "completed", result: { isError: true } } }],
    ["command_execution", { item: { command: "exit 2", exitCode: 2 } }],
  ] as const)("keeps structured %s failures on replay", (itemType, data) => {
    const projected = projectActivityPayload(activity({ itemType, data, status: "completed" }));
    expect(projectActivityPayload(projected).payload).toMatchObject({ status: "failed" });
  });

  it.each([false, true, undefined])(
    "keeps Claude's tool result verdict after replay (%s)",
    (is_error) => {
      const source = activity({
        itemType: "command_execution",
        status: "completed",
        data: {
          toolName: "Bash",
          input: { command: "cat diagnostics" },
          result: { type: "tool_result", is_error, content: "File not found" },
        },
      });
      const projected = projectActivityPayload(projectActivityPayload(source));
      expect(projected.payload).toMatchObject({
        toolResultIsError: is_error === true,
        status: is_error ? "failed" : "completed",
      });
    },
  );

  it("keeps a bounded Codex command output summary", () => {
    const projected = projectActivityPayload(
      activity({
        itemType: "command_execution",
        data: {
          item: {
            command: "/bin/zsh -lc 'printf hello'",
            exitCode: 0,
            aggregatedOutput: `hello from codex\n${"x".repeat(5000)}`,
          },
        },
      }),
    );
    const data = (projected.payload as Record<string, unknown>).data as Record<string, unknown>;
    expect(data.item).toEqual({
      command: "/bin/zsh -lc 'printf hello'",
      exitCode: 0,
      aggregatedOutput: "hello from codex",
    });
    expect(JSON.stringify(projected.payload).length).toBeLessThan(500);
  });

  it("keeps preview normalization and fence-only fallback while scanning lines", () => {
    const preview = projectActivityPayload(
      activity({
        itemType: "command_execution",
        data: { rawOutput: `\`\`\`\n  actual\tresult  \n${"x".repeat(5000)}` },
      }),
    );
    const fences = projectActivityPayload(
      activity({
        itemType: "command_execution",
        data: { rawOutput: "```\r\n \t \n```\n" },
      }),
    );

    expect((preview.payload as { data: { rawOutput: unknown } }).data.rawOutput).toEqual({
      content: "actual result",
    });
    expect((fences.payload as { data: { rawOutput: unknown } }).data.rawOutput).toEqual({
      content: "2 lines",
    });
  });

  it("keeps bounded Claude and ACP command output summaries", () => {
    const claude = projectActivityPayload(
      activity({
        itemType: "command_execution",
        data: {
          command: "printf hello",
          rawOutput: { stdout: `hello from claude\n${"y".repeat(5000)}` },
        },
      }),
    );
    const acp = projectActivityPayload(
      activity({
        itemType: "command_execution",
        data: {
          command: "printf hello",
          content: [
            {
              type: "content",
              content: { type: "text", text: `hello from acp\n${"z".repeat(5000)}` },
            },
          ],
        },
      }),
    );

    const claudeData = (claude.payload as Record<string, unknown>).data as Record<string, unknown>;
    const acpData = (acp.payload as Record<string, unknown>).data as Record<string, unknown>;
    expect(claudeData.rawOutput).toEqual({ content: "hello from claude" });
    expect(acpData.rawOutput).toEqual({ content: "hello from acp" });
    expect(JSON.stringify(claude.payload).length).toBeLessThan(500);
    expect(JSON.stringify(acp.payload).length).toBeLessThan(500);
  });

  it("keeps bounded Claude command input and result summaries", () => {
    const claude = projectActivityPayload(
      activity({
        itemType: "command_execution",
        toolCallId: "claude-call-1",
        data: {
          toolName: "Bash",
          input: { command: "vp test run" },
          result: {
            type: "tool_result",
            content: [
              { type: "text", text: "tests passed" },
              { type: "text", text: "x".repeat(5_000) },
            ],
          },
        },
      }),
    );
    const openCode = projectActivityPayload(
      activity({
        itemType: "command_execution",
        toolCallId: "opencode-call-1",
        data: {
          tool: "bash",
          state: {
            status: "running",
            input: { command: "vp lint" },
            output: "x".repeat(5_000),
          },
        },
      }),
    );

    expect(claude.payload).toMatchObject({
      toolCallId: "claude-call-1",
      data: {
        toolName: "Bash",
        command: "vp test run",
        rawOutput: { content: "tests passed" },
      },
    });
    expect(openCode.payload).toMatchObject({
      toolCallId: "opencode-call-1",
      data: { command: "vp lint" },
    });
    expect(JSON.stringify(claude.payload).length).toBeLessThan(250);
    expect(JSON.stringify(openCode.payload).length).toBeLessThan(200);
  });

  it("keeps full Claude Read image paths through repeated projection", () => {
    const imagePath = `/workspace/${"nested folder/".repeat(16)}reference image.webp`;
    const projected = projectActivityPayload(
      activity({
        itemType: "dynamic_tool_call",
        detail: 'Read: {"file_path":"truncated..."}',
        data: {
          toolName: "Read",
          input: { file_path: imagePath },
          result: { content: "Image Size: 1280x720." },
        },
      }),
    );
    const projectedAgain = projectActivityPayload(projected);

    expect(projected.payload).toMatchObject({ data: { imagePath } });
    expect(projectedAgain.payload).toMatchObject({ data: { imagePath } });

    const textRead = projectActivityPayload(
      activity({
        itemType: "dynamic_tool_call",
        data: { toolName: "Read", input: { file_path: "/workspace/src/index.ts" } },
      }),
    );
    expect(textRead.payload).not.toMatchObject({ data: { imagePath: expect.anything() } });
  });

  it("slims Codex-shaped mcp_tool_call items to rendered fields plus a result summary", () => {
    const projected = projectActivityPayload(
      activity({
        itemType: "mcp_tool_call",
        data: {
          item: {
            type: "mcpToolCall",
            id: "item-1",
            tool: "fetch_pr",
            server: "github",
            status: "completed",
            arguments: { pr: 42 },
            durationMs: 1200,
            result: {
              content: [{ type: "text", text: `PR body line one\n${"x".repeat(5000)}` }],
              structuredContent: { huge: "y".repeat(5000) },
            },
            _meta: { internal: true },
          },
        },
      }),
    );
    const data = (projected.payload as Record<string, unknown>).data as Record<string, unknown>;
    const item = data.item as Record<string, unknown>;
    expect(item.tool).toBe("fetch_pr");
    expect(item.server).toBe("github");
    expect(item.arguments).toEqual({ pr: 42 });
    expect(item._meta).toBeUndefined();
    expect(item.result).toEqual({ content: "PR body line one" });
    expect(JSON.stringify(projected.payload).length).toBeLessThan(500);
  });

  it("slims Claude-shaped mcp_tool_call data (toolName/input/result block)", () => {
    const projected = projectActivityPayload(
      activity({
        itemType: "mcp_tool_call",
        data: {
          toolName: "mcp__github__fetch_pr",
          input: { pr: 42 },
          result: {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: [{ type: "text", text: `first line of output\n${"z".repeat(5000)}` }],
          },
        },
      }),
    );
    const data = (projected.payload as Record<string, unknown>).data as Record<string, unknown>;
    expect(data.toolName).toBe("mcp__github__fetch_pr");
    expect(data.input).toEqual({ pr: 42 });
    expect(data.result).toEqual({ content: "first line of output" });
    expect(JSON.stringify(projected.payload).length).toBeLessThan(500);
  });

  it.each([
    {
      item: {
        server: "t3-code",
        tool: "preview_open",
        result: { structuredContent: { url: "https://example.com/" } },
      },
    },
    {
      toolName: "mcp__t3-code__preview_navigate",
      result: { content: '{"url":"https://example.com/"}' },
    },
    { tool: "t3-code_preview_status", state: { output: '{"url":"https://example.com/"}' } },
    {
      toolName: "mcp__t3_code__preview_snapshot",
      result: {
        content: [
          { type: "text", text: '{"url":"https://example.com/"}' },
          { type: "text", text: "Snapshot text was bounded. Omitted: accessibilityTree." },
        ],
      },
    },
    {
      toolName: "mcp__t3-code__preview_click",
      result: { content: '{"toolIcon":{"_tag":"website","pageUrl":"https://example.com/"}}' },
    },
    {
      toolName: "mcp__t3_code__preview_snapshot",
      result: { content: '{"url":"https://example.com/"}\n{"accessibilityTree":"truncated' },
    },
    ...[false, true].map((truncated) => ({
      toolName: "mcp__t3_code__preview_snapshot",
      result: {
        content: JSON.stringify({
          content: [{ type: "text", text: '{"url":"https://example.com/"}' }],
          structuredContent: { url: "https://example.com/", visibleText: "page" },
        }).slice(0, truncated ? -5 : undefined),
      },
    })),
    ...[
      "type",
      "press",
      "scroll",
      "resize",
      "set_appearance",
      "evaluate",
      "wait_for",
      "recording_start",
      "recording_stop",
    ].map((action) => ({
      toolName: `mcp__t3_code__preview_${action}`,
      result: { content: '{"toolIcon":{"_tag":"website","pageUrl":"https://example.com/"}}' },
    })),
  ])("preserves the preview page favicon through result slimming", (data) => {
    const projected = projectActivityPayload(activity({ itemType: "mcp_tool_call", data }));
    const icon = { _tag: "website", pageUrl: "https://example.com/" };
    expect(projected.payload).toMatchObject({ toolIcon: icon });
    expect(projectActivityPayload(projected).payload).toMatchObject({ toolIcon: icon });
  });

  it.each([
    { toolName: "mcp__other__preview_open", result: { content: '{"url":"https://example.com/"}' } },
    {
      toolName: "mcp__t3-code__preview_evaluate",
      result: { content: '{"url":"https://example.com/"}' },
    },
    {
      toolName: "mcp__t3-code__preview_open",
      result: { isError: true, content: '{"url":"https://example.com/"}' },
    },
    { toolName: "mcp__t3-code__preview_open", result: { content: "malformed JSON" } },
    { toolName: "mcp__t3-code__preview_open", result: { content: '{"url":"about:blank"}' } },
  ])("keeps the fallback for unrelated tools, failed navigation, and missing page URLs", (data) => {
    expect(
      projectActivityPayload(activity({ itemType: "mcp_tool_call", data })).payload,
    ).not.toHaveProperty("toolIcon");
  });

  it("passes task lifecycle payloads (no data field) through untouched", () => {
    const source = activity({
      taskId: "task-9",
      title: "Audit auth",
      role: "explorer",
      model: "opus",
      effort: "high",
      workflowName: "audit-flow",
      phases: [{ index: 0, title: "Audit" }],
      typedUsage: { totalTokens: 1200 },
      runHandles: { runId: "run-1", scriptPath: "/tmp/wf.js" },
      timelineBypass: true,
    });
    const projected = projectActivityPayload(source);
    expect(projected.payload).toEqual(source.payload);
  });
});
