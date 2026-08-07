import assert from "node:assert/strict";
import test from "node:test";

import { createAbilityReviewRegistry } from "../lib/game/ability-review.mjs";
import { finalizeGeneratedCard } from "../lib/game/card-creation.mjs";

function program(overrides = {}) {
  return {
    schemaVersion: 1, id: "ability", cardType: "character", sourceText: "능력",
    trigger: "on-play", effectType: "draw", magnitude: 1, scope: "self", condition: "always",
    duration: { kind: "once" }, action: { kind: "draw-cards", target: "owner", amount: 1 }, ...overrides,
  };
}

test("명확한 드로우 원문을 필드 스탯으로 오분류하면 코드가 반려한다", () => {
  const result = finalizeGeneratedCard({
    slot: "public-character-3", draftText: "등장할 때 카드 1장을 뽑는다.",
    candidate: { name: "오분류 병사", pool: "public", type: "character", grade: 3, attack: 2, health: 3, runtimeAbilities: [program({ id: "wrong-field", trigger: "continuous", effectType: "statChange", magnitude: 1, action: { kind: "field-stats", target: "field", attack: 1, maxHealth: 0 } })] },
    reviewRegistry: createAbilityReviewRegistry(),
  });
  assert.equal(result.accepted, false);
  assert.equal(result.error.code, "CARD_INTENT_MISMATCH");
  assert.match(result.error.reasons[0], /드로우 행동/);
});

test("능력 없음 원문에 AI가 능력을 꾸며내면 코드가 반려한다", () => {
  const result = finalizeGeneratedCard({
    slot: "public-character-3", draftText: "능력이 없는 평범한 병사",
    candidate: { name: "평범한 병사", pool: "public", type: "character", grade: 3, attack: 2, health: 3, runtimeAbilities: [program()] },
    reviewRegistry: createAbilityReviewRegistry(),
  });
  assert.equal(result.error.code, "CARD_INTENT_MISMATCH");
  assert.match(result.error.reasons[0], /능력을 추가/);
});

test("상대가 카드를 뽑을 때 피해를 주는 조건은 드로우 행동으로 강제하지 않는다", () => {
  const result = finalizeGeneratedCard({
    slot: "public-joker", draftText: "상대가 카드를 뽑으면 챔피언에게 피해 1",
    candidate: { name: "역추적", pool: "public", type: "joker", grade: null, runtimeAbilities: [program({ id: "reaction-damage", cardType: "joker", trigger: "reaction", effectType: "directDamageOrHealing", magnitude: 1, scope: "singleRole", condition: "opponentAction", duration: undefined, action: { kind: "damage-character", target: "champion", amount: 1 } })] },
    reviewRegistry: createAbilityReviewRegistry(),
  });
  assert.notEqual(result.error?.code, "CARD_INTENT_MISMATCH");
});
