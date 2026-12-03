import { describe, expect, it } from "vite-plus/test";

import {
  nextPastedTextFileName,
  PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES,
  isPasteAsTextShortcut,
  normalizePastedLineEnds,
  pastedTextChipLabel,
  pastedTextDisposition,
  pastedTextLineCount,
  replaceTextSelection,
  wouldTextPasteExceedLimit,
} from "./textPaste.ts";

describe("pasted text disposition", () => {
  it("keeps ordinary text inline and folds at the 32 KiB boundary", () => {
    expect(
      pastedTextDisposition({
        text: "x".repeat(PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES - 1),
        canAttach: true,
      }),
    ).toBe("inline");
    expect(
      pastedTextDisposition({
        text: "x".repeat(PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES),
        canAttach: true,
      }),
    ).toBe("attachment");
  });

  it("measures UTF-8 bytes instead of UTF-16 characters", () => {
    const text = "🙂".repeat(PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES / 4);
    expect(text.length).toBeLessThan(PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES);
    expect(pastedTextDisposition({ text, canAttach: true })).toBe("attachment");
  });

  it("keeps text inline for the explicit bypass or without attachment support", () => {
    const text = "x".repeat(PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES);
    expect(pastedTextDisposition({ text, canAttach: true, bypassAutoAttachment: true })).toBe(
      "inline",
    );
    expect(pastedTextDisposition({ text, canAttach: false })).toBe("inline");
  });

  it("folds a smaller paste when the resulting prompt would exceed the input limit", () => {
    expect(
      pastedTextDisposition({
        text: "small paste",
        canAttach: true,
        wouldExceedInputLimit: true,
      }),
    ).toBe("attachment");
  });
});

describe("pasted text chip", () => {
  const lines = (count: number) => Array.from({ length: count }, () => "x").join("\n");
  const chip = (text: string, extra?: { bypassAutoAttachment?: boolean }) =>
    pastedTextDisposition({ text, canAttach: true, canFoldIntoChip: true, ...extra });

  it("folds past ten lines or 2,000 characters and not at the limits", () => {
    expect(chip(lines(10))).toBe("inline");
    expect(chip(lines(11))).toBe("chip");
    expect(chip("a".repeat(2_000))).toBe("inline");
    expect(chip("a".repeat(2_001))).toBe("chip");
  });

  it("does not count a final line end as a line", () => {
    expect(pastedTextLineCount(`${lines(10)}\n`)).toBe(10);
    expect(chip(`${lines(10)}\n`)).toBe("inline");
    expect(chip(`${lines(11)}\n`)).toBe("chip");
  });

  it("normalizes line ends before counting, so CRLF and lone CR count like LF", () => {
    expect(normalizePastedLineEnds("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
    expect(pastedTextLineCount(lines(11).replaceAll("\n", "\r\n"))).toBe(11);
    expect(pastedTextLineCount(lines(11).replaceAll("\n", "\r"))).toBe(11);
    expect(chip(lines(11).replaceAll("\n", "\r"))).toBe("chip");
    expect(chip(`${lines(10).replaceAll("\n", "\r\n")}\r\n`)).toBe("inline");
    expect(pastedTextChipLabel("a".repeat(1_000) + "\r\n" + "b".repeat(1_000))).toBe(
      "Pasted 2 lines",
    );
  });

  it("counts characters, not bytes", () => {
    expect(chip("가".repeat(2_000))).toBe("inline");
    expect(chip("가".repeat(2_001))).toBe("chip");
    expect(chip("🙂".repeat(2_000))).toBe("inline");
  });

  it("keeps the user's way out and the cases that cannot hold a chip", () => {
    const long = lines(50);
    expect(chip(long, { bypassAutoAttachment: true })).toBe("inline");
    expect(pastedTextDisposition({ text: long, canAttach: true })).toBe("inline");
    expect(pastedTextDisposition({ text: long, canAttach: true, canFoldIntoChip: false })).toBe(
      "inline",
    );
  });

  it("keeps whitespace-only text inline unless it is attachment-sized", () => {
    expect(chip("\n".repeat(30))).toBe("inline");
    expect(chip(" ".repeat(2_500))).toBe("inline");
    expect(chip(" ".repeat(PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES))).toBe("attachment");
  });

  it("leaves a very large paste to the file path", () => {
    expect(chip("x".repeat(PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES))).toBe("attachment");
    expect(
      pastedTextDisposition({
        text: lines(50),
        canAttach: true,
        canFoldIntoChip: true,
        wouldExceedInputLimit: true,
      }),
    ).toBe("attachment");
  });

  it("names lines for several lines and characters for one long line, with grouping", () => {
    expect(pastedTextChipLabel(lines(143))).toBe("Pasted 143 lines");
    expect(pastedTextChipLabel("a".repeat(2_345))).toBe("Pasted 2,345 chars");
    expect(pastedTextChipLabel(lines(1_234))).toBe("Pasted 1,234 lines");
    expect(pastedTextChipLabel(`${"a".repeat(3_000)}\n`)).toBe("Pasted 3,001 chars");
  });
});

describe("pasted text attachment names", () => {
  it("uses the first available readable sequence", () => {
    expect(nextPastedTextFileName([])).toBe("pasted-text.txt");
    expect(nextPastedTextFileName(["PASTED-TEXT.TXT", "pasted-text-2.txt"])).toBe(
      "pasted-text-3.txt",
    );
  });
});

describe("paste-as-text shortcut", () => {
  it.each([
    { metaKey: true, ctrlKey: false, macPlatform: true },
    { metaKey: false, ctrlKey: true, macPlatform: false },
  ])("accepts the platform modifier with Shift", ({ metaKey, ctrlKey, macPlatform }) => {
    expect(
      isPasteAsTextShortcut(
        {
          key: "V",
          metaKey,
          ctrlKey,
          shiftKey: true,
          altKey: false,
        },
        macPlatform,
      ),
    ).toBe(true);
  });

  it("does not claim ordinary or alternate paste chords", () => {
    expect(
      isPasteAsTextShortcut(
        {
          key: "v",
          metaKey: true,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
        },
        true,
      ),
    ).toBe(false);
    expect(
      isPasteAsTextShortcut(
        {
          key: "v",
          metaKey: true,
          ctrlKey: false,
          shiftKey: true,
          altKey: true,
        },
        true,
      ),
    ).toBe(false);
  });

  it("rejects the other platform's modifier", () => {
    const event = {
      key: "v",
      metaKey: false,
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
    };
    expect(isPasteAsTextShortcut(event, true)).toBe(false);
    expect(isPasteAsTextShortcut({ ...event, metaKey: true, ctrlKey: false }, false)).toBe(false);
  });
});

describe("text paste insertion", () => {
  it("replaces the selected range and returns the collapsed cursor", () => {
    expect(
      replaceTextSelection({
        value: "before old after",
        selection: { start: 7, end: 10 },
        text: "new",
      }),
    ).toEqual({ value: "before new after", cursor: 10 });
  });

  it("clamps stale native selections", () => {
    expect(
      replaceTextSelection({ value: "abc", selection: { start: 20, end: 30 }, text: "!" }),
    ).toEqual({ value: "abc!", cursor: 4 });
  });

  it("measures the replacement value after removing the selected range", () => {
    expect(
      wouldTextPasteExceedLimit({
        value: "x".repeat(100),
        selection: { start: 40, end: 80 },
        text: "x".repeat(30),
        maxLength: 100,
      }),
    ).toBe(false);
    expect(
      wouldTextPasteExceedLimit({
        value: "x".repeat(100),
        selection: { start: 40, end: 80 },
        text: "x".repeat(41),
        maxLength: 100,
      }),
    ).toBe(true);
  });

  it("counts only the pasted-text chips left after replacing the selection", () => {
    const selectedChip = "[Pasted 80 chars](selected)";
    const remainingChip = "[Pasted 95 chars](remaining)";
    const input = {
      value: selectedChip + remainingChip,
      selection: { start: 0, end: selectedChip.length },
      maxLength: 100,
      expand: (value: string) =>
        value.replace(selectedChip, "s".repeat(80)).replace(remainingChip, "r".repeat(95)),
    };
    expect(wouldTextPasteExceedLimit({ ...input, text: "short" })).toBe(false);
    expect(wouldTextPasteExceedLimit({ ...input, text: "longer" })).toBe(true);
  });
});
