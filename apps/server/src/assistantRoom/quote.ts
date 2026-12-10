import { providerSyntaxRejection, visibleOutsideText } from "@t3tools/shared/proposalText";

/**
 * Quotes `text` so each of its lines, whatever separated it, starts with `> `, and so the quote
 * holds only what a person reading the text sees.
 */
export const quoteBlock = (text: string) =>
  visibleOutsideText(text)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/** What a quote's account label is called when its visible text would read as provider syntax. */
const QUOTE_LABEL_FALLBACK = "assistant";

/**
 * The account label for a quote's header, reduced to what a person sees. The connector chose it,
 * so a label a provider could read as a `$skill`, an `@file` or a context reference is replaced
 * rather than refusing the forward.
 */
export const quoteLabel = (label: string) => {
  const visible = visibleOutsideText(label);
  return providerSyntaxRejection(visible) === null ? visible : QUOTE_LABEL_FALLBACK;
};
