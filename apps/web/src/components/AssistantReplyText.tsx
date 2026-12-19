import { memo } from "react";

import { splitReplyLinks } from "./AssistantInboxPanel.logic";

// Renders an assistant reply as plain text. Replies come from outside, so they are never
// drawn as markdown; only web addresses typed out in the text become links, and each one
// opens exactly the address it shows, in the browser (the desktop app uses the system one).
export const AssistantReplyText = memo(function AssistantReplyText({ text }: { text: string }) {
  let offset = 0;
  return splitReplyLinks(text).map((part) => {
    const start = offset;
    offset += part.text.length;
    return part.href === undefined ? (
      part.text
    ) : (
      <a
        key={start}
        href={part.href}
        // Keeps direction marks in the reply from reordering the address on screen.
        dir="ltr"
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2 break-all"
      >
        {part.text}
      </a>
    );
  });
});
