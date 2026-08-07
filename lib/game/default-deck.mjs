export const DEFAULT_TEST_DECK_ID = "built-in-default-deck-v1";

export const DEFAULT_TEST_SLOT_IDS = Object.freeze([
  "public-character-3",
  "public-character-4",
  "public-effect-3",
  "public-joker",
  "private-grade-6",
  "private-grade-5",
  "private-joker",
]);

const DEFAULT_TEST_CARDS = Object.freeze([
  Object.freeze({
    id: "default-training-soldier",
    slotId: "public-character-3",
    name: "훈련병",
    pool: "public",
    type: "character",
    grade: 3,
    attack: 3,
    health: 3,
    description: "능력 없음. 공격력 3, 실효 최대체력 5.",
  }),
  Object.freeze({
    id: "default-assault-swordsman",
    slotId: "public-character-4",
    name: "돌격 검사",
    pool: "public",
    type: "character",
    grade: 4,
    attack: 4,
    health: 4,
    description: "능력 없음. 공격력 4, 실효 최대체력 6.",
  }),
  Object.freeze({
    id: "default-battle-cry",
    slotId: "public-effect-3",
    name: "전장의 함성",
    pool: "public",
    type: "effect",
    grade: 3,
    fixedTurns: 3,
    runtimeEffect: Object.freeze({
      kind: "field-stats",
      attack: 1,
      maxHealth: 0,
    }),
    runtimeAbilities: Object.freeze([
      Object.freeze({
        schemaVersion: 1,
        id: "default-battle-cry:field-stats",
        cardType: "effect",
        sourceText: "필드 전체 캐릭터의 공격력을 1 올린다.",
        trigger: "continuous",
        effectType: "statChange",
        magnitude: 1,
        scope: "field",
        condition: "always",
        action: Object.freeze({
          kind: "field-stats",
          target: "field",
          attack: 1,
          maxHealth: 0,
        }),
      }),
    ]),
    description: "고정턴 3. 필드 전체 캐릭터의 공격력을 1 올린다.",
  }),
  Object.freeze({
    id: "default-emergency-supplies",
    slotId: "public-joker",
    name: "비상 보급",
    pool: "public",
    type: "joker",
    runtimeEffect: Object.freeze({ kind: "heal-life", amount: 3 }),
    runtimeAbilities: Object.freeze([
      Object.freeze({
        schemaVersion: 1,
        id: "default-emergency-supplies:heal-life",
        cardType: "joker",
        sourceText: "자신의 생명력을 3 회복한다.",
        trigger: "reaction",
        effectType: "directDamageOrHealing",
        magnitude: 3,
        scope: "ownerDesignated",
        condition: "always",
        action: Object.freeze({
          kind: "heal-life",
          target: "owner",
          amount: 3,
        }),
      }),
    ]),
    description: "자신의 생명력을 3 회복한 뒤 버린 카드 더미로 간다.",
  }),
  Object.freeze({
    id: "default-crown-breaker",
    slotId: "private-grade-6",
    name: "왕관 파괴자",
    pool: "private",
    type: "character",
    grade: 6,
    attack: 6,
    health: 7,
    description: "능력 없음. 공격력 6, 실효 최대체력 11.",
  }),
  Object.freeze({
    id: "default-steel-formation",
    slotId: "private-grade-5",
    name: "강철 진형",
    pool: "private",
    type: "effect",
    grade: 5,
    fixedTurns: 5,
    runtimeEffect: Object.freeze({
      kind: "field-stats",
      attack: 2,
      maxHealth: 2,
    }),
    runtimeAbilities: Object.freeze([
      Object.freeze({
        schemaVersion: 1,
        id: "default-steel-formation:field-stats",
        cardType: "effect",
        sourceText: "필드 전체 캐릭터의 공격력과 실효 최대체력을 각각 2 올린다.",
        trigger: "continuous",
        effectType: "statChange",
        magnitude: 4,
        scope: "field",
        condition: "always",
        action: Object.freeze({
          kind: "field-stats",
          target: "field",
          attack: 2,
          maxHealth: 2,
        }),
      }),
    ]),
    description:
      "고정턴 5. 필드 전체 캐릭터의 공격력과 실효 최대체력을 각각 2 올린다.",
  }),
  Object.freeze({
    id: "default-crown-snipe",
    slotId: "private-joker",
    name: "왕관 저격",
    pool: "private",
    type: "joker",
    runtimeEffect: Object.freeze({
      kind: "damage-character",
      role: "champion",
      amount: 3,
    }),
    runtimeAbilities: Object.freeze([
      Object.freeze({
        schemaVersion: 1,
        id: "default-crown-snipe:damage-champion",
        cardType: "joker",
        sourceText: "챔피언 역할의 캐릭터에게 피해 3을 준다.",
        trigger: "reaction",
        effectType: "directDamageOrHealing",
        magnitude: 3,
        scope: "singleRole",
        condition: "always",
        action: Object.freeze({
          kind: "damage-character",
          target: "champion",
          amount: 3,
        }),
      }),
    ]),
    description:
      "챔피언 역할의 캐릭터에게 피해 3을 준 뒤 버린 카드 더미로 간다.",
  }),
]);

export function getDefaultTestCards() {
  return DEFAULT_TEST_CARDS.map((card) => ({ ...card }));
}

export function createDefaultTestDeckDraft() {
  return {
    id: DEFAULT_TEST_DECK_ID,
    name: "기본 구성 덱",
    sixStarType: "character",
    drafts: Object.fromEntries(
      DEFAULT_TEST_CARDS.map((card) => [
        card.slotId,
        `${card.name} — ${card.description}`,
      ]),
    ),
    completedSlotIds: [...DEFAULT_TEST_SLOT_IDS],
    builtIn: true,
  };
}
