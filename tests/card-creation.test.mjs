import assert from "node:assert/strict";
import test from "node:test";

import { createAbilityReviewRegistry } from "../lib/game/ability-review.mjs";
import { extractCardDescription, finalizeGeneratedCard } from "../lib/game/card-creation.mjs";

function program(overrides = {}) {
  return {
    schemaVersion: 1, id: "created-draw", cardType: "character", sourceText: "등장 시 카드 1장 드로우",
    trigger: "on-play", effectType: "draw", magnitude: 1, scope: "self", condition: "always", duration: { kind: "once" },
    action: { kind: "draw-cards", target: "owner", amount: 1 }, ...overrides,
  };
}

test("제작 원문에서 설명 항목만 실제 카드 설명으로 분리한다", () => {
  assert.equal(
    extractCardDescription("이름: 서리 기사\n능력: 등장 시 카드를 1장 뽑는다.\n설명: 얼어붙은 왕국의 마지막 기사.\n스탯: 공격력 중심"),
    "얼어붙은 왕국의 마지막 기사.",
  );
  assert.equal(extractCardDescription("능력: 카드 1장을 뽑는다."), "설명 없음");
});

test("AI 구조화 결과를 슬롯·능력·예산 검증 후 카드 데이터로 확정한다", () => {
  const result = finalizeGeneratedCard({
    slot: "public-character-3", draftText: "등장하면 카드를 뽑는 병사",
    candidate: { id: "created-soldier", name: "보급 병사", description: "등장 시 카드 1장 드로우", pool: "public", type: "character", grade: 3, attack: 2, health: 3, runtimeAbilities: [program()] },
    reviewRegistry: createAbilityReviewRegistry(),
  });
  assert.equal(result.accepted, true);
  assert.equal(result.card.runtimeAbilities[0].action.kind, "draw-cards");
  assert.equal(result.card.slotId, "public-character-3");
  assert.equal(result.card.description, "설명 없음");
  assert.equal(result.card.creationText, "등장하면 카드를 뽑는 병사");
  assert.match(result.diagnostics.abilities[0].formula, /드로우\(2\).*수치 1.*자신\(1\).*무조건\(1\).*2점/);
});

test("예산 초과 반려는 능력 계산식과 실제 초과량을 함께 제공한다", () => {
  const result = finalizeGeneratedCard({
    slot: "public-character-3", draftText: "상태이상 카드",
    candidate: { name: "과적 병사", pool: "public", type: "character", grade: 3, attack: 4, health: 4, runtimeAbilities: [program({ id: "status", effectType: "statusEffect", magnitude: 1, scope: "singleRole", action: { kind: "disable-attack", target: "champion" }, trigger: "before-battle", duration: { kind: "once" } })] },
    reviewRegistry: createAbilityReviewRegistry(),
  });
  assert.equal(result.accepted, false);
  assert.match(result.error.diagnostics.abilities[0].formula, /상태이상\(3\).*편측\(2\).*6점/);
  assert.equal(result.error.diagnostics.exceededBy, 5);
  assert.match(result.error.diagnostics.summary, /기본 스탯 예산 6.*허용 스탯 3~3.*현재 8.*초과 5/);
});

test("서버 슬롯 ID와 다른 종류·등급을 주장한 생성 결과는 확정하지 않는다", () => {
  const result = finalizeGeneratedCard({
    slot: "public-character-3", draftText: "조작된 카드",
    candidate: { name: "가짜 6성", pool: "private", type: "effect", grade: 6, fixedTurns: 1, runtimeAbilities: [] },
    reviewRegistry: createAbilityReviewRegistry(),
  });
  assert.equal(result.accepted, false);
  assert.equal(result.error.code, "CARD_SLOT_MISMATCH");
  assert.ok(result.error.reasons.length >= 3);
});

test("미지원 조건은 카드 생성을 반려하고 관리자 대기열에 원문과 사유를 남긴다", () => {
  const registry = createAbilityReviewRegistry({ idFactory: () => "creation-review" });
  const result = finalizeGeneratedCard({
    slot: "private-grade-5", draftText: "상대가 아끼는 카드와 교체",
    candidate: { name: "교란자", pool: "private", type: "character", grade: 5, attack: 3, health: 3, runtimeAbilities: [program({ id: "bad-condition", effectType: "forcedReplacement", sourceText: "상대가 아끼는 카드와 교체", action: { kind: "force-replace", target: "champion", replacementRule: "most-cherished" } })] },
    reviewRegistry: registry,
  });
  assert.equal(result.accepted, false);
  assert.deepEqual(result.error.reviewIds, ["creation-review"]);
  assert.equal(registry.snapshot().pending[0].abilityText, "상대가 아끼는 카드와 교체");
});
