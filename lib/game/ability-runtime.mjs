import {
  ABILITY_RESOLUTION_LAYERS,
  EFFECT_TYPE_COEFFICIENTS,
  INITIAL_PLAYER_LIFE,
  calculateEffectiveHealth,
  calculateCharacterStatBudget,
  calculatePowerScore,
  orderAbilityResolutions,
} from "./core.mjs";
import {
  autoDiscardToHandLimit,
  drawCards,
} from "./engine.mjs";

import { getTierMagnitude, matchesTierNumbers, STRENGTH_LABELS } from "./ability-tiers.mjs";
import {
  MAX_SKIP_TURNS,
  stackFieldBonuses,
  takeWithinTurnLimit,
} from "./balance-limits.mjs";

export const ABILITY_RUNTIME_SCHEMA_VERSION = 1;
export const FORCED_REPLACEMENT_RULES = Object.freeze([
  "lowest-grade",
  "highest-grade",
  "random",
  "random-grade-at-most",
  "random-grade-at-least",
]);

export const ABILITY_RUNTIME_TRIGGERS = Object.freeze([
  "continuous",
  "on-play",
  "reaction",
  "before-battle",
  "after-battle",
  "turn-start",
  "turn-end",
  "on-destroyed",
]);

export const ACTION_EFFECT_TYPES = Object.freeze({
  "field-stats": "statChange",
  "heal-life": "directDamageOrHealing",
  "damage-life": "directDamageOrHealing",
  "damage-character": "directDamageOrHealing",
  "disable-attack": "statusEffect",
  "destroy-character": "destruction",
  "draw-cards": "draw",
  "insert-card": "forcedCardInsertion",
  "reduce-fixed-turns": "fixedTurnReduction",
  "nullify-ability": "effectNullification",
  "search-card": "search",
  "destroy-effect": "destruction",
  "skip-turns": "statusEffect",
  "seal-character": "statusEffect",
  "force-discard": "forcedDiscard",
  "force-replace": "forcedReplacement",
  "designated-evolution": "evolution",
});

export const ACTION_TARGETS = Object.freeze({
  "field-stats": ["field"],
  "heal-life": ["owner"],
  "damage-life": ["owner"],
  "damage-character": ["champion", "challenger", "self", "opponent"],
  "disable-attack": ["champion", "challenger", "opponent"],
  "destroy-character": ["champion", "challenger", "opponent"],
  "draw-cards": ["owner"],
  "insert-card": ["championOwner", "challengerOwner"],
  "reduce-fixed-turns": ["effect-slot"],
  "nullify-ability": ["ability"],
  "search-card": ["owner"],
  "destroy-effect": ["effect-slot"],
  "skip-turns": ["championOwner", "challengerOwner"],
  "seal-character": ["champion", "challenger"],
  "force-discard": ["championOwner", "challengerOwner"],
  "force-replace": ["champion", "challenger"],
  "designated-evolution": ["self"],
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function cardsForDiscard(cards) {
  return cards.filter((card) => !card?.removeInsteadOfDiscard);
}

function validateInsertedCardTemplate(template, reasons) {
  if (!isPlainObject(template) || typeof template.name !== "string" || !template.name.trim()) {
    reasons.push("강제 삽입에는 이름이 있는 카드 원본이 필요합니다.");
    return;
  }
  if (!['character', 'effect', 'joker'].includes(template.type)) {
    reasons.push("강제 삽입 카드 종류가 올바르지 않습니다.");
    return;
  }
  if (template.type === "character") {
    if (template.grade !== 3 || !isPositiveInteger(template.attack) || !isPositiveInteger(template.health) || template.attack + template.health > 6) {
      reasons.push("삽입 캐릭터는 3성이며 공격력·체력 총합이 6 이하여야 합니다.");
    }
    return;
  }
  const programs = Array.isArray(template.runtimeAbilities) ? template.runtimeAbilities : [];
  let abilityBudget = 0;
  for (const embedded of programs) {
    const validation = validateAbilityProgram(embedded);
    if (!validation.valid) {
      reasons.push(`삽입 카드 능력이 유효하지 않습니다: ${validation.reasons.join(" ")}`);
    } else {
      abilityBudget += validation.powerScore;
    }
  }
  if (template.type === "effect") {
    if (template.grade !== 3 || !isPositiveInteger(template.fixedTurns) || abilityBudget + template.fixedTurns * 2 > 9) {
      reasons.push("삽입 효과카드는 3성이며 능력 점수와 고정턴 예산 합이 9 이하여야 합니다.");
    }
  } else if (abilityBudget > 9) {
    reasons.push("삽입 조커의 능력 예산은 9 이하여야 합니다.");
  }
}

function validateEvolutionCardTemplate(template, reasons) {
  if (!isPlainObject(template) || template.type !== "character") {
    reasons.push("진화 결과에는 고정된 캐릭터 카드 원본이 필요합니다.");
    return;
  }
  if (typeof template.name !== "string" || !template.name.trim()) reasons.push("진화 결과 카드 이름이 필요합니다.");
  if (!Number.isInteger(template.grade) || template.grade < 3 || template.grade > 6) reasons.push("진화 결과 카드 등급은 3~6이어야 합니다.");
  if (!isPositiveInteger(template.attack) || !isPositiveInteger(template.health)) reasons.push("진화 결과 카드의 공격력과 체력은 1 이상의 정수여야 합니다.");
  const abilities = Array.isArray(template.runtimeAbilities) ? template.runtimeAbilities : [];
  const abilityLimit = template.grade <= 4 ? 2 : 4;
  if (abilities.length > abilityLimit) reasons.push(`${template.grade}성 진화 결과의 능력은 최대 ${abilityLimit}개입니다.`);
  let powerScore = 0;
  for (const ability of abilities) {
    if (ability?.action?.kind === "designated-evolution") {
      reasons.push("진화 결과 카드 안에 또 다른 진화 결과를 중첩할 수 없습니다.");
      continue;
    }
    const validation = validateAbilityProgram(ability);
    if (!validation.valid) reasons.push(`진화 결과 카드 능력이 유효하지 않습니다: ${validation.reasons.join(" ")}`);
    else powerScore += validation.powerScore;
  }
  if (Number.isInteger(template.grade) && template.grade >= 3 && template.grade <= 6 && isPositiveInteger(template.attack) && isPositiveInteger(template.health)) {
    const budget = calculateCharacterStatBudget(template.grade, powerScore);
    const total = template.attack + template.health;
    if (total < budget.min || total > budget.max) reasons.push(`진화 결과 카드의 공격력과 체력 합은 능력 예산을 반영해 ${budget.min}~${budget.max}여야 합니다.`);
  }
}

function copyProgram(program, idPrefix) {
  return {
    ...program,
    ...(idPrefix ? { id: `${idPrefix}:${program.id}` } : {}),
    action: { ...program.action },
    ...(program.duration ? { duration: { ...program.duration } } : {}),
  };
}

function validateAction(program, reasons) {
  const action = program.action;
  if (!isPlainObject(action) || !Object.hasOwn(ACTION_EFFECT_TYPES, action.kind)) {
    reasons.push("확정되지 않은 실행 행동입니다.");
    return;
  }
  if (ACTION_EFFECT_TYPES[action.kind] !== program.effectType) {
    reasons.push("효과유형과 실행 행동이 일치하지 않습니다.");
  }
  if (!ACTION_TARGETS[action.kind].includes(action.target)) {
    reasons.push("실행 행동에 허용되지 않은 대상입니다.");
  }
  if (program.condition === "specific" && action.kind !== "designated-evolution") {
    if (!isPlainObject(action.encounter) || typeof action.encounter.cardName !== "string" || !action.encounter.cardName.trim()) {
      reasons.push("특정 조건에는 필드에서 확인할 encounter.cardName이 필요합니다.");
    }
  }
  if (program.condition !== "specific" && action.encounter !== undefined) {
    reasons.push("encounter 조건은 condition이 specific일 때만 사용할 수 있습니다.");
  }
  if (program.condition === "opponentAction" && program.trigger !== "reaction") {
    reasons.push("상대 행동 조건은 상대 행동 직후의 reaction 트리거에서만 실행할 수 있습니다.");
  }

  if (action.kind === "field-stats") {
    const attack = action.attack ?? 0;
    const maxHealth = action.maxHealth ?? 0;
    if (
      !Number.isInteger(attack) ||
      !Number.isInteger(maxHealth) ||
      attack < 0 ||
      maxHealth < 0 ||
      attack + maxHealth < 1
    ) {
      reasons.push("필드 스탯 증가는 0 이상의 정수이며 합계가 1 이상이어야 합니다.");
    }
    if (program.trigger !== "continuous") {
      reasons.push("필드 스탯 증가는 continuous 트리거만 사용할 수 있습니다.");
    }
    if (program.magnitude !== attack + maxHealth) {
      reasons.push("필드 스탯 수치크기는 공격력·최대체력 변화량의 합과 같아야 합니다.");
    }
  }

  if (["heal-life", "damage-life", "damage-character"].includes(action.kind)) {
    if (!isPositiveInteger(action.amount)) {
      reasons.push("피해·회복 수치는 1 이상의 정수여야 합니다.");
    }
  }
  if (action.kind === "draw-cards" && !isPositiveInteger(action.amount)) {
    reasons.push("드로우 장수는 1 이상의 정수여야 합니다.");
  }
  if (action.kind === "insert-card") {
    if (program.magnitude !== 1) {
      reasons.push("강제 카드 삽입 수치크기는 1로 고정됩니다.");
    }
    validateInsertedCardTemplate(action.cardTemplate, reasons);
  }
  if (action.kind === "reduce-fixed-turns") {
    if (!isPositiveInteger(action.amount)) {
      reasons.push("고정턴 감소량은 1 이상의 정수여야 합니다.");
    }
    if (action.slotIndex !== undefined && ![0, 1].includes(action.slotIndex)) {
      reasons.push("효과 슬롯은 0 또는 1이어야 합니다.");
    }
  }
  if (action.kind === "nullify-ability" && (typeof action.targetProgramId !== "string" || !action.targetProgramId)) {
    reasons.push("효과 무효화에는 대상 능력 ID가 필요합니다.");
  }
  if (action.kind === "search-card" && !["character", "effect", "joker"].includes(action.cardType)) {
    reasons.push("서치는 캐릭터·효과·조커 중 한 종류를 지정해야 합니다.");
  }
  if (action.kind === "destroy-effect" && action.slotIndex !== undefined && ![0, 1].includes(action.slotIndex)) {
    reasons.push("파괴할 효과 슬롯은 0 또는 1이어야 합니다.");
  }
  if (action.kind === "skip-turns" && !isPositiveInteger(action.amount)) reasons.push("턴 스킵 횟수는 1 이상이어야 합니다.");
  if (action.kind === "seal-character" && action.amount !== 1) reasons.push("능력 봉인은 1턴으로 고정됩니다.");
  if (action.kind === "force-discard" && (!isPositiveInteger(action.amount) || action.amount > 2)) reasons.push("버리기 강요는 1~2장이어야 합니다.");
  if (action.kind === "force-replace") {
    const rule = action.replacementRule ?? "lowest-grade";
    if (!FORCED_REPLACEMENT_RULES.includes(rule)) {
      reasons.push("지원하지 않는 강제 교체 조건입니다. 관리자 검토 대기열에 등록해야 합니다.");
    }
    const usesGradeLimit = rule === "random-grade-at-most" || rule === "random-grade-at-least";
    if (usesGradeLimit && (!Number.isInteger(action.gradeLimit) || action.gradeLimit < 3 || action.gradeLimit > 6)) {
      reasons.push("등급 조건 강제 교체에는 3~6 사이의 gradeLimit이 필요합니다.");
    }
    if (!usesGradeLimit && action.gradeLimit !== undefined) {
      reasons.push("등급 조건이 아닌 강제 교체에는 gradeLimit을 사용할 수 없습니다.");
    }
  }

  if (action.kind === "disable-attack" && program.trigger !== "before-battle") {
    reasons.push("공격 불가는 before-battle 트리거만 사용할 수 있습니다.");
  }
  if (action.kind === "destroy-character" && program.trigger !== "before-battle") {
    reasons.push("강제 파괴는 before-battle 트리거만 사용할 수 있습니다.");
  }

  if (action.kind === "designated-evolution") {
    if (!isPlainObject(action.encounter) || typeof action.encounter.cardName !== "string" || !action.encounter.cardName.trim() || !Number.isInteger(action.encounter.grade)) {
      reasons.push("고정 진화에는 만날 카드의 이름과 등급 조건이 필요합니다.");
    }
    validateEvolutionCardTemplate(action.cardTemplate, reasons);
    if (!Number.isInteger(program.targetGradeDifference)) {
      reasons.push("지정 진화에는 대상 등급차이가 필요합니다.");
    }
  }
}

export function validateAbilityProgram(
  program,
  {
    effectCoefficients = EFFECT_TYPE_COEFFICIENTS,
    resolutionLayers = ABILITY_RESOLUTION_LAYERS,
  } = {},
) {
  const reasons = [];
  if (!isPlainObject(program)) {
    return { valid: false, reasons: ["능력 실행 데이터는 객체여야 합니다."] };
  }
  if (program.schemaVersion !== ABILITY_RUNTIME_SCHEMA_VERSION) {
    reasons.push(`지원하는 능력 스키마 버전은 ${ABILITY_RUNTIME_SCHEMA_VERSION}입니다.`);
  }
  if (typeof program.id !== "string" || !program.id.trim()) {
    reasons.push("능력 실행 ID가 필요합니다.");
  }
  if (typeof program.sourceText !== "string" || !program.sourceText.trim()) {
    reasons.push("원본 능력 문장이 필요합니다.");
  }
  if (!ABILITY_RUNTIME_TRIGGERS.includes(program.trigger)) {
    reasons.push("확정되지 않은 발동 시점입니다.");
  }
  if (!Object.hasOwn(effectCoefficients, program.effectType)) {
    reasons.push("계수가 확정되지 않은 효과유형입니다.");
  }
  if (!Object.hasOwn(resolutionLayers, program.effectType)) {
    reasons.push("처리 레이어가 확정되지 않은 효과유형입니다.");
  }

  validateAction(program, reasons);
  if (program.strength !== undefined && reasons.length === 0 && !matchesTierNumbers(program)) {
    reasons.push(`능력 수치가 ${STRENGTH_LABELS[program.strength] ?? "알 수 없는"} 등급표(기준 ${getTierMagnitude(program.action)})와 다릅니다.`);
  }

  let powerScore = null;
  if (reasons.length === 0) {
    try {
      powerScore = calculatePowerScore({
        cardType: program.cardType,
        effectType: program.effectType,
        magnitude: program.magnitude,
        scope: program.scope,
        condition: program.condition,
        duration: program.duration,
        targetGradeDifference: program.targetGradeDifference,
        effectCoefficients,
        strength: program.strength,
        action: program.action,
        trigger: program.trigger,
      });
    } catch (error) {
      reasons.push(error instanceof Error ? error.message : "파워점수를 계산하지 못했습니다.");
    }
  }

  return {
    valid: reasons.length === 0,
    reasons,
    ...(reasons.length === 0
      ? { program: copyProgram(program), powerScore, resolutionLayer: resolutionLayers[program.effectType] }
      : {}),
  };
}

export function compileAbilityProgram({
  cardType,
  sourceText,
  classification,
  effectCoefficients,
  resolutionLayers,
}) {
  const candidate = {
    schemaVersion: ABILITY_RUNTIME_SCHEMA_VERSION,
    cardType,
    sourceText,
    ...classification,
    action: { ...(classification?.action ?? {}) },
  };
  const validation = validateAbilityProgram(candidate, {
    effectCoefficients,
    resolutionLayers,
  });
  return validation.valid
    ? { accepted: true, program: validation.program, powerScore: validation.powerScore }
    : {
        accepted: false,
        error: {
          code: "INVALID_ABILITY_PROGRAM",
          reasons: validation.reasons,
        },
      };
}

export function orderAbilityPrograms(
  programs,
  resolutionLayers = ABILITY_RESOLUTION_LAYERS,
) {
  for (const program of programs) {
    const validation = validateAbilityProgram(program, { resolutionLayers });
    if (!validation.valid) {
      throw new RangeError(validation.reasons.join(" "));
    }
  }
  return orderAbilityResolutions(programs, resolutionLayers);
}

export function getContinuousFieldStatBonuses(programs = []) {
  return stackFieldBonuses(programs
    .filter((program) =>
      program?.trigger === "continuous" &&
      program.action?.kind === "field-stats" &&
      validateAbilityProgram(program).valid)
    .map((program) => program.action));
}

/** 활성 효과 슬롯 전체를 한꺼번에 세어 버프 중첩 상한을 적용한다. */
export function getEffectSlotBonuses(effectSlots = [], readPrograms = (card) => card.runtimeAbilities ?? []) {
  return getContinuousFieldStatBonuses(effectSlots
    .filter((slot) => slot.card && slot.remainingFixedTurns > 0)
    .flatMap((slot) => readPrograms(slot.card)));
}

function evolveFieldCharacter(state, action, program) {
  const role = ["champion", "challenger"].find(
    (candidate) => state[candidate]?.card?.instanceId === program.runtimeSourceInstanceId,
  );
  if (!role) return { ...state, logs: [...state.logs, "진화할 능력 원천 캐릭터가 필드에 없습니다."] };
  const opposingRole = role === "champion" ? "challenger" : "champion";
  const opposingCard = state[opposingRole]?.card;
  const encounterMatches = opposingCard
    && opposingCard.name === action.encounter.cardName
    && opposingCard.grade === action.encounter.grade;
  if (!encounterMatches) return state;
  const sequence = (state.events ?? []).filter((event) => event.kind === "designated-evolution" && event.programId === program.id).length + 1;
  const card = {
    ...action.cardTemplate,
    id: action.cardTemplate.id ?? `${program.id}:evolution-template`,
    templateId: action.cardTemplate.id ?? `${program.id}:evolution-template`,
    instanceId: `${program.id}:evolved:${sequence}`,
    pool: action.cardTemplate.pool ?? "private",
    ownerId: state[role].ownerId,
    generatedByEvolution: true,
    runtimeAbilities: action.cardTemplate.runtimeAbilities?.map((ability) => copyProgram(ability, `${program.id}:evolved:${sequence}`)) ?? [],
  };
  const maxHealth = calculateEffectiveHealth(card.health) + (state.fieldBonuses?.maxHealth ?? 0);
  return {
    ...state,
    [role]: { card, ownerId: state[role].ownerId, maxHealth, currentHealth: maxHealth },
    events: [...state.events, { kind: "designated-evolution", role, createdCardInstanceId: card.instanceId, programId: program.id, cardName: card.name }],
    logs: [...state.logs, `${state[role].card.name ?? "캐릭터"}가 ${card.name}(으)로 진화했습니다.`],
  };
}

function removeExpiredHealthBonus(character, amount) {
  if (!character || amount === 0) {
    return character;
  }
  const baseMaxHealth = calculateEffectiveHealth(character.card.health);
  const maxHealth = Math.max(baseMaxHealth, character.maxHealth - amount);
  return { ...character, maxHealth, currentHealth: Math.min(character.currentHealth, maxHealth) };
}

function resolveInsertedCardOwnerId(state, target) {
  const role = target === "championOwner" ? "champion" : "challenger";
  return state[role]?.ownerId ?? null;
}

function resolveCharacterTargetRole(state, actionTarget, program) {
  if (actionTarget !== "self" && actionTarget !== "opponent") return actionTarget;
  const sourceRole = ["champion", "challenger"].find(
    (role) => state[role]?.card?.instanceId === program.runtimeSourceInstanceId,
  );
  if (!sourceRole) return null;
  if (actionTarget === "self") return sourceRole;
  return sourceRole === "champion" ? "challenger" : "champion";
}

function executeProgram(state, program, ownerId) {
  const action = program.action;
  if (action.kind === "nullify-ability") {
    return {
      ...state,
      nullifiedProgramIds: [...new Set([...(state.nullifiedProgramIds ?? []), action.targetProgramId])],
      events: [...state.events, { kind: action.kind, targetProgramId: action.targetProgramId, programId: program.id }],
      logs: [...state.logs, `능력 ${action.targetProgramId}을(를) 무효화했습니다.`],
    };
  }
  if (action.kind === "field-stats") {
    return state;
  }
  if (action.kind === "heal-life" || action.kind === "damage-life") {
    const player = state.players.find((entry) => entry.id === ownerId);
    if (!player) {
      throw new RangeError("능력 소유자를 찾을 수 없습니다.");
    }
    const direction = action.kind === "heal-life" ? 1 : -1;
    const limited = takeWithinTurnLimit(
      state.turnTotals,
      direction > 0 ? "healPerTurn" : "lifeDamagePerTurn",
      ownerId,
      direction > 0
        ? Math.min(action.amount, INITIAL_PLAYER_LIFE - player.life)
        : Math.min(action.amount, player.life),
    );
    const nextLife = Math.max(
      0,
      Math.min(INITIAL_PLAYER_LIFE, player.life + direction * limited.allowed),
    );
    const amount = Math.abs(nextLife - player.life);
    return {
      ...state,
      turnTotals: limited.turnTotals,
      players: state.players.map((entry) =>
        entry.id === ownerId
          ? { ...entry, life: nextLife, eliminated: nextLife === 0 }
          : entry,
      ),
      events: [
        ...state.events,
        {
          kind: action.kind,
          playerId: ownerId,
          amount,
          programId: program.id,
          cardName: program.runtimeCardName,
        },
      ],
      logs: [
        ...state.logs,
        `${player.name ?? "플레이어"}님의 생명력이 ${amount} ${direction > 0 ? "회복" : "감소"}했습니다.`,
      ],
    };
  }
  if (action.kind === "damage-character") {
    const targetRole = resolveCharacterTargetRole(state, action.target, program);
    const character = targetRole ? state[targetRole] : null;
    const limited = takeWithinTurnLimit(
      state.turnTotals,
      "characterDamagePerTurn",
      character?.card.instanceId ?? targetRole ?? action.target,
      character ? Math.min(character.currentHealth, action.amount) : 0,
    );
    const damage = limited.allowed;
    const destroyed = Boolean(character && character.currentHealth - damage <= 0);
    return {
      ...state,
      turnTotals: limited.turnTotals,
      ...(targetRole ? { [targetRole]: destroyed
        ? null
        : character
          ? { ...character, currentHealth: character.currentHealth - damage }
          : null } : {}),
      discardPile: destroyed
        ? [...state.discardPile, ...cardsForDiscard([character.card])]
        : state.discardPile,
      events: [
        ...state.events,
        {
          kind: action.kind,
          role: targetRole ?? action.target,
          amount: damage,
          destroyed,
          programId: program.id,
          cardName: program.runtimeCardName,
        },
      ],
      logs: [
        ...state.logs,
        damage > 0
          ? `${targetRole} 캐릭터가 피해 ${damage}를 받았습니다.`
          : character
            ? `${targetRole} 캐릭터는 한 턴 능력 피해 상한에 도달해 피해를 받지 않았습니다.`
            : `${action.target} 대상을 찾을 수 없어 피해를 적용하지 않았습니다.`,
      ],
    };
  }
  if (action.kind === "disable-attack") {
    const targetRole = resolveCharacterTargetRole(state, action.target, program);
    const character = targetRole ? state[targetRole] : null;
    return {
      ...state,
      ...(targetRole ? { [targetRole]: character
        ? { ...character, attackDisabled: true }
        : character } : {}),
      events: [...state.events, {
        kind: action.kind,
        role: targetRole ?? action.target,
        programId: program.id,
        cardName: program.runtimeCardName,
      }],
      logs: [...state.logs, character
        ? `${targetRole} 캐릭터는 이번 전투에서 공격할 수 없습니다.`
        : `${action.target} 대상을 찾을 수 없어 공격 불가를 적용하지 않았습니다.`],
    };
  }
  if (action.kind === "destroy-character") {
    const targetRole = resolveCharacterTargetRole(state, action.target, program);
    const character = targetRole ? state[targetRole] : null;
    return {
      ...state,
      ...(targetRole ? { [targetRole]: null } : {}),
      discardPile: character
        ? [...state.discardPile, ...cardsForDiscard([character.card])]
        : state.discardPile,
      events: [...state.events, {
        kind: action.kind,
        role: targetRole ?? action.target,
        destroyed: Boolean(character),
        programId: program.id,
        cardName: program.runtimeCardName,
      }],
      logs: [...state.logs, character
        ? `${targetRole} 캐릭터가 강제로 파괴되었습니다.`
        : `${action.target} 대상을 찾을 수 없어 강제 파괴를 적용하지 않았습니다.`],
    };
  }
  if (action.kind === "draw-cards") {
    const playerIndex = state.players.findIndex((entry) => entry.id === ownerId);
    if (playerIndex < 0) {
      throw new RangeError("능력 소유자를 찾을 수 없습니다.");
    }
    const player = state.players[playerIndex];
    const privateDeck = state.privateDecks[ownerId] ?? [];
    const limited = takeWithinTurnLimit(
      state.turnTotals,
      "drawPerTurn",
      ownerId,
      Math.min(action.amount, state.publicDeck.length + privateDeck.length),
    );
    const count = limited.allowed;
    if (count === 0) {
      return {
        ...state,
        logs: [...state.logs, `${player.name ?? "플레이어"}님이 뽑을 카드가 없거나 한 턴 드로우 상한에 도달했습니다.`],
      };
    }
    const drawn = drawCards({
      count,
      publicDeck: state.publicDeck,
      privateDeck,
      hand: player.hand,
      playerId: ownerId,
      playerCount: state.players.length,
      randomValues: state.abilityRandomValues.slice(state.abilityRollsUsed ?? 0),
    });
    return {
      ...state,
      turnTotals: limited.turnTotals,
      players: state.players.map((entry, index) =>
        index === playerIndex ? { ...entry, hand: drawn.hand } : entry,
      ),
      publicDeck: drawn.publicDeck,
      privateDecks: { ...state.privateDecks, [ownerId]: drawn.privateDeck },
      abilityRollsUsed: (state.abilityRollsUsed ?? 0) + drawn.rollsUsed,
      events: [...state.events, {
        kind: action.kind,
        playerId: ownerId,
        amount: drawn.drawnCards.length,
        cardInstanceIds: drawn.drawnCards.map((card) => card.instanceId),
        programId: program.id,
        cardName: program.runtimeCardName,
      }],
      logs: [...state.logs, `${player.name ?? "플레이어"}님이 능력으로 카드 ${drawn.drawnCards.length}장을 뽑았습니다.`],
    };
  }
  if (action.kind === "search-card") {
    const playerIndex = state.players.findIndex((entry) => entry.id === ownerId);
    if (playerIndex < 0) throw new RangeError("능력 소유자를 찾을 수 없습니다.");
    const hasSixStar = state.players[playerIndex].hand.some((card) => card.grade === 6);
    const candidates = [
      ...state.publicDeck.map((card) => ({ card, source: "public" })),
      ...(state.privateDecks[ownerId] ?? []).map((card) => ({ card, source: "private" })),
    ].filter(({ card }) => card.type === action.cardType && !(hasSixStar && card.grade === 6));
    if (candidates.length === 0) return { ...state, logs: [...state.logs, "서치 조건에 맞는 카드가 없습니다."] };
    const rollIndex = state.abilityRollsUsed ?? 0;
    const roll = state.abilityRandomValues[rollIndex];
    if (!Number.isFinite(roll) || roll < 0 || roll >= 1) throw new RangeError("서치 난수는 0 이상 1 미만이어야 합니다.");
    const selected = candidates[Math.floor(roll * candidates.length)];
    const owned = { ...selected.card, ownerId };
    return {
      ...state,
      players: state.players.map((entry, index) => index === playerIndex ? { ...entry, hand: [...entry.hand, owned] } : entry),
      publicDeck: selected.source === "public" ? state.publicDeck.filter((card) => card.instanceId !== selected.card.instanceId) : state.publicDeck,
      privateDecks: selected.source === "private" ? { ...state.privateDecks, [ownerId]: state.privateDecks[ownerId].filter((card) => card.instanceId !== selected.card.instanceId) } : state.privateDecks,
      abilityRollsUsed: rollIndex + 1,
      events: [...state.events, { kind: action.kind, playerId: ownerId, cardInstanceId: owned.instanceId, programId: program.id }],
      logs: [...state.logs, `${state.players[playerIndex].name ?? "플레이어"}님이 ${action.cardType} 카드 1장을 서치했습니다.`],
    };
  }
  if (action.kind === "insert-card") {
    const targetOwnerId = resolveInsertedCardOwnerId(state, action.target);
    const playerIndex = state.players.findIndex((entry) => entry.id === targetOwnerId);
    if (playerIndex < 0) {
      return {
        ...state,
        logs: [...state.logs, "강제 삽입 대상 역할이 비어 있어 카드를 생성하지 않았습니다."],
      };
    }
    const limited = takeWithinTurnLimit(state.turnTotals, "insertPerTurn", targetOwnerId, 1);
    if (limited.allowed === 0) {
      return { ...state, logs: [...state.logs, "한 턴 강제 삽입 상한에 도달해 카드를 생성하지 않았습니다."] };
    }
    const sequence = (state.insertionSequence ?? 0) + 1;
    const insertedCard = {
      ...action.cardTemplate,
      instanceId: `${program.id}:inserted:${sequence}`,
      runtimeAbilities: action.cardTemplate.runtimeAbilities?.map((ability) => copyProgram(ability, `${program.id}:inserted:${sequence}`)) ?? [],
      ownerId: targetOwnerId,
      generatedByInsertion: true,
      removeInsteadOfDiscard: true,
    };
    let nextHand = [...state.players[playerIndex].hand, insertedCard];
    let discardedCards = [];
    let normalDiscards = [];
    let rollsUsed = 0;
    if (nextHand.length > 8) {
      const limited = autoDiscardToHandLimit({
        hand: nextHand,
        discardPile: [],
        randomValues: state.abilityRandomValues.slice(state.abilityRollsUsed ?? 0),
      });
      nextHand = limited.hand;
      discardedCards = limited.discardedCards;
      normalDiscards = cardsForDiscard(discardedCards);
      rollsUsed = limited.rollsUsed;
    }
    return {
      ...state,
      players: state.players.map((entry, index) =>
        index === playerIndex ? { ...entry, hand: nextHand } : entry,
      ),
      discardPile: [...state.discardPile, ...normalDiscards],
      insertionSequence: sequence,
      turnTotals: limited.turnTotals,
      abilityRollsUsed: (state.abilityRollsUsed ?? 0) + rollsUsed,
      events: [...state.events, {
        kind: action.kind,
        playerId: targetOwnerId,
        insertedCardInstanceId: insertedCard.instanceId,
        discardedCardInstanceIds: discardedCards.map((card) => card.instanceId),
        programId: program.id,
      }],
      logs: [...state.logs, `${state.players[playerIndex].name ?? "플레이어"}님의 핸드에 ${insertedCard.name} 1장을 생성했습니다.`],
    };
  }
  if (action.kind === "reduce-fixed-turns") {
    const activeSlots = (state.effectSlots ?? [])
      .map((slot, index) => ({ slot, index }))
      .filter(({ slot }) => slot.card && slot.remainingFixedTurns > 0);
    if (activeSlots.length === 0) {
      return { ...state, logs: [...state.logs, "고정턴을 감소시킬 활성 효과가 없습니다."] };
    }
    const selected = action.slotIndex !== undefined
      ? activeSlots.find(({ index }) => index === action.slotIndex)
      : [...activeSlots].sort((left, right) =>
          right.slot.remainingFixedTurns - left.slot.remainingFixedTurns || left.index - right.index,
        )[0];
    if (!selected) {
      return { ...state, logs: [...state.logs, "선택한 효과 슬롯이 비어 있어 고정턴을 감소시키지 않았습니다."] };
    }
    const remainingFixedTurns = selected.slot.remainingFixedTurns - action.amount;
    const expired = remainingFixedTurns <= 0;
    const effectSlots = state.effectSlots.map((slot, index) =>
      index !== selected.index
        ? slot
        : expired
          ? { card: null, remainingFixedTurns: 0 }
          : { ...slot, remainingFixedTurns },
    );
    const healthBonus = getEffectSlotBonuses(state.effectSlots).maxHealth - getEffectSlotBonuses(effectSlots).maxHealth;
    return {
      ...state,
      effectSlots,
      champion: removeExpiredHealthBonus(state.champion, healthBonus),
      challenger: removeExpiredHealthBonus(state.challenger, healthBonus),
      discardPile: expired
        ? [...state.discardPile, ...cardsForDiscard([selected.slot.card])]
        : state.discardPile,
      events: [...state.events, {
        kind: action.kind,
        slotIndex: selected.index,
        amount: action.amount,
        expired,
        programId: program.id,
      }],
      logs: [...state.logs, expired
        ? `${selected.slot.card.name}의 고정턴이 0이 되어 즉시 만료했습니다.`
        : `${selected.slot.card.name}의 고정턴이 ${action.amount} 감소했습니다.`],
    };
  }
  if (action.kind === "destroy-effect") {
    const active = (state.effectSlots ?? []).map((slot, index) => ({ slot, index })).filter(({ slot }) => slot.card);
    const selected = action.slotIndex !== undefined
      ? active.find(({ index }) => index === action.slotIndex)
      : [...active].sort((a, b) => b.slot.remainingFixedTurns - a.slot.remainingFixedTurns || a.index - b.index)[0];
    if (!selected) return { ...state, logs: [...state.logs, "파괴할 효과카드가 없습니다."] };
    const effectSlots = state.effectSlots.map((slot, index) => index === selected.index ? { card: null, remainingFixedTurns: 0 } : slot);
    const healthBonus = getEffectSlotBonuses(state.effectSlots).maxHealth - getEffectSlotBonuses(effectSlots).maxHealth;
    return {
      ...state,
      effectSlots,
      champion: removeExpiredHealthBonus(state.champion, healthBonus),
      challenger: removeExpiredHealthBonus(state.challenger, healthBonus),
      discardPile: [...state.discardPile, ...cardsForDiscard([selected.slot.card])],
      events: [...state.events, { kind: action.kind, slotIndex: selected.index, programId: program.id }],
      logs: [...state.logs, `${selected.slot.card.name}을(를) 고정턴과 무관하게 파괴했습니다.`],
    };
  }
  if (action.kind === "skip-turns") {
    const targetOwnerId = resolveInsertedCardOwnerId(state, action.target);
    const skipTurns = Math.min(MAX_SKIP_TURNS, action.amount);
    return { ...state, players: state.players.map((player) => player.id === targetOwnerId ? { ...player, skipTurns: Math.max(player.skipTurns ?? 0, skipTurns) } : player), events: [...state.events, { kind: action.kind, playerId: targetOwnerId, amount: skipTurns, programId: program.id }], logs: [...state.logs, targetOwnerId ? `대상 플레이어의 남은 턴 스킵을 ${skipTurns}회로 갱신했습니다.` : "턴 스킵 대상 역할이 비어 있습니다."] };
  }
  if (action.kind === "seal-character") {
    const character = state[action.target];
    return { ...state, [action.target]: character ? { ...character, abilitySealTurns: 1 } : character, events: [...state.events, { kind: action.kind, role: action.target, programId: program.id }], logs: [...state.logs, character ? `${action.target} 캐릭터의 능력을 1턴 봉인했습니다.` : "봉인 대상 역할이 비어 있습니다."] };
  }
  if (action.kind === "force-discard") {
    const targetOwnerId = resolveInsertedCardOwnerId(state, action.target);
    const playerIndex = state.players.findIndex((player) => player.id === targetOwnerId);
    if (playerIndex < 0) return { ...state, logs: [...state.logs, "버리기 대상 역할이 비어 있습니다."] };
    const hand = state.players[playerIndex].hand;
    const limited = takeWithinTurnLimit(state.turnTotals, "discardPerTurn", targetOwnerId, Math.min(action.amount, hand.length));
    const count = limited.allowed;
    const requested = Array.isArray(action.cardInstanceIds) ? action.cardInstanceIds : [];
    let selected = requested.map((id) => hand.find((card) => card.instanceId === id)).filter(Boolean).slice(0, count);
    let rollIndex = state.abilityRollsUsed ?? 0;
    while (selected.length < count) {
      const candidates = hand.filter((card) => !selected.some((entry) => entry.instanceId === card.instanceId));
      const roll = state.abilityRandomValues[rollIndex++];
      if (!Number.isFinite(roll) || roll < 0 || roll >= 1) throw new RangeError("자동 버리기 난수는 0 이상 1 미만이어야 합니다.");
      selected.push(candidates[Math.floor(roll * candidates.length)]);
    }
    const ids = new Set(selected.map((card) => card.instanceId));
    return { ...state, turnTotals: limited.turnTotals, players: state.players.map((player, index) => index === playerIndex ? { ...player, hand: player.hand.filter((card) => !ids.has(card.instanceId)) } : player), discardPile: [...state.discardPile, ...cardsForDiscard(selected)], abilityRollsUsed: rollIndex, events: [...state.events, { kind: action.kind, playerId: targetOwnerId, cardInstanceIds: [...ids], programId: program.id }], logs: [...state.logs, `${state.players[playerIndex].name ?? "플레이어"}님이 카드 ${selected.length}장을 버렸습니다.`] };
  }
  if (action.kind === "force-replace") {
    const character = state[action.target];
    if (!character) return { ...state, logs: [...state.logs, "강제 교체 대상 역할이 비어 있습니다."] };
    const playerIndex = state.players.findIndex((player) => player.id === character.ownerId);
    const hand = state.players[playerIndex].hand;
    const choices = hand.filter((card) => card.type === "character");
    const rule = action.replacementRule ?? "lowest-grade";
    const filteredChoices = rule === "random-grade-at-most"
      ? choices.filter((card) => card.grade <= action.gradeLimit)
      : rule === "random-grade-at-least"
        ? choices.filter((card) => card.grade >= action.gradeLimit)
        : choices;
    let rollIndex = state.abilityRollsUsed ?? 0;
    let automaticReplacement;
    if (rule === "highest-grade") {
      automaticReplacement = [...filteredChoices].sort((a, b) => b.grade - a.grade || a.instanceId.localeCompare(b.instanceId))[0];
    } else if (rule === "random" || rule === "random-grade-at-most" || rule === "random-grade-at-least") {
      if (filteredChoices.length > 0) {
        const roll = state.abilityRandomValues?.[rollIndex++];
        if (!Number.isFinite(roll) || roll < 0 || roll >= 1) throw new RangeError("강제 교체 난수는 0 이상 1 미만이어야 합니다.");
        automaticReplacement = filteredChoices[Math.floor(roll * filteredChoices.length)];
      }
    } else {
      automaticReplacement = [...filteredChoices].sort((a, b) => a.grade - b.grade || a.instanceId.localeCompare(b.instanceId))[0];
    }
    const replacement = automaticReplacement;
    const returnedCard = { ...character.card, currentHealth: undefined };
    if (!replacement) return { ...state, [action.target]: null, players: state.players.map((player, index) => index === playerIndex ? { ...player, hand: [...player.hand, returnedCard] } : player) };
    const maxHealth = calculateEffectiveHealth(replacement.health) + (state.fieldBonuses?.maxHealth ?? 0);
    return { ...state, abilityRollsUsed: rollIndex, [action.target]: { card: replacement, ownerId: character.ownerId, maxHealth, currentHealth: maxHealth }, players: state.players.map((player, index) => index === playerIndex ? { ...player, hand: [...player.hand.filter((card) => card.instanceId !== replacement.instanceId), returnedCard] } : player), events: [...state.events, { kind: action.kind, role: action.target, replacementRule: rule, replacementInstanceId: replacement.instanceId, programId: program.id }], logs: [...state.logs, `${action.target} 캐릭터를 강제로 교체했습니다.`] };
  }
  if (action.kind === "designated-evolution") {
    return evolveFieldCharacter(state, action, program);
  }
  throw new RangeError(`실행할 수 없는 능력 행동입니다: ${String(action.kind)}`);
}

function isProgramSourceSealed(state, program) {
  if (!program.runtimeSourceInstanceId) return false;
  return [state.champion, state.challenger].some(
    (character) => character?.card?.instanceId === program.runtimeSourceInstanceId && (character.abilitySealTurns ?? 0) > 0,
  );
}

function doesProgramConditionMatch(state, program) {
  if (program.condition !== "specific" || program.action.kind === "designated-evolution") return true;
  const encounterName = program.action.encounter.cardName.trim();
  return [state.champion, state.challenger].some(
    (character) => character?.card?.name === encounterName,
  );
}

export function executeAbilityPrograms({
  state,
  programs,
  trigger,
  ownerId,
  resolutionLayers = ABILITY_RESOLUTION_LAYERS,
}) {
  if (!ABILITY_RUNTIME_TRIGGERS.includes(trigger)) {
    throw new RangeError("확정되지 않은 발동 시점입니다.");
  }
  const initialState = {
    ...state,
    players: [...state.players],
    publicDeck: [...state.publicDeck],
    privateDecks: Object.fromEntries(
      Object.entries(state.privateDecks).map(([playerId, cards]) => [playerId, [...cards]]),
    ),
    discardPile: [...state.discardPile],
    effectSlots: (state.effectSlots ?? []).map((slot) => ({ ...slot })),
    events: [...(state.events ?? [])],
    logs: [...(state.logs ?? [])],
    abilityRandomValues: [...(state.abilityRandomValues ?? [])],
    abilityRollsUsed: state.abilityRollsUsed ?? 0,
    insertionSequence: state.insertionSequence ?? 0,
    turnTotals: state.turnTotals ?? {},
    nullifiedProgramIds: [...(state.nullifiedProgramIds ?? [])],
  };
  return orderAbilityPrograms(
    programs.filter((program) => program.trigger === trigger),
    resolutionLayers,
  ).reduce((nextState, program) =>
    nextState.nullifiedProgramIds.includes(program.id)
      ? { ...nextState, logs: [...nextState.logs, `무효화된 능력 ${program.id}은(는) 실행하지 않았습니다.`] }
      : !doesProgramConditionMatch(nextState, program)
        ? { ...nextState, logs: [...nextState.logs, `필드에 ${program.action.encounter.cardName} 카드가 없어 능력 ${program.id}은(는) 실행하지 않았습니다.`] }
      : isProgramSourceSealed(nextState, program)
        ? { ...nextState, logs: [...nextState.logs, `봉인된 캐릭터의 능력 ${program.id}은(는) 실행하지 않았습니다.`] }
      : executeProgram(nextState, program, program.runtimeOwnerId ?? ownerId), initialState);
}
