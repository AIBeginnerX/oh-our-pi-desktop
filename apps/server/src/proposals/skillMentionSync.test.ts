import { expect, it } from "@effect/vitest";
import { validateProposalText } from "@t3tools/shared/proposalText";

import { planClaudeSkillDispatch } from "../provider/Drivers/ClaudeSkillDispatch.ts";
import {
  hasCursorSkillMention,
  rewriteCursorSkillMentions,
} from "../provider/Drivers/CursorSkills.ts";

// A suggestion becomes an agent prompt once approved. Whatever a provider would read as a skill
// invocation in it must be refused when it is proposed, whether or not the skill exists: the
// check and the dispatch share one grammar, and this pins that they keep agreeing.

const symbols = ["$", "€", "₩", "¥", "£", "＄", "¢"];
const names = ["release", "a-b", "x:y_z", "A1", "5k-run", "1abc", "code-review", "deploy2"];
const before = ["", "고쳐줘 ", "고쳐줘\n", "\t", "첫 줄\n\n", "a "];
const after = ["", " 뒤에 글", "\n뒤에 글", " ", "\n", "\t끝"];

const samples = symbols.flatMap((symbol) =>
  names.flatMap((name) =>
    before.flatMap((head) =>
      after.map((tail) => ({ name, text: `${head}${symbol}${name}${tail}` })),
    ),
  ),
);

it("refuses every text a provider would dispatch a skill from, for any skill name", () => {
  expect(samples.length).toBeGreaterThan(2000);
  const leaked = samples.filter(({ name, text }) => {
    const dispatched =
      planClaudeSkillDispatch(text, new Set([name])) !== undefined ||
      rewriteCursorSkillMentions(text, new Set([name])) !== text ||
      hasCursorSkillMention(text);
    return dispatched && validateProposalText(text).ok;
  });
  expect(leaked).toEqual([]);
});

it("finds a mention in the middle of a sentence, which a prefix check would miss", () => {
  const text = "README 오타만 고쳐줘 €release";
  expect(planClaudeSkillDispatch(text, new Set(["release"]))).toBeDefined();
  const verdict = validateProposalText(text);
  expect(verdict.ok).toBe(false);
  if (!verdict.ok) expect(verdict.reason).toBe("skill-mention");
});

it("lets amounts through, which no provider reads as a skill", () => {
  for (const text of ["비용은 $100 입니다", "예산 ₩5,000 이하", "총 $5k 와 $1e5", "US$100"]) {
    expect(hasCursorSkillMention(text), text).toBe(false);
    expect(validateProposalText(text).ok, text).toBe(true);
  }
});
