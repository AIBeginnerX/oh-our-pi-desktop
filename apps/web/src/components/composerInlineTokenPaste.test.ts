import { encodeComposerContextClipboardHtml } from "@t3tools/shared/composerContextClipboard";
import { describe, expect, it } from "vite-plus/test";

import { importPastedComposerText } from "./composerInlineTokenPaste";

describe("importPastedComposerText", () => {
  it("restores the chip, not the expanded text, when a pasted-text copy is pasted back", () => {
    const link = "[Pasted 12 lines](t3-context://v1/pasted-text/pasted-text_p1)";
    const full = "a < b\n& c\n".repeat(6);
    const fragment = JSON.stringify({
      version: 1,
      source: { environmentId: "env" },
      records: [
        {
          version: 1,
          contextId: "pasted-text_p1",
          kind: "pasted-text",
          label: "Pasted 12 lines",
          text: full,
        },
      ],
    });
    const clipboard = new Map([
      ["text/plain", `see ${full}`],
      ["text/html", encodeComposerContextClipboardHtml(`see ${link}`, fragment)],
    ]);

    const text = importPastedComposerText(
      { getData: (type) => clipboard.get(type) ?? "" },
      () => new Map([["pasted-text_p1", "pasted-text_p2"]]),
    );

    expect(text).toBe("see [Pasted 12 lines](t3-context://v1/pasted-text/pasted-text_p2)");
  });

  it("keeps the chip when the draft already holds the copied pasted text", () => {
    const link = "[Pasted 12 lines](t3-context://v1/pasted-text/pasted-text_p1)";
    const full = "line\n".repeat(12);
    const fragment = JSON.stringify({
      version: 1,
      source: { environmentId: "env" },
      records: [
        {
          version: 1,
          contextId: "pasted-text_p1",
          kind: "pasted-text",
          label: "Pasted 12 lines",
          text: full,
        },
      ],
    });
    const clipboard = new Map([
      ["text/plain", full],
      ["text/html", encodeComposerContextClipboardHtml(link, fragment)],
    ]);

    // The draft has the same record, so the import gives it no new id.
    const text = importPastedComposerText(
      { getData: (type) => clipboard.get(type) ?? "" },
      () => new Map(),
    );

    expect(text).toBe(link);
  });

  it("pastes the full text when the clipboard lost its HTML flavor", () => {
    const full = "line\n".repeat(12);
    const clipboard = new Map([["text/plain", full]]);

    const text = importPastedComposerText(
      { getData: (type) => clipboard.get(type) ?? "" },
      () => new Map(),
    );

    expect(text).toBe(full);
  });
});
