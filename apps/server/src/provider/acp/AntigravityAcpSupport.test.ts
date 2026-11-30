import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ChatAttachment,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import {
  antigravityCliSessionMode,
  antigravityPermissionMode,
  applyAntigravityAcpModelSelection,
  buildAntigravityPrompt,
} from "./AntigravityAcpSupport.ts";

const modelConfig = {
  id: "model",
  name: "Model",
  type: "select",
  currentValue: "gemini-default",
  options: [
    { value: "gemini-default", name: "Gemini default" },
    { value: "gemini-saved", name: "Gemini saved" },
  ],
} satisfies EffectAcpSchema.SessionConfigOption;

function makeModelRuntime(
  initialConfigOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> = [modelConfig],
  failure?: EffectAcpErrors.AcpError,
  /** Agent 1.5 lists only the selected model's thinking levels, and none for a model without them. */
  levelsFor?: (model: string) => ReadonlyArray<string>,
) {
  let configOptions = initialConfigOptions;
  const selections: string[] = [];
  const selectValues = (configId: string) => {
    const option = configOptions.find((entry) => entry.id === configId);
    if (option?.type !== "select") return undefined;
    return option.options.flatMap((entry) =>
      "value" in entry ? [entry.value] : entry.options.map((nested) => nested.value),
    );
  };
  // Mirrors `AcpSessionRuntime.setConfigOption`, which refuses values the
  // advertised select does not offer.
  const validate = (configId: string, value: string) =>
    Effect.gen(function* () {
      if (failure) return yield* failure;
      const allowed = selectValues(configId);
      if (allowed && !allowed.includes(value)) {
        return yield* EffectAcpErrors.AcpRequestError.invalidParams(
          `Invalid value "${value}" for session config option "${configId}": expected one of ${allowed.join(", ")}`,
        );
      }
    });
  const setModel = Effect.fn("AntigravityAcpSupportTest.setModel")(function* (model: string) {
    yield* validate("model", model);
    selections.push(model);
    if (!levelsFor) return;
    const levels = levelsFor(model);
    configOptions = [
      ...configOptions.filter((option) => option.id !== "thinking_level"),
      ...(levels.length > 0
        ? [
            {
              id: "thinking_level",
              name: "Thinking Level",
              category: "thought_level",
              type: "select",
              currentValue: levels[0] ?? "",
              options: levels.map((value) => ({ value, name: value })),
            } satisfies EffectAcpSchema.SessionConfigOption,
          ]
        : []),
    ];
  });
  const setConfigOption = Effect.fn("AntigravityAcpSupportTest.setConfigOption")(function* (
    configId: string,
    value: string | boolean,
  ) {
    if (typeof value === "string") yield* validate(configId, value);
    selections.push(`${configId}=${value}`);
    return { configOptions };
  });
  return {
    runtime: {
      getConfigOptions: Effect.sync(() => configOptions),
      setModel,
      setConfigOption,
    },
    selections,
  };
}

describe("applyAntigravityAcpModelSelection", () => {
  const thinkingLevelConfigs = (model: string, level: string) =>
    [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: model,
        options: [{ value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" }],
      },
      {
        id: "thinking_level",
        name: "Thinking Level",
        category: "thought_level",
        type: "select",
        currentValue: level,
        options: [
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
        ],
      },
    ] satisfies ReadonlyArray<EffectAcpSchema.SessionConfigOption>;

  const v152ConfigOptions = [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "gemini-4-neon",
      options: [
        { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
        { value: "gemini-4-argon", name: "Gemini 4 Argon" },
        { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
        { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
        { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
        { value: "gemini-pro-orchestrator-argon", name: "Orchestrator (Argon)" },
        { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
        { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
        { value: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
        { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
      ],
    },
    {
      id: "thinking_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: "high",
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "XHigh" },
      ],
    },
  ] satisfies ReadonlyArray<EffectAcpSchema.SessionConfigOption>;

  const v152Models = {
    currentModelId: "gemini-4-neon-high",
    availableModels: [
      { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
      { modelId: "gemini-4-neon-xhigh", name: "Gemini 4 Neon (XHigh)" },
      { modelId: "gemini-4-neon-medium", name: "Gemini 4 Neon (Medium)" },
      { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
      { modelId: "gemini-4-carbon-medium", name: "Gemini 4 Carbon (Medium)" },
      { modelId: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
      { modelId: "gemini-4-carbon-low", name: "Gemini 4 Carbon (Low)" },
      { modelId: "gemini-4-argon-medium", name: "Gemini 4 Argon (Medium)" },
      { modelId: "gemini-4-argon-high", name: "Gemini 4 Argon (High)" },
      { modelId: "gemini-4-argon-low", name: "Gemini 4 Argon (Low)" },
      { modelId: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
      { modelId: "gemini-4-hydrogen-xhigh", name: "Gemini 4 Hydrogen (XHigh)" },
      { modelId: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen (Medium)" },
      { modelId: "gemini-4-hydrogen-low", name: "Gemini 4 Hydrogen (Low)" },
      { modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
      { modelId: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
      { modelId: "gemini-pro-orchestrator-argon", name: "Orchestrator (Argon)" },
      { modelId: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" },
      { modelId: "gemini-3.8-flash-medium", name: "Gemini 3.8 Flash (Medium)" },
      { modelId: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" },
      { modelId: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
      { modelId: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)" },
      { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
      { modelId: "claude-sonnet-5-5-low", name: "Claude Sonnet 5.5 (Low)" },
      { modelId: "claude-sonnet-5-5-medium", name: "Claude Sonnet 5.5 (Medium)" },
      { modelId: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
      { modelId: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
    ],
  } satisfies EffectAcpSchema.SessionModelState;

  it.effect.each([
    ["claude-opus-5-5-high", ["claude-opus-5-5", "thinking_level=high"]],
    ["gemini-4-neon-high", ["gemini-4-neon", "thinking_level=high"]],
    ["gpt-oss-120b-medium", ["gpt-oss-120b-medium"]],
    ["gemini-pro-orchestrator", ["gemini-pro-orchestrator"]],
    ["gemini-pro-orchestrator-neon", ["gemini-pro-orchestrator-neon"]],
  ] as const)(
    "applies %s as the agent's model and thinking level settings",
    ([requested, expected]) =>
      Effect.gen(function* () {
        const { runtime, selections } = makeModelRuntime(v152ConfigOptions);
        const model = yield* applyAntigravityAcpModelSelection({
          runtime,
          models: v152Models,
          model: requested,
          mapError: (cause) => cause,
        });

        expect(model).toBe(requested);
        expect(selections).toEqual(expected);
      }),
  );

  it.effect("sets a thinking level the agent lists only after the model changes", () =>
    Effect.gen(function* () {
      // A model without thinking levels is selected, so the agent lists no level option yet.
      const { runtime, selections } = makeModelRuntime(
        v152ConfigOptions.flatMap((option) =>
          option.id === "model" ? [{ ...option, currentValue: "gpt-oss-120b-medium" }] : [],
        ),
        undefined,
        (model) => (model === "claude-opus-5-5" ? ["low", "medium", "high"] : []),
      );
      const apply = (model: string) =>
        applyAntigravityAcpModelSelection({
          runtime,
          models: v152Models,
          model,
          mapError: (cause) => cause,
        });

      expect(yield* apply("claude-opus-5-5-high")).toBe("claude-opus-5-5-high");
      expect(yield* apply("gpt-oss-120b-medium")).toBe("gpt-oss-120b-medium");
      expect(selections).toEqual(["claude-opus-5-5", "thinking_level=high", "gpt-oss-120b-medium"]);
    }),
  );

  it.effect.each([
    "gemini-4-carbon-xhigh",
    "gpt-oss-120b-medium-low",
    "claude-opus-5-5-xhigh",
    "gemini-pro-orchestrator-high",
    "gemini-removed",
  ])("rejects %s when absent from the exact model list", (requested) =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime(v152ConfigOptions);
      const error = yield* applyAntigravityAcpModelSelection({
        runtime,
        models: v152Models,
        model: requested,
        mapError: (cause) => cause,
      }).pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        code: -32602,
        errorMessage: `Antigravity model '${requested}' is unavailable for this Google account. Select an available model.`,
      });
      expect(selections).toEqual([]);
    }),
  );

  it.effect("resolves the default alias against the exact model list", () =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime(v152ConfigOptions);
      const selected = yield* applyAntigravityAcpModelSelection({
        runtime,
        models: v152Models,
        model: ANTIGRAVITY_DEFAULT_MODEL,
        defaultModel: "claude-opus-5-5-high",
        mapError: (cause) => cause,
      });
      expect(selected).toBe("claude-opus-5-5-high");
      expect(selections).toEqual(["claude-opus-5-5", "thinking_level=high"]);

      const { runtime: other, selections: otherSelections } = makeModelRuntime(v152ConfigOptions);
      const fallback = yield* applyAntigravityAcpModelSelection({
        runtime: other,
        models: v152Models,
        model: ANTIGRAVITY_DEFAULT_MODEL,
        defaultModel: "gemini-4-carbon-xhigh",
        mapError: (cause) => cause,
      });
      expect(fallback).toBe("gemini-4-neon-high");
      expect(otherSelections).toEqual([]);
    }),
  );

  it.effect("selects a combined model and thinking level on agent 1.4", () =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime(
        thinkingLevelConfigs("gemini-3.8-flash", "low"),
      );
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: "gemini-3.8-flash-high",
        mapError: (cause) => cause,
      });

      expect(model).toBe("gemini-3.8-flash-high");
      expect(selections).toEqual(["gemini-3.8-flash", "thinking_level=high"]);
    }),
  );

  it.effect("reapplies both settings for an explicit combined selection on the current model", () =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime(
        thinkingLevelConfigs("gemini-3.8-flash", "high"),
      );
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: "gemini-3.8-flash-high",
        mapError: (cause) => cause,
      });

      expect(model).toBe("gemini-3.8-flash-high");
      expect(selections).toEqual(["gemini-3.8-flash", "thinking_level=high"]);
    }),
  );

  it.effect("keeps the agent's current combined model for the default alias on agent 1.4", () =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime(
        thinkingLevelConfigs("gemini-3.8-flash", "high"),
      );
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: ANTIGRAVITY_DEFAULT_MODEL,
        defaultModel: "gemini-3.8-flash-high",
        mapError: (cause) => cause,
      });

      expect(model).toBe("gemini-3.8-flash-high");
      expect(selections).toEqual([]);
    }),
  );

  it.effect("restores the saved model instead of the cold-resume default", () =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime();
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: "gemini-saved",
        mapError: (cause) => cause,
      });

      expect(model).toBe("gemini-saved");
      expect(selections).toEqual(["gemini-saved"]);
    }),
  );

  it.effect("reapplies an explicit selection even when setup reports the same model", () =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime([
        { ...modelConfig, currentValue: "gemini-saved" },
      ]);
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: "gemini-saved",
        mapError: (cause) => cause,
      });

      expect(model).toBe("gemini-saved");
      expect(selections).toEqual(["gemini-saved"]);
    }),
  );

  it.effect.each([undefined, null, ANTIGRAVITY_DEFAULT_MODEL])(
    "uses the native default for %s without sending an internal model ID",
    (requestedModel) =>
      Effect.gen(function* () {
        const { runtime, selections } = makeModelRuntime();
        const model = yield* applyAntigravityAcpModelSelection({
          runtime,
          model: requestedModel,
          mapError: (cause) => cause,
        });

        expect(model).toBe("gemini-default");
        expect(selections).toEqual([]);
      }),
  );

  it.effect("selects the manifest default for the alias when the account offers it", () =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime();
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: ANTIGRAVITY_DEFAULT_MODEL,
        defaultModel: "gemini-saved",
        mapError: (cause) => cause,
      });
      expect(model).toBe("gemini-saved");
      expect(selections).toEqual(["gemini-saved"]);

      const { runtime: other, selections: otherSelections } = makeModelRuntime();
      const fallback = yield* applyAntigravityAcpModelSelection({
        runtime: other,
        model: ANTIGRAVITY_DEFAULT_MODEL,
        defaultModel: "gemini-not-offered",
        mapError: (cause) => cause,
      });
      expect(fallback).toBe("gemini-default");
      expect(otherSelections).toEqual([]);
    }),
  );

  it.effect.each(["gemini-removed", "Gemini saved", "gemini-saved[reasoning=high]"])(
    "rejects unavailable or non-native model ID %s without selecting a fallback",
    (model) =>
      Effect.gen(function* () {
        const { runtime, selections } = makeModelRuntime();
        const error = yield* applyAntigravityAcpModelSelection({
          runtime,
          model,
          mapError: (cause) => cause,
        }).pipe(Effect.flip);

        expect(error).toMatchObject({
          _tag: "AcpRequestError",
          code: -32602,
          errorMessage: expect.stringContaining(`'${model}' is unavailable`),
        });
        expect(selections).toEqual([]);
      }),
  );

  it.effect("accepts exact model IDs from grouped native options", () =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime([
        {
          ...modelConfig,
          options: [{ group: "gemini", name: "Gemini", options: modelConfig.options }],
        },
      ]);
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: "gemini-saved",
        mapError: (cause) => cause,
      });

      expect(model).toBe("gemini-saved");
      expect(selections).toEqual(["gemini-saved"]);
    }),
  );

  it.effect("reports a native model-selection failure through the adapter error mapper", () =>
    Effect.gen(function* () {
      const nativeError = EffectAcpErrors.AcpRequestError.invalidParams("Model access changed.");
      const { runtime } = makeModelRuntime([modelConfig], nativeError);
      const error = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: "gemini-saved",
        mapError: (cause) => ({ operation: "select-model", cause }),
      }).pipe(Effect.flip);

      expect(error).toEqual({ operation: "select-model", cause: nativeError });
    }),
  );
});

describe("antigravityPermissionMode", () => {
  it.each([
    { runtimeMode: "approval-required", nativeMode: "default" },
    { runtimeMode: "auto", nativeMode: "default" },
    { runtimeMode: "auto-accept-edits", nativeMode: "auto_edit" },
    { runtimeMode: "full-access", nativeMode: "yolo" },
  ] satisfies ReadonlyArray<{ runtimeMode: RuntimeMode; nativeMode: string }>)(
    "maps $runtimeMode to $nativeMode",
    ({ runtimeMode, nativeMode }) => {
      expect(antigravityPermissionMode(runtimeMode)).toBe(nativeMode);
    },
  );
});

describe("antigravityCliSessionMode", () => {
  const cliModes = {
    currentModeId: "default",
    availableModes: ["default", "accept-edits", "auto", "plan"].map((id) => ({ id, name: id })),
  };

  it.each([
    { requested: "yolo", sent: "auto" },
    { requested: "auto_edit", sent: "accept-edits" },
    { requested: "default", sent: "default" },
    { requested: "plan", sent: "plan" },
    { requested: "unknown", sent: "default" },
  ])("sends $sent for $requested", ({ requested, sent }) => {
    expect(antigravityCliSessionMode(requested, cliModes)).toBe(sent);
  });

  it("falls back to default when the CLI advertises no closer mode", () => {
    const onlyDefault = { ...cliModes, availableModes: [{ id: "default", name: "Default" }] };
    expect(antigravityCliSessionMode("yolo", onlyDefault)).toBe("default");
    expect(antigravityCliSessionMode("auto_edit", undefined)).toBe("default");
  });
});

const imageAttachment = {
  type: "image",
  id: "thread-00000000-0000-4000-8000-000000000001",
  name: "screen.png",
  mimeType: "image/png",
  sizeBytes: 1,
} satisfies ChatAttachment;

const textAttachment = {
  type: "file",
  id: "thread-00000000-0000-4000-8000-000000000002-tsx",
  name: "example.tsx",
  mimeType: "application/octet-stream",
  sizeBytes: 1,
} satisfies ChatAttachment;

const pdfAttachment = {
  type: "file",
  id: "thread-00000000-0000-4000-8000-000000000003-pdf",
  name: "report.pdf",
  mimeType: "application/pdf",
  sizeBytes: 1,
} satisfies ChatAttachment;

const makeAttachmentFixture = Effect.fn("AntigravityAcpSupportTest.makeAttachmentFixture")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const attachmentsDir = yield* fs.makeTempDirectoryScoped({
      prefix: "t3-antigravity-attachments-",
    });
    const write = Effect.fn("AntigravityAcpSupportTest.writeAttachment")(function* (
      attachment: ChatAttachment,
      content: string | Uint8Array,
    ) {
      const filePath = resolveAttachmentPath({ attachmentsDir, attachment });
      if (filePath === null) throw new Error("Invalid test attachment path.");
      if (typeof content === "string") yield* fs.writeFileString(filePath, content);
      else yield* fs.writeFile(filePath, content);
      return { filePath, uri: (yield* path.toFileUrl(filePath)).href };
    });
    return { fs, attachmentsDir, write };
  },
);

it.layer(NodeServices.layer)("buildAntigravityPrompt", (it) => {
  it.effect("sends image bytes as native image content alongside the user prompt", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const bytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY9kAAAAASUVORK5CYII=",
        "base64",
      );
      yield* fixture.write(imageAttachment, bytes);
      const prompt = yield* buildAntigravityPrompt({
        input: "  Explain this image.  ",
        attachments: [imageAttachment],
        attachmentsDir: fixture.attachmentsDir,
      });

      expect(prompt).toEqual([
        { type: "text", text: "Explain this image." },
        { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
      ]);
    }),
  );

  it.effect("embeds UTF-8 code from the selected environment and keeps the upload in place", () =>
    Effect.gen(function* () {
      const selectedEnvironment = yield* makeAttachmentFixture();
      const otherEnvironment = yield* makeAttachmentFixture();
      const source = '  const name = "caf\u00e9";\n';
      const upload = yield* selectedEnvironment.write(textAttachment, source);
      yield* otherEnvironment.write(textAttachment, "Different environment.");
      const prompt = yield* buildAntigravityPrompt({
        input: undefined,
        attachments: [textAttachment],
        attachmentsDir: selectedEnvironment.attachmentsDir,
      });

      expect(prompt).toEqual([
        {
          type: "resource",
          resource: { uri: upload.uri, mimeType: "application/octet-stream", text: source },
        },
      ]);
      expect(yield* selectedEnvironment.fs.readFileString(upload.filePath)).toBe(source);
      expect(
        yield* selectedEnvironment.fs.readDirectory(selectedEnvironment.attachmentsDir),
      ).toHaveLength(1);
    }),
  );

  it.effect("keeps folded clipboard text out of native context", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const pastedText = {
        ...textAttachment,
        name: "pasted-text.txt",
        mimeType: "text/plain",
        source: { _tag: "pasted-text" as const },
      } satisfies ChatAttachment;
      yield* fixture.write(pastedText, "A very large crash report");

      const prompt = yield* buildAntigravityPrompt({
        input: "Inspect the pasted text only as needed.",
        attachments: [pastedText],
        attachmentsDir: fixture.attachmentsDir,
      });

      expect(prompt).toEqual([{ type: "text", text: "Inspect the pasted text only as needed." }]);
    }),
  );

  it.effect("rejects missing folded clipboard text", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const pastedText = {
        ...textAttachment,
        name: "pasted-text.txt",
        mimeType: "text/plain",
        source: { _tag: "pasted-text" as const },
      } satisfies ChatAttachment;

      const error = yield* buildAntigravityPrompt({
        input: "Inspect the pasted text only as needed.",
        attachments: [pastedText],
        attachmentsDir: fixture.attachmentsDir,
      }).pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        code: -32602,
        errorMessage: "Could not read attachment 'pasted-text.txt'.",
      });
    }),
  );

  it.effect.each([
    { name: "archive.zip", mimeType: "application/zip" },
    { name: "clip.mp4", mimeType: "video/mp4" },
    { name: "recording.aiff", mimeType: "audio/aiff" },
    { name: "large.pdf", mimeType: "application/pdf", sizeBytes: 75_000_000 },
    { name: "large.txt", mimeType: "text/plain", sizeBytes: 1024 * 1024 + 1 },
    { name: "large.wav", mimeType: "audio/wav", sizeBytes: 20 * 1024 * 1024 + 1 },
  ])("keeps $name as a file path without reading or spending the native media budget", (file) =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const attachment = { ...textAttachment, sizeBytes: 50 * 1024 * 1024, ...file };
      const upload = yield* fixture.write(attachment, "");
      yield* fixture.fs.truncate(upload.filePath, attachment.sizeBytes);
      const pdf = yield* fixture.write(pdfAttachment, "");
      yield* fixture.fs.truncate(pdf.filePath, 50 * 1024 * 1024);
      const input = `Inspect the file at ${upload.filePath}`;
      const prompt = yield* buildAntigravityPrompt({
        input,
        attachments: [attachment, pdfAttachment],
        attachmentsDir: fixture.attachmentsDir,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fixture.fs,
          stream: () => {
            throw new Error("Path attachments must not be read into the prompt");
          },
        }),
      );
      expect(prompt).toEqual([
        { type: "text", text: input },
        { type: "resource_link", uri: pdf.uri, name: "report.pdf", mimeType: "application/pdf" },
      ]);
    }),
  );

  it.effect("sends supported audio files as native audio content", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const audioAttachment = {
        ...textAttachment,
        id: "recording-1",
        name: "recording.wav",
        mimeType: "audio/wav",
      } satisfies ChatAttachment;
      const bytes = Buffer.from("RIFF....WAVEfmt ", "latin1");
      yield* fixture.write(audioAttachment, bytes);
      const prompt = yield* buildAntigravityPrompt({
        input: "Transcribe this.",
        attachments: [audioAttachment],
        attachmentsDir: fixture.attachmentsDir,
      });

      expect(prompt).toEqual([
        { type: "text", text: "Transcribe this." },
        { type: "audio", data: bytes.toString("base64"), mimeType: "audio/wav" },
      ]);
    }),
  );

  it.effect("uses a PDF file resource link without copying or reading its bytes", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const upload = yield* fixture.write(pdfAttachment, "%PDF-1.7\n");
      const forbidFileAccess = () =>
        Effect.die("PDF prompt construction must only inspect the file.");
      const prompt = yield* buildAntigravityPrompt({
        input: undefined,
        attachments: [pdfAttachment],
        attachmentsDir: fixture.attachmentsDir,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fixture.fs,
          readFile: forbidFileAccess,
          writeFile: forbidFileAccess,
          writeFileString: forbidFileAccess,
          copyFile: forbidFileAccess,
          copy: forbidFileAccess,
          rename: forbidFileAccess,
        }),
      );

      expect(prompt).toEqual([
        { type: "resource_link", uri: upload.uri, name: "report.pdf", mimeType: "application/pdf" },
      ]);
    }),
  );

  it.effect.each([
    { ...imageAttachment, name: "animation.gif", mimeType: "image/gif" },
  ] satisfies ReadonlyArray<ChatAttachment>)(
    "rejects $name instead of silently dropping it from a valid prompt",
    (attachment) =>
      Effect.gen(function* () {
        const fixture = yield* makeAttachmentFixture();
        yield* fixture.write(imageAttachment, new Uint8Array([1, 2, 3]));
        const error = yield* buildAntigravityPrompt({
          input: "Analyze every attachment.",
          attachments: [imageAttachment, attachment],
          attachmentsDir: fixture.attachmentsDir,
        }).pipe(Effect.flip);

        expect(error).toMatchObject({
          _tag: "AcpRequestError",
          code: -32602,
          errorMessage: expect.stringContaining(`does not support '${attachment.name}'`),
        });
      }),
  );

  it.effect("rejects oversized images using file size instead of upload metadata", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const upload = yield* fixture.write(imageAttachment, "");
      yield* fixture.fs.truncate(upload.filePath, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1);
      const error = yield* buildAntigravityPrompt({
        input: "Read this attachment.",
        attachments: [imageAttachment],
        attachmentsDir: fixture.attachmentsDir,
      }).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        code: -32602,
        errorMessage: expect.stringContaining("'screen.png' is too large"),
      });
    }),
  );

  it.effect("keeps PDF overflow on the file-path route", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const secondAttachment = {
        ...pdfAttachment,
        id: `${pdfAttachment.id}-second`,
        name: "second.pdf",
      };
      const first = yield* fixture.write(pdfAttachment, "");
      const second = yield* fixture.write(secondAttachment, "");
      yield* fixture.fs.truncate(first.filePath, (50 * 1024 * 1024) / 2);
      yield* fixture.fs.truncate(second.filePath, (50 * 1024 * 1024) / 2);
      const input = {
        input: `Read ${first.filePath} and ${second.filePath}`,
        attachments: [pdfAttachment, secondAttachment],
        attachmentsDir: fixture.attachmentsDir,
      };
      const prompt = yield* buildAntigravityPrompt(input);
      expect(prompt).toEqual([
        { type: "text", text: input.input },
        {
          type: "resource_link",
          uri: first.uri,
          name: "report.pdf",
          mimeType: "application/pdf",
        },
        {
          type: "resource_link",
          uri: second.uri,
          name: "second.pdf",
          mimeType: "application/pdf",
        },
      ]);

      yield* fixture.fs.truncate(second.filePath, (50 * 1024 * 1024) / 2 + 1);
      expect(yield* buildAntigravityPrompt(input)).toEqual([
        { type: "text", text: input.input },
        {
          type: "resource_link",
          uri: first.uri,
          name: "report.pdf",
          mimeType: "application/pdf",
        },
      ]);
    }),
  );

  it.effect("still rejects images when the native budget is full", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const pdf = yield* fixture.write(pdfAttachment, "");
      yield* fixture.fs.truncate(pdf.filePath, 50 * 1024 * 1024);
      yield* fixture.write(imageAttachment, new Uint8Array([1]));
      const error = yield* buildAntigravityPrompt({
        input: "Inspect both attachments.",
        attachments: [pdfAttachment, imageAttachment],
        attachmentsDir: fixture.attachmentsDir,
      }).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        errorMessage: expect.stringContaining("'screen.png' is too large"),
      });
    }),
  );

  it.effect("rejects aggregate overflow when a text upload grows after its size check", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const pdf = yield* fixture.write(pdfAttachment, "");
      const text = yield* fixture.write(textAttachment, "a");
      yield* fixture.fs.truncate(pdf.filePath, 50 * 1024 * 1024 - 1);
      const error = yield* buildAntigravityPrompt({
        input: undefined,
        attachments: [pdfAttachment, textAttachment],
        attachmentsDir: fixture.attachmentsDir,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fixture.fs,
          stat: Effect.fn("AntigravityAcpSupportTest.growAfterStat")(function* (filePath: string) {
            const info = yield* fixture.fs.stat(filePath);
            if (filePath === text.filePath) {
              yield* fixture.fs.writeFileString(filePath, "ab");
            }
            return info;
          }),
        }),
        Effect.flip,
      );

      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        code: -32602,
        errorMessage: "Attachment 'example.tsx' changed while being read and is too large.",
      });
    }),
  );

  it.effect.each([
    { bytes: new Uint8Array([0xff, 0xfe, 0x61]), message: "is not a UTF-8 text file" },
    { bytes: new Uint8Array([0x61, 0, 0x62]), message: "contains binary data" },
  ])("rejects binary data disguised as code: $message", ({ bytes, message }) =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      yield* fixture.write(textAttachment, bytes);
      const error = yield* buildAntigravityPrompt({
        input: undefined,
        attachments: [textAttachment],
        attachmentsDir: fixture.attachmentsDir,
      }).pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        code: -32602,
        errorMessage: expect.stringContaining(message),
      });
    }),
  );

  it.effect("reports a missing upload instead of sending only the remaining text", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const error = yield* buildAntigravityPrompt({
        input: "Read this image.",
        attachments: [imageAttachment],
        attachmentsDir: fixture.attachmentsDir,
      }).pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        code: -32602,
        errorMessage: "Could not read attachment 'screen.png'.",
      });
    }),
  );

  it.effect("rejects an empty turn", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const error = yield* buildAntigravityPrompt({
        input: "  ",
        attachments: [],
        attachmentsDir: fixture.attachmentsDir,
      }).pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        code: -32602,
        errorMessage: "A turn requires text or supported attachments.",
      });
    }),
  );
});
