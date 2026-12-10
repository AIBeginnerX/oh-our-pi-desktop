/**
 * Validation of the text a "view and suggest" device proposes. The server enforces it before the
 * text is stored; clients call the same function to explain a refusal while the user types.
 *
 * The text becomes the prompt of an agent turn once the owner approves it, so it is held to plain
 * visible text: nothing a reader could not see in the approval card, and nothing the composer or
 * the provider would read as a command.
 */

import {
  CONTEXT_ENTRY_TAG,
  CONTEXT_ENVELOPE_TAG,
  CONTEXT_PROTOCOL,
} from "./composerContextReferences.ts";
import { HAS_SKILL_MENTION_PATTERN } from "./skillMention.ts";

export const PROPOSAL_TEXT_MAX_LENGTH = 4_000;

export type ProposalTextRejection =
  | "empty"
  | "too-long"
  | "control-character"
  | "format-character"
  | "private-use-character"
  | "unpaired-surrogate"
  | "variation-selector"
  | "line-separator"
  | "unusual-space"
  | "invisible-character"
  | "combining-stack"
  | "command-prefix"
  | "unassigned-character"
  | "default-ignorable-character"
  | "excess-newlines"
  | "excess-whitespace"
  | "skill-mention"
  | "file-mention"
  | "context-reference";

export type ProposalTextValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: ProposalTextRejection };

// C0, DEL and C1, except the line feed and tab a message may carry (so `\r` is refused).
const CONTROL = /(?![\n\t])\p{Cc}/u;
// Every Cf: bidi controls, zero-width characters, soft hyphen, BOM, tag characters (U+E0000 range).
const FORMAT = /\p{Cf}/u;
const PRIVATE_USE = /\p{Co}/u;
// With the `u` flag a surrogate matches only when it is not half of a pair.
const UNPAIRED_SURROGATE = /\p{Cs}/u;
const VARIATION_SELECTOR = /[\uFE00-\uFE0F\u180B-\u180D\u180F\u{E0100}-\u{E01EF}]/u;
const LINE_SEPARATOR = /[\u2028\u2029]/u;
const UNUSUAL_SPACE = /(?! )\p{Zs}/u;
// Letters and symbols that draw nothing: Hangul fillers and the blank Braille pattern.
const INVISIBLE = /[\u115F\u1160\u2800\u3164\uFFA0]/u;
const COMBINING_STACK = /\p{M}{4,}/u;
// A `/` or `!` that opens the text or any line reaches a provider as a command; a currency
// symbol (`$` among them) opening the text is how the composer spells a skill invocation.
const COMMAND_PREFIX = /^[\n\t ]*\p{Sc}|(?:^|\n)[\t ]*[/!]/u;
// Code points no Unicode version has assigned, and those a renderer may leave undrawn.
const UNASSIGNED = /\p{Cn}/u;
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;
// More than one blank line, or a long run of spaces and tabs, pushes text out of the approval card.
const EXCESS_NEWLINES = /\n[\t ]*\n[\t ]*\n/u;
const EXCESS_WHITESPACE = /[\t ]{9,}/u;

const CHECKS: ReadonlyArray<readonly [RegExp, ProposalTextRejection]> = [
  [CONTROL, "control-character"],
  [FORMAT, "format-character"],
  [PRIVATE_USE, "private-use-character"],
  [UNPAIRED_SURROGATE, "unpaired-surrogate"],
  [VARIATION_SELECTOR, "variation-selector"],
  [LINE_SEPARATOR, "line-separator"],
  [UNUSUAL_SPACE, "unusual-space"],
  [INVISIBLE, "invisible-character"],
  [COMBINING_STACK, "combining-stack"],
  [COMMAND_PREFIX, "command-prefix"],
  [UNASSIGNED, "unassigned-character"],
  [DEFAULT_IGNORABLE, "default-ignorable-character"],
  [EXCESS_NEWLINES, "excess-newlines"],
  [EXCESS_WHITESPACE, "excess-whitespace"],
];

// A provider may read a `$` that touches a name as a skill even where the shared mention grammar
// (which wants whitespace on both sides) sees none: `($deploy)`, `run $deploy.`, `[$deploy](path)`.
// So a `$` followed by a letter or `_` is refused wherever it stands; an amount (`$100`, `$5k`)
// has a digit there and is not.
const DOLLAR_NAME = /\$[\p{L}_]/u;
// An `@` that opens a word (the text, after whitespace, an opening bracket or a quote) and has
// something after it reads as a file or path mention to a provider. An `@` inside a word (an
// email address) does not.
const FILE_MENTION = /(?:^|[\s([{"'`\u2018\u201C])@\S/u;
const escapeForPattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The link scheme and envelope tags the composer's context projection reads, taken from the
// definition itself so the two cannot drift: a suggestion must not pose as attached context.
const CONTEXT_REFERENCE = new RegExp(
  `${escapeForPattern(CONTEXT_PROTOCOL)}|<(?=/?(?:${CONTEXT_ENVELOPE_TAG}|${CONTEXT_ENTRY_TAG})\\b)`,
  "iu",
);

export const DEVICE_LABEL_MAX_LENGTH = 64;

const NON_CHARACTER_CHECKS = new Set<ProposalTextRejection>([
  "command-prefix",
  "excess-newlines",
  "excess-whitespace",
]);

/**
 * Why a device name is not plain visible text, or null. A name is shown to the owner next to
 * what the device suggests, so it is held to the same character rules as the suggestion itself
 * and also refuses every control character (a line feed or tab included); the command and
 * whitespace-run rules do not apply to a name.
 */
export function deviceLabelRejection(label: string): ProposalTextRejection | null {
  if (label.length > DEVICE_LABEL_MAX_LENGTH * 2) return "too-long";
  if (characterCount(label) > DEVICE_LABEL_MAX_LENGTH) return "too-long";
  if (/\p{Cc}/u.test(label)) return "control-character";
  for (const [pattern, reason] of CHECKS) {
    if (!NON_CHARACTER_CHECKS.has(reason) && pattern.test(label)) return reason;
  }
  return null;
}

/** Counts characters the way a person does: an astral character is one, not two. */
const characterCount = (text: string): number => {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
};

/**
 * The text that is validated and stored: trailing spaces, tabs and line feeds carry nothing and
 * are cut. Validation judges exactly this string, so what is stored is what was checked.
 */
export const normalizeProposalText = (text: string): string => text.replace(/[\t\n ]+$/u, "");

// What a provider could read as an instruction inside text that is not a proposal: a skill, a
// file or a composer context reference.
const mentionRejection = (text: string): ProposalTextRejection | null => {
  // Any text a provider would read as a `$skill` invocation, whether or not the skill exists:
  // the skill list changes, and an approved suggestion must not run one.
  if (HAS_SKILL_MENTION_PATTERN.test(text) || DOLLAR_NAME.test(text)) return "skill-mention";
  if (FILE_MENTION.test(text)) return "file-mention";
  if (CONTEXT_REFERENCE.test(text)) return "context-reference";
  return null;
};

const OUTSIDE_LINE_BREAK = /\r\n|[\r\v\f\u0085\u2028\u2029]/gu;
// The characters the proposal rules refuse because they draw nothing or are not characters at all.
const OUTSIDE_UNDRAWN =
  /(?![\n\t])\p{Cc}|\p{Cf}|\p{Co}|\p{Cs}|\p{Cn}|\p{Default_Ignorable_Code_Point}|[\uFE00-\uFE0F\u180B-\u180D\u180F\u{E0100}-\u{E01EF}\u115F\u1160\u2800\u3164\uFFA0]/gu;

/**
 * Text from outside (an assistant's reply) reduced to what a person reading it sees: every kind
 * of line break becomes a line feed, characters that draw nothing are dropped, unusual spaces
 * become plain ones and a pile of combining marks is cut to three. A reply is not refused for
 * these, as a proposal is: replies carry emoji sequences and typographic spaces. What the model
 * receives is this text, so it reads nothing the person could not see.
 */
export function visibleOutsideText(text: string): string {
  return text
    .replace(OUTSIDE_LINE_BREAK, "\n")
    .replace(OUTSIDE_UNDRAWN, "")
    .replace(/(?! )\p{Zs}/gu, " ")
    .replace(/(\p{M}{3})\p{M}+/gu, "$1");
}

/**
 * Why quoted text from outside could be read by a provider as more than words, or null: a
 * `$skill`, an `@file` or a context reference in its visible text (see `visibleOutsideText`).
 * A proposal's length, line-start command prefixes and blank-line rules do not apply: a quote is
 * length-limited elsewhere and every line of it is prefixed.
 */
export function providerSyntaxRejection(text: string): ProposalTextRejection | null {
  return mentionRejection(visibleOutsideText(text));
}

export function validateProposalText(raw: string): ProposalTextValidation {
  // Anything this long is refused before the character classes scan it.
  if (raw.length > PROPOSAL_TEXT_MAX_LENGTH * 2) return { ok: false, reason: "too-long" };
  const text = normalizeProposalText(raw);
  if (characterCount(text) > PROPOSAL_TEXT_MAX_LENGTH) return { ok: false, reason: "too-long" };
  for (const [pattern, reason] of CHECKS) {
    if (pattern.test(text)) return { ok: false, reason };
  }
  const mention = mentionRejection(text);
  if (mention !== null) return { ok: false, reason: mention };
  // Only plain spaces, tabs and line feeds remain, so trimming is exactly "nothing to read".
  if (text.trim().length === 0) return { ok: false, reason: "empty" };
  return { ok: true };
}
