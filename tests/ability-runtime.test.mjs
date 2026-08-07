import assert from "node:assert/strict";
import test from "node:test";

import {
  ABILITY_RUNTIME_SCHEMA_VERSION,
  compileAbilityProgram,
  executeAbilityPrograms,
  getContinuousFieldStatBonuses,
  orderAbilityPrograms,
  validateAbilityProgram,
} from "../lib/game/ability-runtime.mjs";

function makeProgram(overrides = {}) {
  return {
    schemaVersion: ABILITY_RUNTIME_SCHEMA_VERSION,
    id: "ability-1",
    cardType: "joker",
    sourceText: "챔피언에게 피해 3",
    trigger: "reaction",
    effectType: "directDamageOrHealing",
    magnitude: 3,
    scope: "singleRole",
    condition: "always",
    action: {
      kind: "damage-character",
      target: "champion",
      amount: 3,
    },
    ...overrides,
  };
}

test("판정 데이터가 없는 특정 조건과 반응 시점 밖의 상대 행동 조건을 반려한다", () => {
  const unsupportedSpecific = validateAbilityProgram(makeProgram({ condition: "specific" }));
  const misplacedOpponentAction = validateAbilityProgram(makeProgram({ condition: "opponentAction", trigger: "turn-start" }));

  assert.equal(unsupportedSpecific.valid, false);
  assert.match(unsupportedSpecific.reasons.join(" "), /encounter\.cardName/);
  assert.equal(misplacedOpponentAction.valid, false);
  assert.match(misplacedOpponentAction.reasons.join(" "), /reaction/);
});

test("일반 행동의 encounter 카드가 필드에 있을 때만 특정 조건 능력을 실행한다", () => {
  const encounterDamage = makeProgram({
    id: "encounter-damage",
    condition: "specific",
    action: { kind: "damage-character", target: "champion", amount: 3, encounter: { cardName: "붉은 기사" } },
  });
  const baseState = {
    players: [{ id: "p1", name: "플레이어 1", life: 40 }],
    champion: { card: { instanceId: "champion", name: "푸른 기사", type: "character" }, ownerId: "p2", maxHealth: 5, currentHealth: 5 },
    challenger: null,
    publicDeck: [],
    privateDecks: { p1: [] },
    discardPile: [],
    logs: [],
  };

  assert.equal(validateAbilityProgram(encounterDamage).valid, true);
  const absent = executeAbilityPrograms({ state: baseState, programs: [encounterDamage], trigger: "reaction", ownerId: "p1" });
  const present = executeAbilityPrograms({
    state: { ...baseState, challenger: { card: { instanceId: "challenger", name: "붉은 기사", type: "character" }, ownerId: "p3", maxHealth: 5, currentHealth: 5 } },
    programs: [encounterDamage],
    trigger: "reaction",
    ownerId: "p1",
  });

  assert.equal(absent.champion.currentHealth, 5);
  assert.equal(present.champion.currentHealth, 2);
});

test("자유 문장 분류 결과를 버전이 있는 실행 데이터로 확정한다", () => {
  const result = compileAbilityProgram({
    cardType: "joker",
    sourceText: "챔피언에게 피해 3",
    classification: makeProgram(),
  });

  assert.equal(result.accepted, true);
  assert.equal(result.program.schemaVersion, 1);
  assert.equal(result.powerScore, 9);
});

test("미확정 행동과 효과유형 불일치는 실행 전에 반려한다", () => {
  const unknown = validateAbilityProgram(
    makeProgram({ action: { kind: "copy-card", target: "champion" } }),
  );
  const mismatch = validateAbilityProgram(
    makeProgram({ effectType: "draw" }),
  );
  const wrongMagnitude = validateAbilityProgram(
    makeProgram({
      cardType: "effect",
      trigger: "continuous",
      effectType: "statChange",
      magnitude: 1,
      scope: "field",
      action: { kind: "field-stats", target: "field", attack: 1, maxHealth: 1 },
    }),
  );

  assert.equal(unknown.valid, false);
  assert.ok(unknown.reasons.some((reason) => reason.includes("확정되지 않은 실행")));
  assert.equal(mismatch.valid, false);
  assert.ok(mismatch.reasons.some((reason) => reason.includes("일치하지")));
  assert.equal(wrongMagnitude.valid, false);
  assert.ok(wrongMagnitude.reasons.some((reason) => reason.includes("변화량의 합")));
});

test("실행 데이터도 처리 레이어와 같은 레이어 LIFO 순서를 지킨다", () => {
  const early = makeProgram({ id: "early" });
  const late = makeProgram({ id: "late" });

  assert.deepEqual(orderAbilityPrograms([early, late]).map((program) => program.id), [
    "late",
    "early",
  ]);
});

test("지속 필드 스탯 능력을 합산한다", () => {
  const first = makeProgram({
    id: "field-1",
    cardType: "effect",
    sourceText: "필드 전체 공격력 +1",
    trigger: "continuous",
    effectType: "statChange",
    magnitude: 1,
    scope: "field",
    action: { kind: "field-stats", target: "field", attack: 1, maxHealth: 0 },
  });
  const second = {
    ...first,
    id: "field-2",
    sourceText: "필드 전체 공격력과 체력 +2",
    magnitude: 4,
    action: { kind: "field-stats", target: "field", attack: 2, maxHealth: 2 },
  };

  assert.deepEqual(getContinuousFieldStatBonuses([first, second]), {
    attack: 3,
    maxHealth: 2,
  });
});

test("조커 실행 데이터가 생명력 회복과 캐릭터 피해를 결정론적으로 적용한다", () => {
  const state = {
    players: [{ id: "p1", name: "플레이어 1", life: 38 }],
    champion: {
      card: { instanceId: "champion", type: "character" },
      ownerId: "p2",
      maxHealth: 5,
      currentHealth: 2,
    },
    challenger: null,
    publicDeck: [],
    privateDecks: { p1: [] },
    discardPile: [],
    logs: [],
  };
  const heal = makeProgram({
    id: "heal",
    sourceText: "내 생명력 3 회복",
    scope: "ownerDesignated",
    action: { kind: "heal-life", target: "owner", amount: 3 },
  });
  const damage = makeProgram();
  const result = executeAbilityPrograms({
    state,
    programs: [heal, damage],
    trigger: "reaction",
    ownerId: "p1",
  });

  assert.equal(result.players[0].life, 40);
  assert.equal(result.champion, null);
  assert.deepEqual(result.discardPile.map((card) => card.instanceId), ["champion"]);
});

test("캐릭터 피해의 self 대상은 능력을 가진 필드 캐릭터로 해석한다", () => {
  const selfDamage = makeProgram({
    id: "self-damage",
    action: { kind: "damage-character", target: "self", amount: 2 },
    magnitude: 2,
    scope: "self",
    runtimeSourceInstanceId: "source-character",
  });
  const state = {
    players: [{ id: "p1", name: "플레이어 1", life: 40 }],
    champion: { card: { instanceId: "source-character", name: "고행 기사" }, ownerId: "p1", currentHealth: 5, maxHealth: 5 },
    challenger: null,
    publicDeck: [],
    privateDecks: { p1: [] },
    discardPile: [],
    logs: [],
  };
  const result = executeAbilityPrograms({ state, programs: [selfDamage], trigger: selfDamage.trigger, ownerId: "p1" });
  assert.equal(result.champion.currentHealth, 3);
  assert.equal(result.events.at(-1).role, "champion");
});

test("opponent 대상은 능력 원천 캐릭터의 반대 필드 역할로 해석한다", () => {
  const champion = { card: { instanceId: "champion-source", name: "수면술사" }, ownerId: "p1", currentHealth: 5, maxHealth: 5 };
  const challenger = { card: { instanceId: "challenger-source", name: "갸루" }, ownerId: "p2", currentHealth: 5, maxHealth: 5 };
  const state = {
    players: [{ id: "p1", life: 40 }, { id: "p2", life: 40 }], champion, challenger,
    publicDeck: [], privateDecks: { p1: [], p2: [] }, discardPile: [], logs: [],
  };
  const sleep = makeProgram({
    id: "sleep-opponent", cardType: "character", trigger: "before-battle",
    effectType: "statusEffect", magnitude: 1, scope: "singleRole",
    duration: { kind: "combat" },
    action: { kind: "disable-attack", target: "opponent" },
    runtimeSourceInstanceId: "champion-source",
  });
  const destroy = makeProgram({
    id: "destroy-opponent", cardType: "character", trigger: "before-battle",
    effectType: "destruction", magnitude: 1, scope: "singleRole",
    duration: { kind: "once" },
    action: { kind: "destroy-character", target: "opponent" },
    runtimeSourceInstanceId: "challenger-source",
  });
  const slept = executeAbilityPrograms({ state, programs: [sleep], trigger: "before-battle", ownerId: "p1" });
  assert.equal(slept.challenger.attackDisabled, true);
  assert.equal(slept.champion.attackDisabled, undefined);
  const destroyed = executeAbilityPrograms({ state, programs: [destroy], trigger: "before-battle", ownerId: "p2" });
  assert.equal(destroyed.champion, null);
  assert.equal(destroyed.challenger.card.instanceId, "challenger-source");
});

test("고정 진화는 만난 카드 조건을 확인하고 덱 소모 없이 새 진화체를 만든다", () => {
  const evolution = makeProgram({
    id: "embedded-evolution", cardType: "character", sourceText: "훈련병을 만나면 기사로 진화",
    trigger: "before-battle", effectType: "evolution", magnitude: 1, scope: "self", condition: "specific",
    targetGradeDifference: 1,
    runtimeSourceInstanceId: "evolving-base",
    action: {
      kind: "designated-evolution", target: "self",
      encounter: { cardName: "훈련병", grade: 3 },
      cardTemplate: { id: "fixed-knight", name: "고정 기사", type: "character", grade: 4, attack: 4, health: 4, description: "고정 진화 결과" },
    },
  });
  const state = {
    players: [{ id: "p1", life: 40 }, { id: "p2", life: 40 }],
    champion: { card: { instanceId: "evolving-base", name: "수습 기사", type: "character", grade: 3, health: 3 }, ownerId: "p1", maxHealth: 5, currentHealth: 2 },
    challenger: { card: { instanceId: "encounter", name: "훈련병", type: "character", grade: 3, health: 3 }, ownerId: "p2", maxHealth: 5, currentHealth: 5 },
    publicDeck: [{ instanceId: "untouched" }], privateDecks: { p1: [], p2: [] }, discardPile: [], effectSlots: [], events: [], logs: [],
  };
  const result = executeAbilityPrograms({ state, programs: [evolution], trigger: "before-battle", ownerId: "p1" });
  assert.equal(result.champion.card.name, "고정 기사");
  assert.equal(result.champion.card.generatedByEvolution, true);
  assert.equal(result.publicDeck[0].instanceId, "untouched");
  assert.equal(result.champion.currentHealth, 6);
});

test("고정 진화 결과 카드가 등급별 스탯 예산을 넘으면 제작 데이터를 반려한다", () => {
  const validation = validateAbilityProgram({
    schemaVersion: 1, id: "over-budget-evolution", cardType: "character",
    sourceText: "훈련병을 만나면 초과 진화체로 진화", trigger: "before-battle",
    effectType: "evolution", magnitude: 1, scope: "self", condition: "specific", targetGradeDifference: 1,
    action: {
      kind: "designated-evolution", target: "self",
      encounter: { cardName: "훈련병", grade: 3 },
      cardTemplate: { name: "초과 진화체", type: "character", grade: 4, attack: 8, health: 8 },
    },
  });
  assert.equal(validation.valid, false);
  assert.ok(validation.reasons.some((reason) => reason.includes("능력 예산")));
});

test("공격 불가 상태이상은 전투 직전 지정한 필드 역할에 적용한다", () => {
  const program = {
    schemaVersion: 1,
    id: "disable-champion-attack",
    cardType: "effect",
    sourceText: "챔피언은 이번 전투에서 공격할 수 없다.",
    trigger: "before-battle",
    effectType: "statusEffect",
    magnitude: 1,
    scope: "singleRole",
    condition: "always",
    action: { kind: "disable-attack", target: "champion" },
  };
  const result = executeAbilityPrograms({
    state: {
      players: [],
      publicDeck: [],
      privateDecks: {},
      discardPile: [],
      champion: { card: { name: "챔피언" }, ownerId: "p1", currentHealth: 5 },
      challenger: null,
      events: [],
      logs: [],
    },
    programs: [program],
    trigger: "before-battle",
    ownerId: "p1",
  });

  assert.equal(result.champion.attackDisabled, true);
  assert.equal(result.events[0].kind, "disable-attack");
});

test("강제 파괴 필드 조작은 지정한 캐릭터를 버림 더미로 보낸다", () => {
  const championCard = { instanceId: "forced-destroy-target", name: "파괴 대상" };
  const result = executeAbilityPrograms({
    state: {
      players: [],
      publicDeck: [],
      privateDecks: {},
      discardPile: [],
      champion: { card: championCard, ownerId: "p1", currentHealth: 5 },
      challenger: null,
      events: [],
      logs: [],
    },
    programs: [{
      schemaVersion: 1,
      id: "destroy-champion",
      cardType: "effect",
      sourceText: "전투 직전 챔피언을 강제로 파괴한다.",
      trigger: "before-battle",
      effectType: "destruction",
      magnitude: 1,
      scope: "singleRole",
      condition: "always",
      action: { kind: "destroy-character", target: "champion" },
    }],
    trigger: "before-battle",
    ownerId: "p2",
  });

  assert.equal(result.champion, null);
  assert.equal(result.discardPile[0].instanceId, championCard.instanceId);
  assert.equal(result.events[0].kind, "destroy-character");
});

test("카드 조작 드로우는 통합 드로우 규칙으로 소유자 핸드에 카드를 넣는다", () => {
  const result = executeAbilityPrograms({
    state: {
      players: [{ id: "p1", name: "플레이어 1", hand: [] }],
      publicDeck: [{ instanceId: "public-draw:1", type: "character", grade: 3, ownerId: null }],
      privateDecks: { p1: [] },
      discardPile: [],
      champion: null,
      challenger: null,
      abilityRandomValues: [0],
      events: [],
      logs: [],
    },
    programs: [{
      schemaVersion: 1,
      id: "draw-one-card",
      cardType: "effect",
      sourceText: "카드 1장을 뽑는다.",
      trigger: "on-play",
      effectType: "draw",
      magnitude: 1,
      scope: "ownerDesignated",
      condition: "always",
      action: { kind: "draw-cards", target: "owner", amount: 1 },
    }],
    trigger: "on-play",
    ownerId: "p1",
  });

  assert.equal(result.players[0].hand[0].instanceId, "public-draw:1");
  assert.equal(result.players[0].hand[0].ownerId, "p1");
  assert.equal(result.publicDeck.length, 0);
  assert.equal(result.events[0].kind, "draw-cards");
});

test("강제 삽입은 새 인스턴스를 만들고 핸드 8장 제한을 즉시 적용한다", () => {
  const hand = Array.from({ length: 8 }, (_, index) => ({
    instanceId: `hand-${index}`,
    type: "character",
    grade: 3,
  }));
  const result = executeAbilityPrograms({
    state: {
      players: [{ id: "p1", name: "챔피언", hand }],
      publicDeck: [],
      privateDecks: { p1: [] },
      discardPile: [],
      champion: { ownerId: "p1", card: { health: 3 }, maxHealth: 5, currentHealth: 5 },
      challenger: null,
      effectSlots: [],
      abilityRandomValues: [0.9, 0],
      events: [],
      logs: [],
    },
    programs: [{
      schemaVersion: 1,
      id: "insert-card-test",
      cardType: "effect",
      sourceText: "챔피언 소유자에게 카드를 삽입한다.",
      trigger: "on-play",
      effectType: "forcedCardInsertion",
      magnitude: 1,
      scope: "singleRole",
      condition: "always",
      action: {
        kind: "insert-card",
        target: "championOwner",
        cardTemplate: { name: "삽입 훈련병", type: "character", grade: 3, attack: 3, health: 3, runtimeAbilities: [{ schemaVersion: 1, id: "template-draw", cardType: "character", sourceText: "카드 1장을 뽑는다.", trigger: "on-play", effectType: "draw", magnitude: 1, scope: "self", condition: "always", duration: { kind: "once" }, action: { kind: "draw-cards", target: "owner", amount: 1 } }] },
      },
    }],
    trigger: "on-play",
    ownerId: "p1",
  });

  assert.equal(result.players[0].hand.length, 8);
  const inserted = result.players[0].hand.find((card) => card.generatedByInsertion);
  assert.equal(inserted.removeInsteadOfDiscard, true);
  assert.equal(inserted.runtimeAbilities[0].id, `${inserted.instanceId}:template-draw`);
  assert.equal(new Set(result.players[0].hand.map((card) => card.instanceId)).size, 8);
});

test("고정턴 감소 자동 선택은 최대 남은 턴·동률 슬롯 1을 사용하고 즉시 보정을 해제한다", () => {
  const healthProgram = {
    schemaVersion: 1,
    id: "health-bonus",
    cardType: "effect",
    sourceText: "필드 최대체력 +2",
    trigger: "continuous",
    effectType: "statChange",
    magnitude: 2,
    scope: "field",
    condition: "always",
    action: { kind: "field-stats", target: "field", attack: 0, maxHealth: 2 },
  };
  const reduceProgram = {
    schemaVersion: 1,
    id: "reduce-fixed-turns",
    cardType: "joker",
    sourceText: "효과 고정턴을 2 감소시킨다.",
    trigger: "reaction",
    effectType: "fixedTurnReduction",
    magnitude: 2,
    scope: "singleRole",
    condition: "always",
    action: { kind: "reduce-fixed-turns", target: "effect-slot", amount: 2 },
  };
  const makeState = (turns) => ({
    players: [], publicDeck: [], privateDecks: {}, discardPile: [],
    champion: { card: { health: 2 }, ownerId: "p1", maxHealth: 5, currentHealth: 5 },
    challenger: null,
    effectSlots: turns.map((remainingFixedTurns, index) => ({
      card: { instanceId: `effect-${index}`, name: `효과 ${index + 1}`, runtimeAbilities: index === 0 ? [healthProgram] : [] },
      remainingFixedTurns,
    })),
    events: [], logs: [],
  });

  const largest = executeAbilityPrograms({ state: makeState([2, 4]), programs: [reduceProgram], trigger: "reaction", ownerId: "p1" });
  assert.deepEqual(largest.effectSlots.map((slot) => slot.remainingFixedTurns), [2, 2]);
  assert.equal(largest.events[0].slotIndex, 1);

  const tied = executeAbilityPrograms({ state: makeState([2, 2]), programs: [reduceProgram], trigger: "reaction", ownerId: "p1" });
  assert.equal(tied.events[0].slotIndex, 0);
  assert.equal(tied.effectSlots[0].card, null);
  assert.equal(tied.champion.maxHealth, 3);
  assert.equal(tied.champion.currentHealth, 3);
  assert.equal(tied.discardPile[0].instanceId, "effect-0");
});

test("무효화·종류 서치·효과카드 파괴를 세분화한 레이어로 실행한다", () => {
  const baseState = {
    players: [{ id: "p1", name: "플레이어", life: 40, hand: [] }],
    publicDeck: [{ instanceId: "searched:1", type: "character", grade: 3, ownerId: null }],
    privateDecks: { p1: [] }, discardPile: [], champion: null, challenger: null,
    effectSlots: [{ card: { instanceId: "effect:1", name: "파괴 효과", runtimeAbilities: [] }, remainingFixedTurns: 5 }],
    abilityRandomValues: [0], events: [], logs: [],
  };
  const make = (id, effectType, action) => ({
    schemaVersion: 1, id, cardType: "joker", sourceText: id, trigger: "reaction",
    effectType, magnitude: 1, scope: action.target === "owner" ? "ownerDesignated" : "singleRole",
    condition: "always", action,
  });
  const result = executeAbilityPrograms({
    state: baseState,
    programs: [
      make("damage", "directDamageOrHealing", { kind: "damage-life", target: "owner", amount: 5 }),
      make("search", "search", { kind: "search-card", target: "owner", cardType: "character" }),
      make("destroy-effect", "destruction", { kind: "destroy-effect", target: "effect-slot", slotIndex: 0 }),
      make("nullify", "effectNullification", { kind: "nullify-ability", target: "ability", targetProgramId: "damage" }),
    ],
    trigger: "reaction", ownerId: "p1",
  });

  assert.equal(result.players[0].life, 40);
  assert.equal(result.players[0].hand[0].instanceId, "searched:1");
  assert.equal(result.effectSlots[0].card, null);
  assert.equal(result.discardPile[0].instanceId, "effect:1");
  assert.ok(result.logs.some((log) => log.includes("무효화된 능력 damage")));
});

test("봉인된 필드 캐릭터가 원천인 능력은 실행하지 않는다", () => {
  const result = executeAbilityPrograms({
    state: {
      players: [{ id: "p1", name: "플레이어", life: 40, hand: [] }],
      publicDeck: [], privateDecks: { p1: [] }, discardPile: [], effectSlots: [],
      champion: { ownerId: "p1", abilitySealTurns: 1, card: { instanceId: "sealed:1" } },
      challenger: null, events: [], logs: [],
    },
    programs: [{
      schemaVersion: 1, id: "sealed-damage", cardType: "character",
      sourceText: "생명력 3 피해", trigger: "before-battle",
      effectType: "directDamageOrHealing", magnitude: 3, scope: "self",
      condition: "always", duration: { kind: "combat" },
      action: { kind: "damage-life", target: "owner", amount: 3 },
      runtimeOwnerId: "p1", runtimeSourceInstanceId: "sealed:1",
    }],
    trigger: "before-battle", ownerId: "p1",
  });

  assert.equal(result.players[0].life, 40);
  assert.ok(result.logs.some((log) => log.includes("봉인된 캐릭터")));
});

test("강제 교체는 제작자가 정한 등급·무작위 조건으로 비공개 손패 후보를 고른다", () => {
  const makeProgram = (replacementRule, gradeLimit) => ({
    schemaVersion: 1, id: `replace-${replacementRule}`, cardType: "joker",
    sourceText: "조건에 맞는 캐릭터로 강제 교체", trigger: "reaction",
    effectType: "forcedReplacement", magnitude: 1, scope: "singleRole", condition: "always",
    action: { kind: "force-replace", target: "champion", replacementRule, ...(gradeLimit ? { gradeLimit } : {}) },
  });
  const makeState = () => ({
    players: [{ id: "p1", name: "대상", hand: [
      { instanceId: "grade-3", type: "character", grade: 3, health: 3 },
      { instanceId: "grade-4", type: "character", grade: 4, health: 4 },
      { instanceId: "grade-6", type: "character", grade: 6, health: 6 },
    ] }],
    champion: { ownerId: "p1", card: { instanceId: "old", type: "character", grade: 5, health: 5 }, maxHealth: 8, currentHealth: 2 },
    challenger: null, publicDeck: [], privateDecks: {}, discardPile: [], effectSlots: [],
    abilityRandomValues: [0.99], events: [], logs: [],
  });

  const highest = executeAbilityPrograms({ state: makeState(), programs: [makeProgram("highest-grade")], trigger: "reaction", ownerId: "p2" });
  assert.equal(highest.champion.card.instanceId, "grade-6");

  const limitedRandom = executeAbilityPrograms({ state: makeState(), programs: [makeProgram("random-grade-at-most", 4)], trigger: "reaction", ownerId: "p2" });
  assert.equal(limitedRandom.champion.card.instanceId, "grade-4");
  assert.equal(limitedRandom.events[0].replacementRule, "random-grade-at-most");
});

test("지원하지 않는 강제 교체 조건은 실행 스키마 검증에서 반려한다", () => {
  const validation = validateAbilityProgram({
    schemaVersion: 1, id: "replace-unknown", cardType: "joker", sourceText: "마음에 드는 카드로 교체",
    trigger: "reaction", effectType: "forcedReplacement", magnitude: 1, scope: "singleRole", condition: "always",
    action: { kind: "force-replace", target: "champion", replacementRule: "creator-whim" },
  });
  assert.equal(validation.valid, false);
  assert.ok(validation.reasons.some((reason) => reason.includes("관리자 검토 대기열")));
});
