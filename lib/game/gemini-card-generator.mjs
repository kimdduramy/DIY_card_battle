import { AI_EFFECT_TYPE_OPTIONS, AI_FORCED_INSERTION_INSTRUCTION } from "./core.mjs";
import { ABILITY_RUNTIME_TRIGGERS, FORCED_REPLACEMENT_RULES } from "./ability-runtime.mjs";
import { recordGeminiRequest, recordGeminiResponse } from "./gemini-usage.mjs";

export const GEMINI_CARD_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_CARD_FALLBACK_MODEL = "gemini-3.1-flash-lite";

function normalizeGeneratedAbilities(abilities, cardType) {
  return Array.isArray(abilities)
    ? abilities.map((ability, index) => {
        const action = { ...ability.action };
        return { ...ability, action, schemaVersion: 1, cardType, id: ability.id?.trim() || `generated-${index + 1}` };
      })
    : [];
}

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

function resolveCardDefinition({ type, grade, requestedType }) {
  const cardType = requestedType ?? type;
  if (!["character", "effect", "joker"].includes(cardType)) throw new Error("카드 종류가 올바르지 않습니다.");
  if (cardType === "joker") {
    if (grade != null) throw new Error("조커에는 등급을 지정할 수 없습니다.");
    return { type: cardType, grade: null };
  }
  if (!Number.isInteger(grade) || ![3, 4, 5, 6].includes(grade)) throw new Error("카드 등급은 3~6이어야 합니다.");
  if (cardType === "effect" && grade === 4) throw new Error("4성 효과 카드는 제작할 수 없습니다.");
  return { type: cardType, grade };
}

function createPrompt({ type, grade, name, description, abilityDescription, requestedType }) {
  const definition = resolveCardDefinition({ type, grade, requestedType });
  return `너는 DIY 카드 게임의 카드 설계 분류기다. 사용자의 자유 문장을 창작 의도대로 한 장의 카드 후보로 구조화하라.

확정 카드 종류: ${definition.type} / ${definition.grade ?? "등급 없음"}
카드 이름: ${name}
실제 카드 설명: ${description || "설명 없음"}
능력 설명: ${abilityDescription}

규칙:
- name은 입력받은 카드 이름을 그대로 사용한다.
- description은 입력받은 실제 카드 설명만 그대로 사용하며, 스탯·능력·제작 지시를 섞거나 새 설명을 만들지 않는다.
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
- designated-evolution과 insert-card는 행동 종류까지만 분류하고 action.cardTemplate은 출력하지 않는다. 실제 대상 카드는 사용자가 AI 호출 뒤 보관함에서 고르며 서버 코드가 스냅샷을 삽입한다.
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
- 진화와 강제 삽입도 반드시 runtimeAbilities에 분류하되 대상 카드 이름을 추측하거나 생성하지 않는다.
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

export async function generateCardCandidateWithGemini({ type, grade, name, description, abilityDescription, requestedType, apiKey = process.env.GEMINI_API_KEY, fetchImpl = fetch }) {
  if (!apiKey) {
    const error = new Error("GEMINI_API_KEY가 설정되지 않았습니다.");
    error.code = "GEMINI_KEY_MISSING";
    throw error;
  }
  if (typeof name !== "string" || !name.trim()) throw new Error("카드 이름을 입력해야 합니다.");
  if (typeof abilityDescription !== "string" || !abilityDescription.trim()) throw new Error("능력 설명을 입력해야 합니다.");
  const definition = resolveCardDefinition({ type, grade, requestedType });
  const requestBody = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: createPrompt({ type, grade, name: name.trim(), description: description?.trim(), abilityDescription: abilityDescription.trim(), requestedType }) }] }],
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
  const runtimeAbilities = normalizeGeneratedAbilities(generated.runtimeAbilities, definition.type);
  return { ...generated, name: name.trim(), description: description?.trim() || "설명 없음", type: definition.type, grade: definition.grade, runtimeAbilities };
}
