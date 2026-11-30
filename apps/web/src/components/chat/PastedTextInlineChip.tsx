import { pastedTextAmount } from "@t3tools/client-runtime/text-paste";
import { ClipboardPasteIcon } from "lucide-react";

import { useT } from "../../i18n";
import { useUiLanguage } from "../../state/menuLanguage";
import type { ContextPresentationCapability } from "../contextPresentationRegistry";
import { ContextChipPopover, ContextChipShell } from "../contextChipParts";

/** The chip label in the interface language; the stored label is always English. */
export function usePastedTextChipLabel(text: string): string {
  const t = useT();
  const language = useUiLanguage();
  const { unit, count } = pastedTextAmount(text);
  const amount = count.toLocaleString(language);
  return unit === "lines"
    ? t("Pasted {count} lines", { count: amount })
    : t("Pasted {count} chars", { count: amount });
}

/** A long paste shown as one chip; opening it shows the full text the agent receives. */
export function PastedTextInlineChip(props: {
  text: string;
  detailsMode: ContextPresentationCapability["details"];
}) {
  const t = useT();
  const label = usePastedTextChipLabel(props.text);
  const accessibleLabel = `${t("Pasted text")}, ${label}`;

  if (props.detailsMode === "popover") {
    return (
      <ContextChipPopover
        kind="pasted-text"
        icon={<ClipboardPasteIcon />}
        label={label}
        accessibleLabel={accessibleLabel}
      >
        <pre
          className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/70 bg-muted p-3 font-mono text-foreground text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-label={t("Pasted text")}
          tabIndex={0}
        >
          {props.text}
        </pre>
      </ContextChipPopover>
    );
  }
  return (
    <ContextChipShell
      kind="pasted-text"
      icon={<ClipboardPasteIcon />}
      label={label}
      aria-label={accessibleLabel}
    />
  );
}
