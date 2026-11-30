export const PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES = 32 * 1024;

/** A paste longer than either limit folds into a chip; the same limits as the Rust terminal. */
export const PASTED_TEXT_CHIP_MAX_LINES = 10;
export const PASTED_TEXT_CHIP_MAX_CHARS = 2_000;

const textEncoder = new TextEncoder();

export type PastedTextDisposition = "attachment" | "chip" | "inline";

export function isPasteAsTextShortcut(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  macPlatform: boolean,
): boolean {
  return (
    event.key.toLowerCase() === "v" &&
    event.shiftKey &&
    !event.altKey &&
    (macPlatform ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  );
}

/** `\r\n` and a lone `\r` become `\n`, so a chip holds what an inline paste would insert. */
export function normalizePastedLineEnds(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** Lines of a text; one final line end does not start another. */
export function pastedTextLineCount(rawText: string): number {
  const text = normalizePastedLineEnds(rawText);
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  let lines = 1;
  for (let index = body.indexOf("\n"); index !== -1; index = body.indexOf("\n", index + 1)) {
    lines += 1;
  }
  return lines;
}

/** Unicode characters, so an emoji or a Korean syllable counts once. */
function pastedTextCharCount(text: string): number {
  return Array.from(normalizePastedLineEnds(text)).length;
}

/** How a chip names a paste: lines for text of several lines, characters for one long line. */
export function pastedTextAmount(text: string): { unit: "lines" | "chars"; count: number } {
  const lines = pastedTextLineCount(text);
  return lines > 1
    ? { unit: "lines", count: lines }
    : { unit: "chars", count: pastedTextCharCount(text) };
}

/** The English chip label, such as "Pasted 143 lines" or "Pasted 2,345 chars". */
export function pastedTextChipLabel(text: string): string {
  const { unit, count } = pastedTextAmount(text);
  return `Pasted ${count.toLocaleString("en-US")} ${unit}`;
}

/**
 * Large clipboard text becomes a file so an agent can inspect it selectively.
 * The threshold is byte-based: character counts substantially understate the
 * context cost of some Unicode-heavy clipboard contents.
 *
 * Text below that size that is still long (see the limits above) becomes a chip when the
 * composer can hold one. Whitespace-only text is never worth a chip.
 */
export function pastedTextDisposition(input: {
  readonly text: string;
  readonly canAttach: boolean;
  readonly canFoldIntoChip?: boolean;
  readonly bypassAutoAttachment?: boolean;
  readonly wouldExceedInputLimit?: boolean;
}): PastedTextDisposition {
  if (input.bypassAutoAttachment || input.text.length === 0) {
    return "inline";
  }
  const attachmentSized =
    input.wouldExceedInputLimit ||
    input.text.length >= PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES ||
    textEncoder.encode(input.text).byteLength >= PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES;
  if (attachmentSized) {
    return input.canAttach ? "attachment" : "inline";
  }
  return input.canFoldIntoChip === true &&
    input.text.trim().length > 0 &&
    (pastedTextLineCount(input.text) > PASTED_TEXT_CHIP_MAX_LINES ||
      pastedTextCharCount(input.text) > PASTED_TEXT_CHIP_MAX_CHARS)
    ? "chip"
    : "inline";
}

/** Stable, human-readable names when a draft contains several folded pastes. */
export function nextPastedTextFileName(existingNames: ReadonlyArray<string>): string {
  const names = new Set(existingNames.map((name) => name.toLowerCase()));
  if (!names.has("pasted-text.txt")) {
    return "pasted-text.txt";
  }
  for (let sequence = 2; ; sequence += 1) {
    const candidate = `pasted-text-${sequence}.txt`;
    if (!names.has(candidate)) {
      return candidate;
    }
  }
}

export function replaceTextSelection(input: {
  readonly value: string;
  readonly selection: { readonly start: number; readonly end: number };
  readonly text: string;
}): { readonly value: string; readonly cursor: number } {
  const start = Math.max(0, Math.min(input.value.length, input.selection.start));
  const end = Math.max(start, Math.min(input.value.length, input.selection.end));
  return {
    value: `${input.value.slice(0, start)}${input.text}${input.value.slice(end)}`,
    cursor: start + input.text.length,
  };
}

export function wouldTextPasteExceedLimit(input: {
  readonly valueLength: number;
  readonly selection: { readonly start: number; readonly end: number };
  readonly textLength: number;
  readonly maxLength: number;
}): boolean {
  const start = Math.max(0, Math.min(input.valueLength, input.selection.start));
  const end = Math.max(start, Math.min(input.valueLength, input.selection.end));
  return input.valueLength - (end - start) + input.textLength > input.maxLength;
}
