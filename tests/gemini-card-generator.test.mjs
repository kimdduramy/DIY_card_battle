import assert from "node:assert/strict";
import test from "node:test";

import { generateCardCandidateWithGemini, generateDeckCandidatesWithGemini, GEMINI_CARD_FALLBACK_MODEL, GEMINI_CARD_MODEL } from "../lib/game/gemini-card-generator.mjs";
import { getGeminiUsage } from "../lib/game/gemini-usage.mjs";

test("Gemini 카드 생성은 키를 브라우저 입력이 아닌 서버 인자로만 사용한다", async () => {
  await assert.rejects(
    generateCardCandidateWithGemini({ slot: "public-character-3", draftText: "병사", apiKey: "" }),
    /GEMINI_API_KEY/,
  );
});

test("Gemini 구조화 결과에 서버 확정 슬롯과 실행 스키마 값을 보충한다", async () => {
  const usageBefore = getGeminiUsage();
  let request;
  const candidate = await generateCardCandidateWithGemini({
    slot: "public-character-3",
    draftText: "등장할 때 카드 한 장을 뽑는 병사",
    apiKey: "secret-test-key",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          name: "보급 병사",
          description: "등장 시 카드 1장을 뽑는다.",
          attack: 2,
          health: 3,
          runtimeAbilities: [{
            id: "draw-one", sourceText: "등장 시 카드 1장 드로우", trigger: "on-play",
            effectType: "draw", magnitude: 1, scope: "self", condition: "always",
            duration: { kind: "once" }, action: { kind: "draw-cards", target: "owner", amount: 1 },
          }],
        }) }] } }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });

  assert.match(request.url, new RegExp(`${GEMINI_CARD_MODEL}:generateContent$`));
  assert.equal(request.options.headers["x-goog-api-key"], "secret-test-key");
  assert.doesNotMatch(request.options.body, /secret-test-key/);
  assert.doesNotMatch(request.options.body, /temperature|top_p|top_k/);
  assert.match(request.options.body, /effectType draw/);
  assert.match(request.options.body, /field-stats/);
  assert.equal(candidate.pool, "public");
  assert.equal(candidate.type, "character");
  assert.equal(candidate.grade, 3);
  assert.equal(candidate.runtimeAbilities[0].schemaVersion, 1);
  assert.equal(candidate.runtimeAbilities[0].cardType, "character");
  const usageAfter = getGeminiUsage();
  assert.equal(usageAfter.total, usageBefore.total + 1);
  assert.equal(usageAfter.succeeded, usageBefore.succeeded + 1);
});

test("기본 모델이 제공되지 않을 때만 3.1 Flash-Lite로 한 번 폴백한다", async () => {
  const requestedModels = [];
  const candidate = await generateCardCandidateWithGemini({
    slot: "public-joker",
    draftText: "아무 효과가 없는 조커",
    apiKey: "test",
    fetchImpl: async (url) => {
      requestedModels.push(url);
      if (url.includes(GEMINI_CARD_MODEL)) {
        return new Response(JSON.stringify({ error: { message: "model not available" } }), { status: 404 });
      }
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ name: "빈 조커", description: "효과 없음", runtimeAbilities: [] }) }] } }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  assert.equal(requestedModels.length, 2);
  assert.match(requestedModels[1], new RegExp(`${GEMINI_CARD_FALLBACK_MODEL}:generateContent$`));
  assert.equal(candidate.type, "joker");
});

test("429 응답은 Gemini 재시도 시간을 보존한다", async () => {
  await assert.rejects(
    generateCardCandidateWithGemini({
      slot: "public-joker",
      draftText: "조커",
      apiKey: "test",
      fetchImpl: async () => new Response(JSON.stringify({
        error: {
          message: "quota exceeded",
          details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "12.4s" }],
        },
      }), { status: 429, headers: { "Content-Type": "application/json" } }),
    }),
    (error) => error.status === 429 && error.retryAfterSeconds === 13,
  );
});

test("최종 덱 분류는 7개 설명을 Gemini 요청 한 번에 묶는다", async () => {
  const deckDrafts = [
    { slot: "public-character-3", draftText: "3성 캐릭터" },
    { slot: "public-character-4", draftText: "4성 캐릭터" },
    { slot: "public-effect-3", draftText: "3성 효과" },
    { slot: "public-joker", draftText: "공용 조커" },
    { slot: "private-grade-6", draftText: "6성 캐릭터", requestedType: "character" },
    { slot: "private-grade-5", draftText: "5성 효과", requestedType: "effect" },
    { slot: "private-joker", draftText: "개인 조커" },
  ];
  const cards = deckDrafts.map((draft) => ({
    slot: draft.slot, name: draft.slot, description: draft.draftText, runtimeAbilities: [],
    ...(draft.slot.includes("character") || draft.requestedType === "character" ? { attack: 1, health: 1 } : {}),
    ...(draft.slot.includes("effect") || draft.requestedType === "effect" ? { fixedTurns: 1 } : {}),
  }));
  let calls = 0;
  let body;
  const generated = await generateDeckCandidatesWithGemini({
    deckDrafts,
    apiKey: "test",
    fetchImpl: async (_url, options) => {
      calls += 1;
      body = options.body;
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ cards }) }] } }] }), { status: 200 });
    },
  });
  assert.equal(calls, 1);
  assert.equal(generated.length, 7);
  assert.equal(generated[4].candidate.type, "character");
  assert.equal(generated[5].candidate.type, "effect");
  assert.doesNotMatch(body, /temperature|top_p|top_k/);
});

test("5성 슬롯은 6성과 반대인 요청 종류를 서버 후보에 고정한다", async () => {
  const candidate = await generateCardCandidateWithGemini({
    slot: "private-grade-5",
    requestedType: "effect",
    draftText: "한 턴 동안 유지되는 효과",
    apiKey: "test",
    fetchImpl: async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ name: "잔향", description: "효과", fixedTurns: 1, runtimeAbilities: [] }) }] } }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }),
  });
  assert.equal(candidate.type, "effect");
  assert.equal(candidate.grade, 5);
  assert.equal(candidate.fixedTurns, 1);
});
