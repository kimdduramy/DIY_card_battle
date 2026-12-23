import {
  ABILITY_TIERS,
  FIELD_STATS,
  getTierMagnitude,
  getTierNumbers,
  normalizeStrength,
} from "./ability-tiers.mjs";
import {
  ABILITY_RUNTIME_SCHEMA_VERSION,
  ABILITY_RUNTIME_TRIGGERS,
  ACTION_EFFECT_TYPES,
  ACTION_TARGETS,
} from "./ability-runtime.mjs";
import { calculateCardPowerScore, calculateCharacterStatBudget, recommendEffectFixedTurns } from "./core.mjs";

export const REFERENCE_ACTIONS = Object.freeze(["designated-evolution", "insert-card"]);
const ATTACK_SHARE = Object.freeze({ attack: 0.65, balanced: 0.5, health: 0.35 });
const TOO_STRONG = "능력이 이 카드 등급에 비해 너무 강합니다. 효과를 줄이거나 더 약하게 적거나, 더 높은 등급으로 만들어주세요.";

function resolveTrigger(kind, cardType, trigger) {
  if (kind === "field-stats") return "continuous";
  if (["disable-attack", "destroy-character", "designated-evolution"].includes(kind)) return "before-battle";
  if (cardType === "joker") return "reaction";
  const usable = ABILITY_RUNTIME_TRIGGERS.includes(trigger) && !["continuous", "reaction"].includes(trigger);
  if (usable && !(cardType === "effect" && trigger === "on-destroyed")) return trigger;
  return cardType === "effect" && trigger === "continuous" ? "turn-start" : "on-play";
}

/** 실행기가 실제로 발동시킬 수 없는 조합을 미리 막아, 예산만 쓰고 아무 일도 없는 카드를 방지한다. */
function findUnusableReason(kind, cardType, target) {
  if (kind === "field-stats" && cardType !== "effect") return "필드 스탯을 올리는 능력은 효과 카드로 만들어야 합니다.";
  if (kind === "designated-evolution" && cardType !== "character") return "진화 능력은 캐릭터 카드에만 붙일 수 있습니다.";
  if (cardType === "joker" && ["disable-attack", "destroy-character"].includes(kind)) return "조커에는 공격 불가·캐릭터 파괴 능력을 붙일 수 없습니다.";
  if (cardType !== "character" && ["self", "opponent"].includes(target)) return "효과·조커 카드의 대상은 챔피언 또는 도전자로 적어야 합니다.";
  return null;
}

function compileAbility(ability, card, id) {
  const sourceText = typeof ability?.sourceText === "string" && ability.sourceText.trim() ? ability.sourceText.trim() : card.abilityDescription;
  const kind = ability?.kind;
  if (!ABILITY_TIERS[kind]) {
    // 관리자 검토 대기열로 넘어가도록 계수가 없는 유형으로 남긴다.
    return { program: { id, sourceText, effectType: "미분류", action: { kind: "unsupported" } } };
  }
  const strength = normalizeStrength(kind, ability.strength);
  if (!strength) return { issue: "AI가 능력의 약·중·강을 정하지 못했습니다. 다시 시도해주세요." };
  const target = ACTION_TARGETS[kind].length === 1 ? ACTION_TARGETS[kind][0] : ability.target;
  const issue = findUnusableReason(kind, card.type, target);
  if (issue) return { issue };

  const encounterName = typeof ability.encounterCardName === "string" ? ability.encounterCardName.trim() : "";
  const isEvolution = kind === "designated-evolution";
  const usesGradeLimit = ["random-grade-at-most", "random-grade-at-least"].includes(ability.replacementRule);
  const trigger = resolveTrigger(kind, card.type, ability.trigger);
  const action = {
    kind,
    target,
    ...getTierNumbers(kind, strength, FIELD_STATS.includes(ability.stat) ? ability.stat : "attack"),
    ...(kind === "search-card" ? { cardType: ability.searchType } : {}),
    ...(kind === "force-replace" ? {
      replacementRule: ability.replacementRule ?? "lowest-grade",
      ...(usesGradeLimit ? { gradeLimit: ability.gradeLimit } : {}),
    } : {}),
    ...(encounterName ? { encounter: { cardName: encounterName, ...(isEvolution ? { grade: ability.encounterGrade } : {}) } } : {}),
  };
  if (isEvolution && (!encounterName || !Number.isInteger(ability.encounterGrade))) {
    return { issue: "진화 능력에는 만날 카드의 정확한 이름과 등급을 적어야 합니다." };
  }
  return {
    program: {
      schemaVersion: ABILITY_RUNTIME_SCHEMA_VERSION,
      id,
      cardType: card.type,
      sourceText,
      trigger,
      effectType: ACTION_EFFECT_TYPES[kind],
      strength,
      magnitude: getTierMagnitude(action),
      scope: kind === "field-stats" ? "field" : ["owner", "self", "effect-slot"].includes(target) ? "self" : "singleRole",
      condition: encounterName ? "specific" : "always",
      ...(card.type === "character" && !isEvolution
        ? { duration: { kind: ["on-play", "on-destroyed"].includes(trigger) ? "once" : "combat" } }
        : {}),
      action,
    },
  };
}

/** AI 분류를 실행 데이터로 바꾼다. 대상 수치는 모두 등급표에서 나온다. */
export function compileClassifiedCard(card, classification, idPrefix) {
  if (!classification || !Array.isArray(classification.abilities)) {
    return { issues: ["AI가 이 카드를 분류하지 않았습니다. 다시 시도해주세요."] };
  }
  const compiled = classification.abilities.map((ability, index) => compileAbility(ability, card, `${idPrefix}:ability-${index + 1}`));
  const issues = compiled.map(({ issue }) => issue).filter(Boolean);
  return {
    issues: [...new Set(issues)],
    candidate: {
      type: card.type,
      grade: card.grade,
      name: card.name,
      description: card.description || "설명 없음",
      statFocus: Object.hasOwn(ATTACK_SHARE, classification.statFocus) ? classification.statFocus : "balanced",
      runtimeAbilities: compiled.map(({ program }) => program).filter(Boolean),
    },
  };
}

/** 능력 점수를 빼고 남은 예산으로 공격력·체력 또는 고정턴을 정한다. */
export function assignCardNumbers(candidate) {
  const programs = candidate.runtimeAbilities ?? [];
  if (candidate.type === "joker") return { candidate };
  const points = calculateCardPowerScore(candidate.type, programs);
  if (candidate.type === "effect") {
    const fixedTurns = recommendEffectFixedTurns(candidate.grade, points);
    return fixedTurns < 1 ? { issue: TOO_STRONG } : { candidate: { ...candidate, fixedTurns } };
  }
  const total = calculateCharacterStatBudget(candidate.grade, points).max;
  if (total < 2) return { issue: TOO_STRONG };
  const attack = Math.max(1, Math.min(total - 1, Math.round(total * (ATTACK_SHARE[candidate.statFocus] ?? 0.5))));
  return { candidate: { ...candidate, attack, health: total - attack } };
}

const GRADE_SET = Object.freeze({ character: 3, effect: 2 });

/** 성급 미정 카드는 덱 자리(캐릭터 3·4·5/6성, 효과 3·6/5성)에 맞는 묶음이어야 한다. */
export function findGradeSetIssue(cards) {
  const count = (type) => cards.filter((card) => card.type === type && card.grade === undefined).length;
  const characters = count("character");
  const effects = count("effect");
  if (characters + effects === 0 || (characters === GRADE_SET.character && effects === GRADE_SET.effect)) return null;
  return `성급을 나누려면 새 캐릭터 카드 ${GRADE_SET.character}장과 효과 카드 ${GRADE_SET.effect}장이 필요합니다. (현재 캐릭터 ${characters}장, 효과 ${effects}장)`;
}

function permutations(items) {
  return items.length < 2 ? [items] : items.flatMap((item, index) =>
    permutations(items.filter((_, other) => other !== index)).map((rest) => [item, ...rest]));
}

/**
 * AI가 비교한 순서를 따르되, 능력이 예산에 들어가는 카드가 가장 많아지는 배정을 고른다.
 * @param {{ cards: any[], classifications: any[], gradeOrder?: number[] }} input
 * @returns {{ cards: any[], classifications: any[] }}
 */
export function assignGrades({ cards, classifications, gradeOrder = [] }) {
  const open = cards.map((card, index) => ({ card, index })).filter(({ card }) => card.grade === undefined);
  if (open.length === 0) return { cards, classifications };
  const openIndexes = open.map(({ index }) => index);
  const order = [...new Set([...gradeOrder.filter((index) => openIndexes.includes(index)), ...openIndexes])];
  const ofType = (type) => order.filter((index) => cards[index].type === type);
  const characters = ofType("character");
  const effects = ofType("effect");
  const fits = (index, grade) => {
    const { candidate, issues } = compileClassifiedCard({ ...cards[index], grade }, classifications[index], "grade");
    return issues.length === 0 && !assignCardNumbers(candidate).issue;
  };
  const characterLeads = order.indexOf(characters[0]) < order.indexOf(effects[0]);
  let best = null;
  for (const characterGetsSix of [characterLeads, !characterLeads]) {
    const characterGrades = [characterGetsSix ? 6 : 5, 4, 3];
    const effectGrades = [characterGetsSix ? 5 : 6, 3];
    for (const characterOrder of permutations(characters)) {
      for (const effectOrder of permutations(effects)) {
        const grades = new Map([
          ...characterOrder.map((index, place) => [index, characterGrades[place]]),
          ...effectOrder.map((index, place) => [index, effectGrades[place]]),
        ]);
        const usable = [...grades].filter(([index, grade]) => fits(index, grade)).length;
        const moved = characterOrder.reduce((sum, index, place) => sum + Math.abs(place - characters.indexOf(index)), 0)
          + effectOrder.reduce((sum, index, place) => sum + Math.abs(place - effects.indexOf(index)), 0)
          + (characterGetsSix === characterLeads ? 0 : 1);
        if (!best || usable > best.usable || (usable === best.usable && moved < best.moved)) best = { grades, usable, moved };
      }
    }
  }
  const graded = cards.map((card, index) => best.grades.has(index) ? { ...card, grade: best.grades.get(index) } : card);
  // 같은 묶음의 카드를 만나 진화하는 능력은 방금 정해진 성급을 조건으로 쓴다.
  const newGrades = new Map([...best.grades].map(([index, grade]) => [cards[index].name, grade]));
  return {
    cards: graded,
    classifications: classifications.map((entry) => entry && Array.isArray(entry.abilities) ? {
      ...entry,
      abilities: entry.abilities.map((ability) => ability?.kind === "designated-evolution" && newGrades.has(ability.encounterCardName?.trim?.())
        ? { ...ability, encounterGrade: newGrades.get(ability.encounterCardName.trim()) }
        : ability),
    } : entry),
  };
}

export function composeCardDraft(card) {
  return `이름: ${card.name}\n능력: ${card.abilityDescription}\n설명: ${card.description || "설명 없음"}`;
}

/** 분류된 카드 한 장을 확정하거나, 대상 선택이 필요하거나, 반려한다. */
export function resolveClassifiedCard({ card, classification, idPrefix, finalize }) {
  const reject = (code, reasons) => ({ accepted: false, error: { code, reasons } });
  const compiled = compileClassifiedCard(card, classification, idPrefix);
  if (compiled.issues.length) return reject("CARD_ABILITY_REJECTED", compiled.issues);
  const unsupported = compiled.candidate.runtimeAbilities.filter((program) => program.action.kind === "unsupported");
  if (unsupported.length) {
    return finalize({ type: card.type, grade: card.grade, draftText: composeCardDraft(card), candidate: { ...compiled.candidate, runtimeAbilities: unsupported } });
  }
  const references = compiled.candidate.runtimeAbilities
    .filter((program) => REFERENCE_ACTIONS.includes(program.action.kind))
    .map((program) => ({ programId: program.id, kind: program.action.kind, sourceText: program.sourceText }));
  if (references.length) return { accepted: false, requiresReference: true, candidate: compiled.candidate, references };
  return finalizeWithNumbers({ candidate: compiled.candidate, draftText: composeCardDraft(card), finalize });
}

export function finalizeWithNumbers({ candidate, draftText, finalize }) {
  const numbered = assignCardNumbers(candidate);
  if (numbered.issue) return { accepted: false, error: { code: "CARD_BUDGET_REJECTED", reasons: [numbered.issue] } };
  return finalize({ type: candidate.type, grade: candidate.grade, draftText, candidate: numbered.candidate });
}
