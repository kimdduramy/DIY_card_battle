import { AI_EFFECT_TYPE_OPTIONS, AI_FORCED_INSERTION_INSTRUCTION } from "./core.mjs";
import { ABILITY_RUNTIME_TRIGGERS, FORCED_REPLACEMENT_RULES } from "./ability-runtime.mjs";
import { CARD_CREATION_SLOTS } from "./card-creation.mjs";
import { recordGeminiRequest, recordGeminiResponse } from "./gemini-usage.mjs";

export const GEMINI_CARD_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_CARD_FALLBACK_MODEL = "gemini-3.1-flash-lite";

const cardTemplateSchema = {
  type: "object",
  description: "진화 또는 강제 삽입으로 생성할 고정 카드 원본. 이름·종류·등급과 종류별 수치를 포함한다.",
  additionalProperties: true,
};

const actionSchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["field-stats", "heal-life", "damage-life", "damage-character", "disable-attack", "destroy-character", "draw-cards", "insert-card", "reduce-fixed-turns", "nullify-ability", "search-card", "destroy-effect", "skip-turns", "seal-character", "force-discard", "force-replace", "designated-evolution"] },
    target: { type: "string", enum: ["field", "owner", "champion", "challenger", "championOwner", "challengerOwner", "effect-slot", "ability", "self", "opponent"] },
    amount: { type: "integer", minimum: 1 },
    attack: { type: "integer", minimum: 0 },
    maxHealth: { type: "integer", minimum: 0 },
    cardType: { type: "string", enum: ["character", "effect", "joker"] },
    slotIndex: { type: "integer", minimum: 0, maximum: 1 },
    targetProgramId: { type: "string" },
    replacementRule: { type: "string", enum: FORCED_REPLACEMENT_RULES },
    gradeLimit: { type: "integer", minimum: 3, maximum: 6 },
    cardTemplate: cardTemplateSchema,
    encounter: {
      type: "object",
      properties: {
        cardName: { type: "string" },
        grade: { type: "integer", minimum: 3, maximum: 6 },
      },
      required: ["cardName"],
      additionalProperties: false,
    },
  },
  required: ["kind", "target"],
  additionalProperties: true,
};

const abilitySchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    sourceText: { type: "string" },
    trigger: { type: "string", enum: ABILITY_RUNTIME_TRIGGERS },
    effectType: { type: "string", enum: AI_EFFECT_TYPE_OPTIONS },
    magnitude: { type: "number", minimum: 0.1 },
    scope: { type: "string", enum: ["self", "ownerDesignated", "field", "singleRole"] },
    condition: { type: "string", enum: ["always", "specific", "opponentAction"] },
    duration: {
      type: "object",
      properties: { kind: { type: "string", enum: ["once", "combat", "turns", "permanent"] }, turns: { type: "integer", minimum: 1 } },
      required: ["kind"],
      additionalProperties: false,
    },
    targetGradeDifference: { type: "integer", minimum: 0, maximum: 3 },
    action: actionSchema,
  },
  required: ["id", "sourceText", "trigger", "effectType", "magnitude", "scope", "condition", "action"],
  additionalProperties: false,
};

const candidateSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    description: { type: "string" },
    attack: { type: "integer", minimum: 1 },
    health: { type: "integer", minimum: 1 },
    fixedTurns: { type: "integer", minimum: 1 },
    runtimeAbilities: { type: "array", items: abilitySchema, maxItems: 4 },
  },
  required: ["name", "description", "runtimeAbilities"],
  additionalProperties: false,
};

function resolveCardType(slot, requestedType) {
  const definition = CARD_CREATION_SLOTS[slot];
  if (!definition) throw new Error("확정된 카드 슬롯을 선택해야 합니다.");
  if (definition.type !== "high-grade") return definition.type;
  if (!["character", "effect"].includes(requestedType)) throw new Error("5·6성 슬롯은 캐릭터 또는 효과 종류를 먼저 선택해야 합니다.");
  return requestedType;
}

function createPrompt({ slot, draftText, requestedType }) {
  const definition = CARD_CREATION_SLOTS[slot];
  const cardType = resolveCardType(slot, requestedType);
  return `너는 DIY 카드 게임의 카드 설계 분류기다. 사용자의 자유 문장을 창작 의도대로 한 장의 카드 후보로 구조화하라.

확정 슬롯: ${definition.pool} / ${cardType} / ${definition.grade ?? "등급 없음"}
사용자 설명: ${draftText}

규칙:
- 이름은 제작 의도에서 정한다.
- description은 입력의 "설명:" 항목 내용만 그대로 사용한다. "설명:"이 없거나 비어 있으면 "설명 없음"으로 출력하며, 스탯·능력·제작 지시를 description에 섞거나 새 설명을 만들지 않는다.
- 캐릭터면 attack, health를 반드시 넣고 effect면 fixedTurns를 반드시 넣는다. 해당하지 않는 수치는 넣지 않는다.
- 각 능력은 실행 가능한 action과 정확히 대응해야 한다. cardType과 schemaVersion은 서버가 덧붙인다.
- effectType과 action.kind는 반드시 다음 조합만 사용한다:
  statChange=field-stats, directDamageOrHealing=heal-life|damage-life|damage-character,
  statusEffect=disable-attack|skip-turns|seal-character, draw=draw-cards, search=search-card,
  forcedDiscard=force-discard, forcedCardInsertion=insert-card, forcedReplacement=force-replace,
  destruction=destroy-character|destroy-effect, fixedTurnReduction=reduce-fixed-turns,
  effectNullification=nullify-ability, evolution=designated-evolution.
- 카드 뽑기는 항상 effectType draw, action.kind draw-cards, action.target owner, action.amount는 뽑는 장수로 분류한다.
- 자신의 캐릭터가 피해를 받는 능력은 damage-character의 target을 self로 분류한다. self는 실행 시 그 능력을 가진 필드 캐릭터를 뜻한다.
- 상대 캐릭터를 대상으로 하는 damage-character, disable-attack, destroy-character는 target을 opponent로 분류한다. opponent는 능력 원천이 champion이면 challenger, challenger이면 champion을 뜻하며 고정 역할을 임의로 추측하지 않는다.
- designated-evolution과 insert-card에는 action.cardTemplate 객체를 반드시 넣는다. 공통 필드는 name, type, description이며 캐릭터는 grade, attack, health, 효과는 grade, fixedTurns를 함께 넣는다. 진화 결과는 character만 가능하다.
- field-stats는 필드의 공격력 또는 최대체력을 지속적으로 올리는 능력에만 사용하고 trigger는 continuous로 한다.
- 분류 예시 1: "등장할 때 카드 1장을 뽑는다" -> trigger on-play, effectType draw, magnitude 1, action { kind: draw-cards, target: owner, amount: 1 }, duration { kind: once }.
- 분류 예시 2: "필드 캐릭터의 공격력을 1 올린다" -> trigger continuous, effectType statChange, magnitude 1, action { kind: field-stats, target: field, attack: 1, maxHealth: 0 }.
- 분류 예시 3: 능력이 없다고 명시된 캐릭터 -> runtimeAbilities 빈 배열. 서버가 캐릭터 최소 능력 규칙에 따라 반려할 수 있으며 이를 다른 능력으로 꾸며내지 않는다.
- 캐릭터 능력에는 duration을 반드시 넣는다. 효과와 조커에는 duration을 넣지 않는다.
- 능력이 없다면 runtimeAbilities는 빈 배열이다.
- 숫자와 계수는 임의로 숨기지 말고 사용자의 의도를 가장 작은 양의 수치로 분류한다.
- 지원하지 않는 새로운 효과나 조건을 기존 효과로 억지 변환하지 않는다.
- "필드에 ○○ 카드가 있으면"처럼 정확한 카드 이름으로 필드 존재를 확인하는 조건은 condition specific과 action.encounter { cardName: "○○" }로 분류한다. 이름이 일치하는 챔피언 또는 도전자가 있을 때만 행동이 발동한다.
- 강제 삽입: ${AI_FORCED_INSERTION_INSTRUCTION}
- 진화와 강제 삽입에서 고정 카드 원본 전체가 필요하지만 현재 출력 스키마로 표현할 수 없다면 해당 능력을 runtimeAbilities에 넣지 말고 설명에는 원문을 유지한다.
- 출력은 제공된 JSON 스키마만 따른다.`;
}

function extractText(payload) {
  const text = payload?.candidates?.[0]?.content?.parts?.map((part) => part?.text ?? "").join("");
  if (!text) {
    const reason = payload?.promptFeedback?.blockReason;
    throw new Error(reason ? `Gemini가 요청을 차단했습니다: ${reason}` : "Gemini가 카드 후보를 반환하지 않았습니다.");
  }
  return text;
}

function readRetryAfterSeconds(response, payload) {
  const headerValue = Number(response.headers?.get?.("retry-after"));
  if (Number.isFinite(headerValue) && headerValue > 0) return Math.ceil(headerValue);
  const retryInfo = payload?.error?.details?.find((detail) => String(detail?.["@type"] ?? "").includes("RetryInfo"));
  const matched = String(retryInfo?.retryDelay ?? "").match(/([\d.]+)s/);
  return matched ? Math.max(1, Math.ceil(Number(matched[1]))) : 60;
}

export async function generateCardCandidateWithGemini({ slot, draftText, requestedType, apiKey = process.env.GEMINI_API_KEY, fetchImpl = fetch }) {
  if (!apiKey) {
    const error = new Error("GEMINI_API_KEY가 설정되지 않았습니다.");
    error.code = "GEMINI_KEY_MISSING";
    throw error;
  }
  if (typeof draftText !== "string" || !draftText.trim()) throw new Error("카드 설명을 입력해야 합니다.");
  const definition = CARD_CREATION_SLOTS[slot];
  const cardType = resolveCardType(slot, requestedType);
  const requestBody = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: createPrompt({ slot, draftText, requestedType }) }] }],
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: candidateSchema },
  });
  const requestModel = async (model) => {
    recordGeminiRequest();
    const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: requestBody,
    });
    recordGeminiResponse(response.status);
    return { response, payload: await response.json().catch(() => ({})) };
  };
  let { response, payload } = await requestModel(GEMINI_CARD_MODEL);
  const modelError = String(payload?.error?.message ?? "").toLowerCase();
  const shouldFallback = !response.ok && (
    response.status === 404 ||
    modelError.includes("not available") ||
    modelError.includes("no longer available") ||
    modelError.includes("not found")
  );
  if (shouldFallback) ({ response, payload } = await requestModel(GEMINI_CARD_FALLBACK_MODEL));
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `Gemini API 요청에 실패했습니다. (${response.status})`);
    error.status = response.status;
    if (response.status === 429) error.retryAfterSeconds = readRetryAfterSeconds(response, payload);
    throw error;
  }
  const generated = JSON.parse(extractText(payload));
  const runtimeAbilities = Array.isArray(generated.runtimeAbilities)
    ? generated.runtimeAbilities.map((ability, index) => ({ ...ability, schemaVersion: 1, cardType, id: ability.id?.trim() || `generated-${index + 1}` }))
    : [];
  return { ...generated, pool: definition.pool, type: cardType, grade: definition.grade, runtimeAbilities };
}

export async function generateDeckCandidatesWithGemini({ deckDrafts, apiKey = process.env.GEMINI_API_KEY, fetchImpl = fetch }) {
  if (!apiKey) {
    const error = new Error("GEMINI_API_KEY가 설정되지 않았습니다.");
    error.code = "GEMINI_KEY_MISSING";
    throw error;
  }
  if (!Array.isArray(deckDrafts) || deckDrafts.length !== 7) throw new Error("최종 덱 검증에는 7개 카드 설명이 필요합니다.");
  const seen = new Set();
  const normalized = deckDrafts.map((draft) => {
    if (seen.has(draft.slot)) throw new Error("최종 덱에 중복된 슬롯이 있습니다.");
    seen.add(draft.slot);
    if (typeof draft.draftText !== "string" || !draft.draftText.trim()) throw new Error("모든 카드 슬롯의 설명을 입력해야 합니다.");
    const cardType = resolveCardType(draft.slot, draft.requestedType);
    return { ...draft, cardType };
  });
  const batchItemSchema = {
    ...candidateSchema,
    properties: { slot: { type: "string", enum: Object.keys(CARD_CREATION_SLOTS) }, ...candidateSchema.properties },
    required: ["slot", ...candidateSchema.required],
  };
  const prompt = `다음 7개 카드 설명을 각각 구조화하라. 각 결과의 slot은 입력과 정확히 같아야 한다. 카드별 규칙은 아래 개별 지시를 따른다.\n\n${normalized.map((draft, index) => `=== 카드 ${index + 1} ===\nslot: ${draft.slot}\n${createPrompt({ slot: draft.slot, draftText: draft.draftText, requestedType: draft.requestedType })}`).join("\n\n")}`;
  const requestBody = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseJsonSchema: { type: "object", properties: { cards: { type: "array", items: batchItemSchema, minItems: 7, maxItems: 7 } }, required: ["cards"], additionalProperties: false },
    },
  });
  const requestModel = async (model) => {
    recordGeminiRequest();
    const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey }, body: requestBody,
    });
    recordGeminiResponse(response.status);
    return { response, payload: await response.json().catch(() => ({})) };
  };
  let { response, payload } = await requestModel(GEMINI_CARD_MODEL);
  const modelError = String(payload?.error?.message ?? "").toLowerCase();
  if (!response.ok && (response.status === 404 || modelError.includes("not available") || modelError.includes("not found"))) {
    ({ response, payload } = await requestModel(GEMINI_CARD_FALLBACK_MODEL));
  }
  if (!response.ok) {
    const error = new Error(payload?.error?.message || `Gemini API 요청에 실패했습니다. (${response.status})`);
    error.status = response.status;
    if (response.status === 429) error.retryAfterSeconds = readRetryAfterSeconds(response, payload);
    throw error;
  }
  const cards = JSON.parse(extractText(payload))?.cards;
  if (!Array.isArray(cards) || cards.length !== 7) throw new Error("Gemini가 7개 카드 후보를 모두 반환하지 않았습니다.");
  const bySlot = new Map(cards.map((card) => [card.slot, card]));
  return normalized.map((draft) => {
    const generated = bySlot.get(draft.slot);
    if (!generated) throw new Error(`${draft.slot} 카드 후보가 누락됐습니다.`);
    const definition = CARD_CREATION_SLOTS[draft.slot];
    const runtimeAbilities = Array.isArray(generated.runtimeAbilities)
      ? generated.runtimeAbilities.map((ability, index) => ({ ...ability, schemaVersion: 1, cardType: draft.cardType, id: ability.id?.trim() || `generated-${index + 1}` }))
      : [];
    return { slot: draft.slot, draftText: draft.draftText, candidate: { ...generated, pool: definition.pool, type: draft.cardType, grade: definition.grade, runtimeAbilities } };
  });
}
