import assert from "node:assert/strict";
import test from "node:test";

import { calculateEffectiveHealth } from "../lib/game/core.mjs";
import {
  expandDesignedDeck,
  validateDesignedDeck,
} from "../lib/game/engine.mjs";
import {
  createDefaultTestDeckDraft,
  DEFAULT_TEST_SLOT_IDS,
  getDefaultTestCards,
} from "../lib/game/default-deck.mjs";

test("기본 구성 덱은 모든 고정 슬롯이 제작 완료 상태다", () => {
  const deck = createDefaultTestDeckDraft();

  assert.equal(deck.builtIn, true);
  assert.equal(deck.sixStarType, "character");
  assert.deepEqual(deck.completedSlotIds, [...DEFAULT_TEST_SLOT_IDS]);
  assert.equal(Object.keys(deck.drafts).length, 7);
});

test("기본 구성 덱은 7개 설계 슬롯과 12장 투입 규칙을 지킨다", () => {
  const cards = getDefaultTestCards();
  const validation = validateDesignedDeck(cards);
  const pools = expandDesignedDeck({ playerId: "test-player", cards });

  assert.deepEqual(validation, { valid: true, reasons: [] });
  assert.equal(pools.publicCards.length, 7);
  assert.equal(pools.privateCards.length, 5);
});

test("기본 구성 덱의 캐릭터는 공격력 1 이상이며 표시 체력은 실효 체력이다", () => {
  const cards = getDefaultTestCards();
  const characters = cards.filter((card) => card.type === "character");

  assert.ok(characters.every((card) => card.attack >= 1));
  assert.deepEqual(
    characters.map((card) => calculateEffectiveHealth(card.health)),
    [5, 6, 11],
  );
  assert.ok(
    characters.every((card) => !card.description.includes("인쇄 체력")),
  );
});

test("기본 효과 카드의 고정턴은 등급 예산 공식 결과와 일치한다", () => {
  const cards = getDefaultTestCards();
  const publicEffect = cards.find(
    (card) => card.slotId === "public-effect-3",
  );
  const privateEffect = cards.find(
    (card) => card.slotId === "private-grade-5",
  );

  assert.equal(publicEffect.fixedTurns, 3);
  assert.equal(privateEffect.fixedTurns, 5);
});
