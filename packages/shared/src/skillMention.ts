/**
 * The `$skill` mention grammar the providers act on: Claude Code rewrites it to `/name`, Codex
 * and Cursor rewrite it to their own native form, and a foreign-skill lookup inlines the skill's
 * file. One definition, so the text a "view and suggest" device may propose and the text a
 * provider reads as an invocation cannot drift apart.
 *
 * A mention is a currency symbol (`$` among them) after the start of the text or whitespace,
 * then a skill-shaped name that ends at whitespace or the end of the text. Amounts (`$100`,
 * `$5k`, `₩5,000`) are not mentions.
 */
export const SKILL_MENTION_PATTERN =
  /(^|\s)\p{Sc}(?![0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?(?:\s|$))(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=\s|$)/gu;

/** Same grammar for a plain yes/no test; the global flag above makes `.test` stateful. */
export const HAS_SKILL_MENTION_PATTERN = new RegExp(SKILL_MENTION_PATTERN.source, "u");
