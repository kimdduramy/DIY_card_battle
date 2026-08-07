import assert from "node:assert/strict";
import test from "node:test";

import {
  AI_EFFECT_TYPE_OPTIONS,
  AI_FORCED_INSERTION_INSTRUCTION,
  calculateCardPowerScore,
  calculateCrownWeightSplash,
  calculateEffectiveHealth,
  calculatePrivateDrawProbability,
  calculatePowerScore,
  generateCharacterCard,
  generateEffectCard,
  orderAbilityResolutions,
  reviseCharacterCardStats,
  resolveBattle,
} from "../lib/game/core.mjs";

test("능력은 확정된 레이어 순서로, 같은 레이어는 LIFO로 정렬한다", () => {
  const abilities = [
    { id: "early-stat", effectType: "statChange" },
    { id: "card", effectType: "draw" },
    { id: "status", effectType: "statusEffect" },
    { id: "nullify", effectType: "effectNullification" },
    { id: "evolution", effectType: "evolution" },
    { id: "field", effectType: "destruction" },
    { id: "late-damage", effectType: "directDamageOrHealing" },
  ];

  assert.deepEqual(
    orderAbilityResolutions(abilities).map(({ id }) => id),
    [
      "nullify",
      "status",
      "evolution",
      "field",
      "card",
      "late-damage",
      "early-stat",
    ],
  );
  assert.equal(abilities[0].id, "early-stat");
});

test("미확정 능력 유형은 임의로 정렬하지 않는다", () => {
  assert.throws(
    () => orderAbilityResolutions([{ effectType: "unknown" }]),
    /확정되지 않은 능력 처리 레이어/,
  );
});

const onceSelfDamage = {
  effectType: "directDamageOrHealing",
  magnitude: 1,
  scope: "self",
  condition: "always",
  duration: { kind: "once" },
};

test("인쇄 체력에 1.5배를 적용하고 소수점은 반올림한다", () => {
  assert.equal(calculateEffectiveHealth(3), 5);
  assert.equal(calculateEffectiveHealth(4), 6);
});

test("카드 종류별 파워 스코어 공식을 그대로 계산한다", () => {
  assert.equal(
    calculatePowerScore({
      cardType: "effect",
      effectType: "statChange",
      magnitude: 1,
      scope: "field",
      condition: "always",
    }),
    1.5,
  );

  assert.equal(
    calculatePowerScore({
      cardType: "character",
      effectType: "statusEffect",
      magnitude: 1,
      scope: "singleRole",
      condition: "specific",
      duration: { kind: "combat" },
    }),
    5.46,
  );
});

test("소유자 지정 범위는 카드 대상 자신과 구분해 1배로 계산한다", () => {
  assert.equal(
    calculatePowerScore({
      cardType: "joker",
      effectType: "directDamageOrHealing",
      magnitude: 2,
      scope: "ownerDesignated",
      condition: "always",
    }),
    3,
  );
});

test("지정 진화는 등급차이를 포함한 전용 공식으로 계산한다", () => {
  assert.equal(
    calculatePowerScore({
      cardType: "effect",
      effectType: "evolution",
      targetGradeDifference: 2,
      magnitude: 1,
      scope: "singleRole",
      condition: "specific",
    }),
    7,
  );
  assert.throws(
    () => calculatePowerScore({
      cardType: "character",
      effectType: "evolution",
      targetGradeDifference: 1,
      magnitude: 1,
      scope: "self",
      condition: "always",
      duration: { kind: "combat" },
    }),
    /지속배율/,
  );
});

test("세분화한 효과유형은 확정된 기본 계수를 사용한다", () => {
  const expected = {
    draw: 2,
    search: 3,
    forcedDiscard: 4,
    forcedCardInsertion: 4,
    forcedReplacement: 4,
    destruction: 7,
    fixedTurnReduction: 3,
    effectNullification: 5,
  };
  for (const [effectType, coefficient] of Object.entries(expected)) {
    assert.equal(calculatePowerScore({
      cardType: "effect",
      effectType,
      magnitude: 1,
      scope: "self",
      condition: "always",
    }), coefficient);
  }
  assert.equal(calculatePowerScore({
    cardType: "effect",
    effectType: "evolution",
    targetGradeDifference: 0,
    magnitude: 1,
    scope: "self",
    condition: "always",
  }), 4);
  assert.deepEqual(AI_EFFECT_TYPE_OPTIONS, [
    "statChange",
    "directDamageOrHealing",
    "statusEffect",
    "draw",
    "search",
    "forcedDiscard",
    "forcedCardInsertion",
    "forcedReplacement",
    "destruction",
    "fixedTurnReduction",
    "effectNullification",
    "evolution",
  ]);
  assert.match(AI_FORCED_INSERTION_INSTRUCTION, /카드 원본을 함께 설계/);
  assert.match(AI_FORCED_INSERTION_INSTRUCTION, /예산 9 이하/);
});

test("효과 카드와 조커 카드에는 지속배율을 중복 적용하지 않는다", () => {
  assert.throws(
    () =>
      calculatePowerScore({
        cardType: "effect",
        effectType: "statChange",
        magnitude: 1,
        scope: "field",
        condition: "always",
        duration: { kind: "turns", turns: 2 },
      }),
    /지속배율/,
  );
});

test("3성 캐릭터 후보의 능력 점수만큼 스탯 예산을 차감한다", () => {
  const card = generateCharacterCard({
    name: "검증용 캐릭터",
    grade: 3,
    attack: 2,
    health: 3,
    abilities: [onceSelfDamage],
  });

  assert.equal(card.powerScore, 1.5);
  assert.equal(card.statBudget.deduction, 1);
  assert.equal(card.effectiveMaxHealth, 5);
  assert.equal(card.validation.valid, true);
});

test("캐릭터 스탯 수정은 유효한 범위에서 카드당 1회만 허용한다", () => {
  const card = generateCharacterCard({
    name: "수정 검증용 캐릭터",
    grade: 3,
    attack: 2,
    health: 3,
    abilities: [onceSelfDamage],
  });
  const revised = reviseCharacterCardStats({ card, attack: 3, health: 2 });

  assert.equal(revised.attack, 3);
  assert.equal(revised.health, 2);
  assert.equal(revised.statRevisionCount, 1);
  assert.throws(
    () => reviseCharacterCardStats({ card: revised, attack: 2, health: 3 }),
    /1회만/,
  );
});

test("효과 카드 고정턴은 예산을 넘지 않는 최대 정수로 계산한다", () => {
  const card = generateEffectCard({
    name: "검증용 효과",
    grade: 3,
    abilities: [
      {
        effectType: "statChange",
        magnitude: 1,
        scope: "field",
        condition: "always",
      },
    ],
  });

  assert.equal(card.powerScore, 1.5);
  assert.equal(card.fixedTurns, 3);
  assert.equal(card.budget.used, 7.5);
  assert.equal(card.budget.remaining, 1.5);
  assert.equal(card.validation.valid, true);
});

test("챔피언 승리 시 전투 중 잃은 체력의 절반을 회복한다", () => {
  const battle = resolveBattle({
    champion: { ownerId: "p1", attack: 3, printedHealth: 3 },
    challenger: { ownerId: "p2", attack: 2, printedHealth: 4 },
  });

  assert.equal(battle.outcome, "champion-wins");
  assert.equal(battle.rounds, 2);
  assert.equal(battle.champion.finalHealth, 3);
  assert.equal(battle.champion.recoveredHealth, 2);
  assert.deepEqual(battle.lifeDamage, [{ playerId: "p2", amount: 3 }]);
});

test("도전자 승리 시 새 챔피언이 되고 패자 소유자가 피해를 받는다", () => {
  const battle = resolveBattle({
    champion: { ownerId: "p1", attack: 2, printedHealth: 3 },
    challenger: { ownerId: "p2", attack: 4, printedHealth: 4 },
  });

  assert.equal(battle.outcome, "challenger-wins");
  assert.equal(battle.nextChampion, "challenger");
  assert.equal(battle.challenger.finalHealth, 4);
  assert.deepEqual(battle.lifeDamage, [{ playerId: "p1", amount: 4 }]);
});

test("필드 효과로 바뀐 실효 최대체력을 전투 계산에 사용한다", () => {
  const battle = resolveBattle({
    champion: {
      ownerId: "p1",
      attack: 3,
      printedHealth: 3,
      maxHealth: 7,
      currentHealth: 7,
    },
    challenger: {
      ownerId: "p2",
      attack: 4,
      printedHealth: 4,
      maxHealth: 8,
      currentHealth: 8,
    },
  });

  assert.equal(battle.outcome, "challenger-wins");
  assert.equal(battle.rounds, 2);
  assert.equal(battle.champion.maxHealth, 7);
  assert.equal(battle.challenger.maxHealth, 8);
});

test("더블 킬은 회복 없이 양쪽 소유자에게 서로 다른 피해를 준다", () => {
  const battle = resolveBattle({
    champion: { ownerId: "p1", attack: 3, printedHealth: 2 },
    challenger: { ownerId: "p2", attack: 3, printedHealth: 2 },
  });

  assert.equal(battle.outcome, "double-ko");
  assert.equal(battle.nextChampion, null);
  assert.deepEqual(battle.lifeDamage, [
    { playerId: "p2", amount: 3 },
    { playerId: "p1", amount: 2 },
  ]);
});

test("공격력이 0인 캐릭터는 전투에 들어갈 수 없다", () => {
  assert.throws(
    () =>
      resolveBattle({
        champion: { ownerId: "p1", attack: 0, printedHealth: 3 },
        challenger: { ownerId: "p2", attack: 2, printedHealth: 3 },
      }),
    /1 이상의 정수/,
  );
});

test("왕관의 무게는 3연승부터 생존한 관전자에게만 적용한다", () => {
  assert.deepEqual(
    calculateCrownWeightSplash({
      championWinStreak: 3,
      championOwnerId: "p1",
      challengerOwnerId: "p2",
      players: [
        { id: "p1", life: 20 },
        { id: "p2", life: 20 },
        { id: "p3", life: 10 },
        { id: "p4", life: 0 },
      ],
    }),
    [{ playerId: "p3", amount: 2 }],
  );
});

test("9인 초기 개인 카드 드로우 확률은 문서 예시와 일치한다", () => {
  const probability = calculatePrivateDrawProbability({
    remainingPrivateCards: 5,
    remainingPublicCards: 63,
    playerCount: 9,
  });

  assert.ok(Math.abs(probability - 42.168674698795186) < Number.EPSILON);
});

const samplePowerScore = calculateCardPowerScore("character", [onceSelfDamage]);
const sampleBattle = resolveBattle({
  champion: { ownerId: "p1", attack: 3, printedHealth: 3 },
  challenger: { ownerId: "p2", attack: 2, printedHealth: 4 },
});

console.log("[규칙 검증] 캐릭터 능력 파워점수:", samplePowerScore);
console.log("[규칙 검증] 전투 결과:", {
  outcome: sampleBattle.outcome,
  rounds: sampleBattle.rounds,
  championFinalHealth: sampleBattle.champion.finalHealth,
  lifeDamage: sampleBattle.lifeDamage,
});
