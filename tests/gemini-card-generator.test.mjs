import assert from "node:assert/strict";
import test from "node:test";

import { generateCardCandidateWithGemini, GEMINI_CARD_FALLBACK_MODEL, GEMINI_CARD_MODEL } from "../lib/game/gemini-card-generator.mjs";
import { getGeminiUsage } from "../lib/game/gemini-usage.mjs";

const characterInput = { type: "character", grade: 3, name: "보급 병사", description: "보급을 담당한다.", abilityDescription: "등장할 때 카드 한 장을 뽑는다" };

test("Gemini 카드 생성은 키를 브라우저 입력이 아닌 서버 인자로만 사용한다", async () => {
  await assert.rejects(generateCardCandidateWithGemini({ ...characterInput, apiKey: "" }), /GEMINI_API_KEY/);
});

test("슬롯 없이 타입·등급·이름·설명·능력설명으로 카드 한 장을 구조화한다", async () => {
  const usageBefore = getGeminiUsage();
  let request;
  const candidate = await generateCardCandidateWithGemini({
    ...characterInput,
    apiKey: "secret-test-key",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({
        name: "다른 이름", description: "다른 설명", attack: 2, health: 3,
        runtimeAbilities: [{ id: "draw-one", sourceText: "등장 시 카드 1장 드로우", trigger: "on-play", effectType: "draw", magnitude: 1, scope: "self", condition: "always", duration: { kind: "once" }, action: { kind: "draw-cards", target: "owner", amount: 1 } }],
      }) }] } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  assert.match(request.url, new RegExp(`${GEMINI_CARD_MODEL}:generateContent$`));
  assert.equal(request.options.headers["x-goog-api-key"], "secret-test-key");
  assert.doesNotMatch(request.options.body, /secret-test-key|temperature|top_p|top_k|확정 슬롯/);
  assert.equal(candidate.name, characterInput.name);
  assert.equal(candidate.description, characterInput.description);
  assert.equal(candidate.type, "character");
  assert.equal(candidate.grade, 3);
  assert.equal(candidate.pool, undefined);
  assert.equal(candidate.runtimeAbilities[0].schemaVersion, 1);
  assert.equal(getGeminiUsage().total, usageBefore.total + 1);
});

test("기본 모델이 제공되지 않을 때만 3.1 Flash-Lite로 한 번 폴백한다", async () => {
  const requestedModels = [];
  const candidate = await generateCardCandidateWithGemini({
    type: "joker", grade: null, name: "빈 조커", description: "효과 없음", abilityDescription: "능력 없음", apiKey: "test",
    fetchImpl: async (url) => {
      requestedModels.push(url);
      if (url.includes(GEMINI_CARD_MODEL)) return new Response(JSON.stringify({ error: { message: "model not available" } }), { status: 404 });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ name: "빈 조커", description: "효과 없음", runtimeAbilities: [] }) }] } }] }), { status: 200 });
    },
  });
  assert.equal(requestedModels.length, 2);
  assert.match(requestedModels[1], new RegExp(`${GEMINI_CARD_FALLBACK_MODEL}:generateContent$`));
  assert.equal(candidate.type, "joker");
  assert.equal(candidate.grade, null);
});

test("429 응답은 Gemini 재시도 시간을 보존한다", async () => {
  await assert.rejects(generateCardCandidateWithGemini({
    type: "joker", grade: null, name: "조커", description: "", abilityDescription: "능력 없음", apiKey: "test",
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: "quota exceeded", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "12.4s" }] } }), { status: 429 }),
  }), (error) => error.status === 429 && error.retryAfterSeconds === 13);
});

test("5·6성 requestedType은 선택한 제작 종류로 자동 고정한다", async () => {
  const candidate = await generateCardCandidateWithGemini({
    type: "effect", grade: 5, requestedType: "effect", name: "잔향", description: "효과", abilityDescription: "한 턴 유지", apiKey: "test",
    fetchImpl: async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ name: "잔향", description: "효과", fixedTurns: 1, runtimeAbilities: [] }) }] } }] }), { status: 200 }),
  });
  assert.equal(candidate.type, "effect");
  assert.equal(candidate.grade, 5);
});

test("진화·삽입은 AI가 cardTemplate을 만들지 않고 대상 선택 단계로 넘긴다", async () => {
  const candidate = await generateCardCandidateWithGemini({
    type: "character", grade: 6, requestedType: "character", name: "진화 전사", description: "진화한다.", abilityDescription: "상대를 만나면 다른 카드로 진화", apiKey: "test",
    fetchImpl: async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({
      name: "진화 전사", description: "진화한다.", attack: 3, health: 3,
      runtimeAbilities: [{ id: "evolve", sourceText: "진화", trigger: "before-battle", effectType: "evolution", magnitude: 1, scope: "self", condition: "specific", duration: { kind: "once" }, action: { kind: "designated-evolution", target: "self", encounter: { cardName: "상대", grade: 3 } } }],
    }) }] } }] }), { status: 200 }),
  });
  assert.equal(candidate.runtimeAbilities[0].action.kind, "designated-evolution");
  assert.equal(candidate.runtimeAbilities[0].action.cardTemplate, undefined);
});
