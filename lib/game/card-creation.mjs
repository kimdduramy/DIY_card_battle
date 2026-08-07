import {
  generateCharacterCard,
  generateEffectCard,
  generateJokerCard,
  getPowerScoreBreakdown,
} from "./core.mjs";
import { validateAbilityProgram } from "./ability-runtime.mjs";
import { validateDesignedDeck } from "./engine.mjs";
import { createAbilityReviewRegistry } from "./ability-review.mjs";

export const CARD_CREATION_SLOTS = Object.freeze({
  "public-character-3": Object.freeze({ id: "public-character-3", pool: "public", type: "character", grade: 3 }),
  "public-character-4": Object.freeze({ id: "public-character-4", pool: "public", type: "character", grade: 4 }),
  "public-effect-3": Object.freeze({ id: "public-effect-3", pool: "public", type: "effect", grade: 3 }),
  "public-joker": Object.freeze({ id: "public-joker", pool: "public", type: "joker", grade: null }),
  "private-grade-6": Object.freeze({ id: "private-grade-6", pool: "private", type: "high-grade", grade: 6 }),
  "private-grade-5": Object.freeze({ id: "private-grade-5", pool: "private", type: "high-grade", grade: 5 }),
  "private-joker": Object.freeze({ id: "private-joker", pool: "private", type: "joker", grade: null }),
});

function resolveSlot(slot) {
  const slotId = typeof slot === "string" ? slot : slot?.id;
  return CARD_CREATION_SLOTS[slotId];
}

function reject(code, reasons, reviewIds = [], diagnostics) {
  return { accepted: false, error: { code, reasons, reviewIds, ...(diagnostics ? { diagnostics } : {}) } };
}

function createDiagnostics(candidate, programs, generated) {
  const abilities = programs.map((program) => ({ programId: program.id, sourceText: program.sourceText, ...getPowerScoreBreakdown(program) }));
  const totalPowerScore = abilities.reduce((sum, ability) => sum + ability.score, 0);
  if (candidate.type === "character") {
    const base = generated.statBudget.base;
    const assigned = candidate.attack + candidate.health;
    return {
      abilities,
      summary: `${candidate.grade}성 기본 스탯 예산 ${base.min}${base.max !== base.min ? `~${base.max}` : ""}, 능력 점수 ${totalPowerScore} ÷ 2 반올림 = ${generated.statBudget.deduction} 차감, 허용 스탯 ${generated.statBudget.min}~${generated.statBudget.max}, 현재 ${assigned}, 초과 ${Math.max(0, assigned - generated.statBudget.max)}`,
      totalPowerScore,
      allowedStatMin: generated.statBudget.min,
      allowedStatMax: generated.statBudget.max,
      assignedStatTotal: assigned,
      exceededBy: Math.max(0, assigned - generated.statBudget.max),
    };
  }
  if (candidate.type === "effect") {
    return {
      abilities,
      summary: `${candidate.grade}성 예산 ${generated.budget.total}, 능력 ${totalPowerScore} + 고정턴 ${generated.fixedTurns}×2 = ${generated.budget.used}, 초과 ${Math.max(0, -generated.budget.remaining)}`,
      totalPowerScore,
      totalBudget: generated.budget.total,
      usedBudget: generated.budget.used,
      exceededBy: Math.max(0, -generated.budget.remaining),
    };
  }
  return { abilities, summary: `조커 능력 합계 ${totalPowerScore}점 / 상한 15점, 초과 ${Math.max(0, totalPowerScore - 15)}`, totalPowerScore, totalBudget: 15, exceededBy: Math.max(0, totalPowerScore - 15) };
}

function validateSlot(slot, candidate, requestedType, requestedGrade) {
  const reasons = [];
  const resolvedSlot = resolveSlot(slot);
  if (!resolvedSlot && !["character", "effect", "joker"].includes(requestedType)) reasons.push("제작할 카드 종류를 지정해야 합니다.");
  if (!candidate || typeof candidate !== "object") reasons.push("AI 카드 생성 결과가 필요합니다.");
  if (reasons.length || !resolvedSlot) {
    if (candidate && requestedType && candidate.type !== requestedType) reasons.push("생성 카드 종류가 제작 요청과 다릅니다.");
    if (candidate && requestedType === "joker" && candidate.grade != null) reasons.push("조커에는 등급을 지정할 수 없습니다.");
    if (candidate && requestedType !== "joker" && candidate.grade !== requestedGrade) reasons.push("생성 카드 등급이 제작 요청과 다릅니다.");
    return reasons;
  }
  if (candidate.pool !== resolvedSlot.pool) reasons.push("생성 카드의 공용·개인 구분이 슬롯과 다릅니다.");
  if (resolvedSlot.type === "high-grade" ? !["character", "effect"].includes(candidate.type) : candidate.type !== resolvedSlot.type) reasons.push("생성 카드 종류가 슬롯과 다릅니다.");
  if (Number.isInteger(resolvedSlot.grade) && candidate.grade !== resolvedSlot.grade) reasons.push("생성 카드 등급이 슬롯과 다릅니다.");
  if (resolvedSlot.grade === null && candidate.grade != null) reasons.push("조커 슬롯에는 등급을 지정할 수 없습니다.");
  return reasons;
}

export function validateCandidateIntent(draftText, programs) {
  const text = String(draftText ?? "").replace(/\s+/g, " ").trim();
  const reasons = [];
  if (/(능력|효과)\s*(이|가)?\s*없(다|는|음)/.test(text) && programs.length > 0) {
    reasons.push("제작자가 능력 없음으로 명시했지만 AI가 능력을 추가했습니다.");
  }
  const directDraw = /(카드\s*\d*\s*장(?:을|를)?\s*(?:뽑|드로우)|(?:뽑|드로우).{0,8}카드)/.test(text);
  const opponentDrawCondition = /(상대|적).{0,10}(뽑|드로우).{0,6}(때|면)/.test(text);
  if (directDraw && !opponentDrawCondition && programs.length > 0 && !programs.some((program) => program?.action?.kind === "draw-cards")) {
    reasons.push("카드 뽑기 의도가 있지만 AI 결과에 드로우 행동이 없습니다.");
  }
  return { valid: reasons.length === 0, reasons };
}

export function extractCardDescription(draftText) {
  const text = String(draftText ?? "").replace(/\r\n/g, "\n");
  const marker = text.match(/(?:^|\n)\s*설명\s*:\s*/);
  if (!marker || marker.index === undefined) return "설명 없음";
  const start = marker.index + marker[0].length;
  const remainder = text.slice(start);
  const nextSection = remainder.search(/\n\s*(?:이름|능력|스탯|공격력|체력|고정턴|조건)\s*:/);
  const description = (nextSection >= 0 ? remainder.slice(0, nextSection) : remainder).trim();
  return description || "설명 없음";
}

export function finalizeGeneratedCard({ slot, type, grade, draftText, candidate, reviewRegistry }) {
  const normalizedDraft = typeof draftText === "string" ? draftText.trim() : "";
  if (!normalizedDraft) return reject("CARD_DRAFT_REQUIRED", ["카드 설명을 입력해야 합니다."]);
  const slotReasons = validateSlot(slot, candidate, type, grade);
  if (slotReasons.length) return reject("CARD_SLOT_MISMATCH", slotReasons);
  const resolvedSlot = resolveSlot(slot);

  const programs = Array.isArray(candidate.runtimeAbilities) ? candidate.runtimeAbilities : [];
  const intentValidation = validateCandidateIntent(normalizedDraft, programs);
  if (!intentValidation.valid) return reject("CARD_INTENT_MISMATCH", intentValidation.reasons);
  const reviewIds = [];
  const reasons = [];
  for (const program of programs) {
    const typeReview = reviewRegistry.submit({ effectType: program?.effectType, abilityText: program?.sourceText ?? normalizedDraft });
    if (!typeReview.accepted) {
      reasons.push(typeReview.error.reason);
      if (typeReview.error.reviewId) reviewIds.push(typeReview.error.reviewId);
      continue;
    }
    const validation = validateAbilityProgram(program);
    if (!validation.valid) {
      const conditionReview = reviewRegistry.submitRejectedCondition({
        effectType: program.effectType,
        abilityText: program.sourceText ?? normalizedDraft,
        reasons: validation.reasons,
      });
      reasons.push(...validation.reasons);
      reviewIds.push(conditionReview.error.reviewId);
    }
  }
  if (reasons.length) return reject("CARD_ABILITY_REJECTED", reasons, [...new Set(reviewIds)]);

  let generated;
  try {
    if (candidate.type === "character") {
      generated = generateCharacterCard({ name: candidate.name, grade: candidate.grade, attack: candidate.attack, health: candidate.health, abilities: programs });
    } else if (candidate.type === "effect") {
      generated = generateEffectCard({ name: candidate.name, grade: candidate.grade, fixedTurns: candidate.fixedTurns, abilities: programs });
    } else if (candidate.type === "joker") {
      generated = generateJokerCard({ name: candidate.name, abilities: programs });
    } else {
      return reject("CARD_TYPE_INVALID", ["지원하지 않는 카드 종류입니다."]);
    }
  } catch (error) {
    return reject("CARD_GENERATION_INVALID", [error instanceof Error ? error.message : "카드 수치를 검증하지 못했습니다."]);
  }
  const diagnostics = createDiagnostics(candidate, programs, generated);
  if (!generated.validation.valid) return reject("CARD_BUDGET_REJECTED", [...generated.validation.reasons, ...diagnostics.abilities.map((ability) => ability.formula), diagnostics.summary], [], diagnostics);

  return {
    accepted: true,
    card: {
      ...candidate,
      id: typeof candidate.id === "string" && candidate.id.trim() ? candidate.id.trim() : `created-${resolvedSlot?.id ?? `${candidate.type}-${candidate.grade ?? "joker"}`}`,
      ...(resolvedSlot ? { slotId: resolvedSlot.id } : {}),
      name: generated.name,
      description: extractCardDescription(normalizedDraft),
      creationText: normalizedDraft,
      runtimeAbilities: programs,
      powerScore: generated.powerScore,
      ...(generated.statBudget ? { statBudget: generated.statBudget } : {}),
      ...(generated.budget ? { budget: generated.budget } : {}),
      ...(Number.isInteger(generated.effectiveMaxHealth) ? { effectiveMaxHealth: generated.effectiveMaxHealth } : {}),
      creationDiagnostics: diagnostics,
    },
    diagnostics,
  };
}

export function validatePlayableDeck(cards) {
  const deckValidation = validateDesignedDeck(cards);
  if (!deckValidation.valid) return deckValidation;
  const registry = createAbilityReviewRegistry();
  const reasons = [];
  for (const card of cards) {
    const result = finalizeGeneratedCard({
      slot: card.slotId,
      draftText: card.creationText || card.description || card.name,
      candidate: card,
      reviewRegistry: registry,
    });
    if (!result.accepted) reasons.push(`${card.name ?? card.id}: ${result.error.reasons.join(" ")}`);
  }
  return { valid: reasons.length === 0, reasons };
}
