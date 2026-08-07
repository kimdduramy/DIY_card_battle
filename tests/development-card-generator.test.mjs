import assert from "node:assert/strict";
import test from "node:test";

import { createAbilityReviewRegistry } from "../lib/game/ability-review.mjs";
import { finalizeGeneratedCard } from "../lib/game/card-creation.mjs";
import { generateDevelopmentCardCandidate } from "../lib/game/development-card-generator.mjs";

const cases = [
  ["public-character-3"],
  ["public-character-4"],
  ["public-effect-3"],
  ["public-joker"],
  ["private-grade-6", "character"],
  ["private-grade-5", "effect"],
  ["private-joker"],
];

test("개발 모드는 외부 호출 없이 7개 슬롯의 유효한 고정 JSON을 만든다", () => {
  for (const [slot, requestedType] of cases) {
    const draftText = `${slot} 제작자 지시\n설명: [개발 모드] 카드 설명`;
    const candidate = generateDevelopmentCardCandidate({ slot, requestedType, draftText });
    const result = finalizeGeneratedCard({ slot, draftText, candidate, reviewRegistry: createAbilityReviewRegistry() });
    assert.equal(result.accepted, true, `${slot}: ${result.error?.reasons?.join(" / ")}`);
    assert.match(result.card.description, /\[개발 모드\]/);
    assert.ok(result.card.creationDiagnostics);
  }
});
