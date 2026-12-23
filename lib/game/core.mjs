import { calculateTierPoints, STRENGTH_LABELS } from "./ability-tiers.mjs";
import { JOKER_POINT_LIMIT } from "./balance-limits.mjs";

const CHARACTER_STAT_BUDGETS = Object.freeze({
  3: Object.freeze({ min: 6, max: 6 }),
  4: Object.freeze({ min: 8, max: 8 }),
  5: Object.freeze({ min: 10, max: 11 }),
  6: Object.freeze({ min: 13, max: 14 }),
});

const EFFECT_CARD_BUDGETS = Object.freeze({
  3: 9,
  4: 12,
  5: 16,
  6: 20,
});

export const EFFECT_TYPE_COEFFICIENTS = Object.freeze({
  statChange: 1,
  directDamageOrHealing: 1.5,
  statusEffect: 3,
  draw: 2,
  search: 3,
  forcedDiscard: 4,
  forcedCardInsertion: 4,
  forcedReplacement: 4,
  destruction: 7,
  fixedTurnReduction: 3,
  effectNullification: 5,
  evolution: 3,
});

export const AI_EFFECT_TYPE_OPTIONS = Object.freeze([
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

export const AI_FORCED_INSERTION_INSTRUCTION =
  "강제 카드 삽입 능력은 삽입할 카드 원본을 함께 설계한다. 3성 캐릭터는 공격력+체력 6 이하, 3성 효과카드와 조커는 예산 9 이하로 제한하며 게임 중 새 설계를 생성하지 않는다.";

export const ABILITY_RESOLUTION_LAYERS = Object.freeze({
  effectNullification: 1,
  statusEffect: 2,
  evolution: 3,
  forcedReplacement: 4,
  destruction: 4,
  fixedTurnReduction: 4,
  draw: 5,
  search: 5,
  forcedDiscard: 5,
  forcedCardInsertion: 5,
  statChange: 6,
  directDamageOrHealing: 6,
});

export const SCOPE_MULTIPLIERS = Object.freeze({
  self: 1,
  ownerDesignated: 1,
  field: 1.5,
  singleRole: 2,
});

export const CONDITION_MULTIPLIERS = Object.freeze({
  always: 1,
  specific: 0.7,
  opponentAction: 0.5,
});

export const INITIAL_PLAYER_LIFE = 40;

export function orderAbilityResolutions(
  abilities,
  resolutionLayers = ABILITY_RESOLUTION_LAYERS,
) {
  if (!Array.isArray(abilities)) {
    throw new TypeError("능력 목록은 배열이어야 합니다.");
  }

  return abilities
    .map((ability, index) => {
      const effectType = ability?.effectType;
      const layer = resolutionLayers[effectType];

      if (layer === undefined) {
        throw new RangeError(
          `확정되지 않은 능력 처리 레이어입니다: ${String(effectType)}`,
        );
      }

      return { ability, index, layer };
    })
    .sort((left, right) => left.layer - right.layer || right.index - left.index)
    .map(({ ability }) => ability);
}

function assertFiniteNumber(value, name) {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${name}은(는) 유한한 숫자여야 합니다.`);
  }
}

function assertNonNegativeInteger(value, name) {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name}은(는) 0 이상의 정수여야 합니다.`);
  }
}

function assertPositiveInteger(value, name) {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name}은(는) 1 이상의 정수여야 합니다.`);
  }
}

function readCoefficient(table, key, name) {
  if (!Object.hasOwn(table, key)) {
    throw new RangeError(`확정되지 않은 ${name} 값입니다: ${String(key)}`);
  }

  return table[key];
}

function readGradeValue(table, grade, name) {
  if (!Object.hasOwn(table, grade)) {
    throw new RangeError(`${name} 등급은 3, 4, 5, 6 중 하나여야 합니다.`);
  }

  return table[grade];
}

function calculateDurationMultiplier(duration) {
  if (!duration || typeof duration !== "object") {
    throw new TypeError("캐릭터 카드 능력에는 지속성 분류가 필요합니다.");
  }

  switch (duration.kind) {
    case "once":
      return 1;
    case "combat":
      return 1.3;
    case "turns":
      if (!Number.isInteger(duration.turns) || duration.turns < 1) {
        throw new RangeError("N턴 지속의 턴 수는 1 이상의 정수여야 합니다.");
      }
      return 1 + duration.turns * 0.2;
    case "permanent":
      return 2;
    default:
      throw new RangeError(
        `확정되지 않은 지속성 값입니다: ${String(duration.kind)}`,
      );
  }
}

export function roundGameValue(value) {
  assertFiniteNumber(value, "반올림할 값");
  return Math.round(value);
}

export function calculateEffectiveHealth(printedHealth) {
  assertNonNegativeInteger(printedHealth, "인쇄 체력");
  return roundGameValue(printedHealth * 1.5);
}

export function calculatePowerScore({
  cardType,
  effectType,
  magnitude,
  scope,
  condition,
  duration,
  targetGradeDifference,
  effectCoefficients = EFFECT_TYPE_COEFFICIENTS,
  strength,
  action,
  trigger,
}) {
  // 약·중·강 카드는 등급표 점수를 쓴다. 아래 계수 공식은 이전에 저장된 카드 호환용이다.
  if (strength !== undefined) {
    return calculateTierPoints({ cardType, action, strength, trigger, condition, targetGradeDifference });
  }
  if (!["character", "effect", "joker"].includes(cardType)) {
    throw new RangeError(`확정되지 않은 카드 종류입니다: ${String(cardType)}`);
  }

  assertFiniteNumber(magnitude, "수치크기");
  if (magnitude <= 0) {
    throw new RangeError("수치크기는 0보다 커야 합니다.");
  }

  const isEvolution = effectType === "evolution";
  if (targetGradeDifference !== undefined && effectType !== "evolution") {
    throw new TypeError("등급차이는 지정 진화 능력에만 사용할 수 있습니다.");
  }
  if (isEvolution) {
    if (targetGradeDifference === undefined) {
      throw new TypeError("진화 능력에는 대상 등급차이가 필요합니다.");
    }
    assertNonNegativeInteger(targetGradeDifference, "지정 진화 등급차이");
    if (targetGradeDifference > 3) {
      throw new RangeError("지정 진화 등급차이는 0~3이어야 합니다.");
    }
    if (duration !== undefined) {
      throw new TypeError("지정 진화 전용 공식은 지속배율을 사용하지 않습니다.");
    }
  }

  const effectCoefficient = isEvolution
    ? 3 + Math.max(1, targetGradeDifference)
    : readCoefficient(effectCoefficients, effectType, "효과유형");
  const scopeMultiplier = readCoefficient(SCOPE_MULTIPLIERS, scope, "범위");
  const conditionMultiplier = readCoefficient(
    CONDITION_MULTIPLIERS,
    condition,
    "조건",
  );
  const durationMultiplier =
    cardType === "character" && !isEvolution
      ? calculateDurationMultiplier(duration)
      : 1;

  if (cardType !== "character" && duration !== undefined) {
    throw new TypeError("효과 카드와 조커 카드는 지속배율을 사용하지 않습니다.");
  }

  return (
    effectCoefficient *
    magnitude *
    scopeMultiplier *
    durationMultiplier *
    conditionMultiplier
  );
}

const EFFECT_TYPE_LABELS = Object.freeze({
  statChange: "스탯 변경", directDamageOrHealing: "피해·회복", statusEffect: "상태이상",
  draw: "드로우", search: "서치", forcedDiscard: "버리기 강요",
  forcedCardInsertion: "강제 삽입", forcedReplacement: "강제 교체", destruction: "파괴",
  fixedTurnReduction: "고정턴 감소", effectNullification: "효과 무효화", evolution: "진화",
});
const SCOPE_LABELS = Object.freeze({ self: "자신", ownerDesignated: "소유자 지정", field: "전체 필드", singleRole: "편측" });
const CONDITION_LABELS = Object.freeze({ always: "무조건", specific: "특정 조건", opponentAction: "상대 행동 조건" });

export function getPowerScoreBreakdown(input) {
  const score = calculatePowerScore(input);
  if (input.strength !== undefined) {
    return { score, strength: input.strength, formula: `${EFFECT_TYPE_LABELS[input.effectType] ?? input.effectType} · ${STRENGTH_LABELS[input.strength]} = ${score}점` };
  }
  const isEvolution = input.effectType === "evolution";
  const effectCoefficient = isEvolution
    ? 3 + Math.max(1, input.targetGradeDifference)
    : readCoefficient(input.effectCoefficients ?? EFFECT_TYPE_COEFFICIENTS, input.effectType, "효과유형");
  const scopeMultiplier = readCoefficient(SCOPE_MULTIPLIERS, input.scope, "범위");
  const conditionMultiplier = readCoefficient(CONDITION_MULTIPLIERS, input.condition, "조건");
  const durationMultiplier = input.cardType === "character" && !isEvolution ? calculateDurationMultiplier(input.duration) : 1;
  const factors = [
    `${EFFECT_TYPE_LABELS[input.effectType] ?? input.effectType}(${effectCoefficient})`,
    `수치 ${input.magnitude}`,
    `${SCOPE_LABELS[input.scope] ?? input.scope}(${scopeMultiplier})`,
    `${CONDITION_LABELS[input.condition] ?? input.condition}(${conditionMultiplier})`,
  ];
  if (durationMultiplier !== 1) factors.push(`지속(${durationMultiplier})`);
  return { score, effectCoefficient, magnitude: input.magnitude, scopeMultiplier, conditionMultiplier, durationMultiplier, formula: `${factors.join(" × ")} = ${score}점` };
}

export function calculateCardPowerScore(cardType, abilities) {
  if (!Array.isArray(abilities)) {
    throw new TypeError("능력 목록은 배열이어야 합니다.");
  }

  return abilities.reduce(
    (total, ability) =>
      total + calculatePowerScore({ cardType, ...ability }),
    0,
  );
}

export function calculateCharacterStatBudget(grade, powerScore) {
  const base = readGradeValue(
    CHARACTER_STAT_BUDGETS,
    grade,
    "캐릭터 카드",
  );
  assertFiniteNumber(powerScore, "파워점수");
  if (powerScore < 0) {
    throw new RangeError("파워점수는 0 이상이어야 합니다.");
  }

  const deduction = roundGameValue(powerScore / 2);

  return {
    base,
    deduction,
    min: base.min - deduction,
    max: base.max - deduction,
  };
}

export function generateCharacterCard({
  name,
  grade,
  attack,
  health,
  abilities,
}) {
  assertPositiveInteger(attack, "공격력");
  assertNonNegativeInteger(health, "체력");

  const powerScore = calculateCardPowerScore("character", abilities);
  const statBudget = calculateCharacterStatBudget(grade, powerScore);
  const statTotal = attack + health;
  const abilityLimit = grade <= 4 ? 2 : 4;
  const reasons = [];

  if (typeof name !== "string" || name.trim().length === 0) {
    reasons.push("카드 이름이 필요합니다.");
  }
  if (abilities.length < 1 || abilities.length > abilityLimit) {
    reasons.push(
      `${grade}성 캐릭터의 능력 수는 1개 이상 ${abilityLimit}개 이하여야 합니다.`,
    );
  }
  if (statTotal < statBudget.min || statTotal > statBudget.max) {
    reasons.push(
      `공격력과 체력의 합은 ${statBudget.min}~${statBudget.max}여야 합니다.`,
    );
  }

  return {
    type: "character",
    name: name.trim(),
    grade,
    attack,
    health,
    effectiveMaxHealth: calculateEffectiveHealth(health),
    abilities,
    powerScore,
    statBudget,
    statRevisionCount: 0,
    validation: {
      valid: reasons.length === 0,
      reasons,
    },
  };
}

export function reviseCharacterCardStats({ card, attack, health }) {
  if (card?.type !== "character") {
    throw new TypeError("캐릭터 카드만 스탯을 수정할 수 있습니다.");
  }
  if ((card.statRevisionCount ?? 0) >= 1) {
    throw new RangeError("카드 스탯은 카드당 1회만 수정할 수 있습니다.");
  }

  const revised = generateCharacterCard({
    name: card.name,
    grade: card.grade,
    attack,
    health,
    abilities: card.abilities ?? card.runtimeAbilities,
  });
  if (!revised.validation.valid) {
    throw new RangeError(revised.validation.reasons.join(" "));
  }

  return {
    ...card,
    ...revised,
    statRevisionCount: (card.statRevisionCount ?? 0) + 1,
  };
}

export function recommendEffectFixedTurns(grade, powerScore) {
  const budget = readGradeValue(EFFECT_CARD_BUDGETS, grade, "효과 카드");
  assertFiniteNumber(powerScore, "파워점수");
  if (powerScore < 0) {
    throw new RangeError("파워점수는 0 이상이어야 합니다.");
  }

  return Math.max(0, Math.floor((budget - powerScore) / 2));
}

export function generateEffectCard({ name, grade, fixedTurns, abilities }) {
  const powerScore = calculateCardPowerScore("effect", abilities);
  const budget = readGradeValue(EFFECT_CARD_BUDGETS, grade, "효과 카드");
  const resolvedFixedTurns =
    fixedTurns === undefined
      ? recommendEffectFixedTurns(grade, powerScore)
      : fixedTurns;

  assertNonNegativeInteger(resolvedFixedTurns, "고정턴");

  const usedBudget = powerScore + resolvedFixedTurns * 2;
  const reasons = [];
  if (typeof name !== "string" || name.trim().length === 0) {
    reasons.push("카드 이름이 필요합니다.");
  }
  if (usedBudget > budget) {
    reasons.push(
      `능력과 고정턴이 예산을 ${usedBudget - budget}점 초과합니다.`,
    );
  }

  return {
    type: "effect",
    name: name.trim(),
    grade,
    fixedTurns: resolvedFixedTurns,
    abilities,
    powerScore,
    budget: {
      total: budget,
      used: usedBudget,
      remaining: budget - usedBudget,
    },
    validation: {
      valid: reasons.length === 0,
      reasons,
    },
  };
}

export function generateJokerCard({ name, abilities }) {
  const powerScore = calculateCardPowerScore("joker", abilities);
  const reasons = [];
  if (typeof name !== "string" || name.trim().length === 0) {
    reasons.push("카드 이름이 필요합니다.");
  }
  if (powerScore > JOKER_POINT_LIMIT) {
    reasons.push(`조커 능력 합계는 ${JOKER_POINT_LIMIT}점을 넘을 수 없습니다.`);
  }

  return {
    type: "joker",
    name: name.trim(),
    abilities,
    powerScore,
    validation: {
      valid: reasons.length === 0,
      reasons,
    },
  };
}

function normalizeCombatant(combatant, role) {
  if (!combatant || typeof combatant !== "object") {
    throw new TypeError(`${role} 정보가 필요합니다.`);
  }
  if (typeof combatant.ownerId !== "string" || combatant.ownerId.length === 0) {
    throw new TypeError(`${role} 소유자 ID가 필요합니다.`);
  }

  assertPositiveInteger(combatant.attack, `${role} 공격력`);
  assertNonNegativeInteger(combatant.printedHealth, `${role} 인쇄 체력`);

  const maxHealth =
    combatant.maxHealth ?? calculateEffectiveHealth(combatant.printedHealth);
  assertPositiveInteger(maxHealth, `${role} 실효 최대체력`);
  const currentHealth = combatant.currentHealth ?? maxHealth;
  if (!Number.isInteger(currentHealth) || currentHealth < 1 || currentHealth > maxHealth) {
    throw new RangeError(`${role} 현재 체력은 1~${maxHealth}여야 합니다.`);
  }

  return {
    ownerId: combatant.ownerId,
    attack: combatant.attack,
    printedHealth: combatant.printedHealth,
    maxHealth,
    currentHealth,
  };
}

function recoverWinner(combatant, remainingHealth) {
  const damageTaken = combatant.currentHealth - remainingHealth;
  const recoveredHealth = roundGameValue(damageTaken / 2);

  return {
    damageTaken,
    recoveredHealth,
    finalHealth: Math.min(
      combatant.maxHealth,
      remainingHealth + recoveredHealth,
    ),
  };
}

export function resolveBattle({ champion, challenger, championCanAttack = true, challengerCanAttack = true }) {
  const normalizedChampion = normalizeCombatant(champion, "챔피언");
  const normalizedChallenger = normalizeCombatant(challenger, "도전자");

  if (!championCanAttack && !challengerCanAttack) {
    return {
      outcome: "mutual-attack-disabled",
      rounds: 0,
      nextChampion: "champion",
      champion: { ...normalizedChampion, finalHealth: normalizedChampion.currentHealth, recoveredHealth: 0 },
      challenger: { ...normalizedChallenger, finalHealth: 0, recoveredHealth: 0 },
      lifeDamage: [],
    };
  }

  const roundsToDefeatChampion =
    challengerCanAttack ? Math.ceil(normalizedChampion.currentHealth / normalizedChallenger.attack) : Number.POSITIVE_INFINITY;
  const roundsToDefeatChallenger =
    championCanAttack ? Math.ceil(normalizedChallenger.currentHealth / normalizedChampion.attack) : Number.POSITIVE_INFINITY;
  const rounds = Math.min(
    roundsToDefeatChampion,
    roundsToDefeatChallenger,
  );
  const championRemaining =
    normalizedChampion.currentHealth - (challengerCanAttack ? normalizedChallenger.attack : 0) * rounds;
  const challengerRemaining =
    normalizedChallenger.currentHealth - (championCanAttack ? normalizedChampion.attack : 0) * rounds;
  const championDestroyed = championRemaining <= 0;
  const challengerDestroyed = challengerRemaining <= 0;

  if (championDestroyed && challengerDestroyed) {
    return {
      outcome: "double-ko",
      rounds,
      nextChampion: null,
      champion: {
        ...normalizedChampion,
        finalHealth: 0,
        recoveredHealth: 0,
      },
      challenger: {
        ...normalizedChallenger,
        finalHealth: 0,
        recoveredHealth: 0,
      },
      lifeDamage: [
        {
          playerId: normalizedChallenger.ownerId,
          amount: normalizedChampion.attack,
        },
        {
          playerId: normalizedChampion.ownerId,
          amount: roundGameValue(normalizedChallenger.attack / 2),
        },
      ],
    };
  }

  if (challengerDestroyed) {
    const recovery = recoverWinner(normalizedChampion, championRemaining);

    return {
      outcome: "champion-wins",
      rounds,
      nextChampion: "champion",
      champion: {
        ...normalizedChampion,
        finalHealth: recovery.finalHealth,
        recoveredHealth: recovery.recoveredHealth,
      },
      challenger: {
        ...normalizedChallenger,
        finalHealth: 0,
        recoveredHealth: 0,
      },
      lifeDamage: [
        {
          playerId: normalizedChallenger.ownerId,
          amount: normalizedChampion.attack,
        },
      ],
    };
  }

  const recovery = recoverWinner(normalizedChallenger, challengerRemaining);

  return {
    outcome: "challenger-wins",
    rounds,
    nextChampion: "challenger",
    champion: {
      ...normalizedChampion,
      finalHealth: 0,
      recoveredHealth: 0,
    },
    challenger: {
      ...normalizedChallenger,
      finalHealth: recovery.finalHealth,
      recoveredHealth: recovery.recoveredHealth,
    },
    lifeDamage: [
      {
        playerId: normalizedChampion.ownerId,
        amount: normalizedChallenger.attack,
      },
    ],
  };
}

export function calculateCrownWeightSplash({
  championWinStreak,
  championOwnerId,
  challengerOwnerId,
  players,
}) {
  assertNonNegativeInteger(championWinStreak, "챔피언 연승 수");
  if (!Array.isArray(players)) {
    throw new TypeError("플레이어 목록은 배열이어야 합니다.");
  }
  if (championWinStreak < 3) {
    return [];
  }

  return players
    .filter(
      (player) =>
        player.life > 0 &&
        player.id !== championOwnerId &&
        player.id !== challengerOwnerId,
    )
    .map((player) => ({ playerId: player.id, amount: 2 }));
}

export function calculatePrivateDrawProbability({
  remainingPrivateCards,
  remainingPublicCards,
  playerCount,
}) {
  assertNonNegativeInteger(remainingPrivateCards, "남은 개인 카드 수");
  assertNonNegativeInteger(remainingPublicCards, "남은 공용 카드 수");
  if (!Number.isInteger(playerCount) || playerCount < 3 || playerCount > 10) {
    throw new RangeError("플레이어 수는 3~10명이어야 합니다.");
  }

  const denominator = remainingPublicCards + remainingPrivateCards * 4;
  if (denominator === 0) {
    throw new RangeError("남은 카드가 없어 드로우 확률을 계산할 수 없습니다.");
  }

  return (
    ((remainingPrivateCards * (playerCount - 2)) / denominator) *
    100
  );
}
