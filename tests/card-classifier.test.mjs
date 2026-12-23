import assert from "node:assert/strict";
import test from "node:test";

import { ABILITY_TIERS } from "../lib/game/ability-tiers.mjs";
import { createAbilityReviewRegistry } from "../lib/game/ability-review.mjs";
import { validateAbilityProgram } from "../lib/game/ability-runtime.mjs";
import { assignGrades, finalizeWithNumbers, findGradeSetIssue, resolveClassifiedCard } from "../lib/game/card-batch.mjs";
import { classifyCards, MAX_CARDS_PER_REQUEST, normalizeCardInput } from "../lib/game/card-classifier.mjs";
import { finalizeGeneratedCard } from "../lib/game/card-creation.mjs";
import { bindCardReference } from "../lib/game/card-library.mjs";

const cards = [
  normalizeCardInput({ type: "character", grade: 3, name: "보급 병사", description: "보급", abilityDescription: "등장할 때 카드 한 장을 뽑는다" }),
  normalizeCardInput({ type: "joker", name: "저격", abilityDescription: "챔피언에게 강한 피해" }),
];
const draw = { sourceText: "카드 1장", kind: "draw-cards", strength: "weak", trigger: "on-play", target: "owner" };
const output = { gradeOrder: [], cards: [
  { index: 1, statFocus: "balanced", abilities: [{ sourceText: "강한 피해", kind: "damage-character", strength: "strong", trigger: "reaction", target: "champion" }] },
  { index: 0, statFocus: "balanced", abilities: [draw] },
] };
const gemini = (value) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "생각", thought: true }, { text: JSON.stringify(value) }] } }] }), { status: 200 });
const groq = (value) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }), { status: 200 });
const limited = (retryDelay, quotaId = "GenerateRequestsPerMinutePerProject") => new Response(JSON.stringify({ error: { message: "quota", details: [
  { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId }] },
  ...(retryDelay ? [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay }] : []),
] } }), { status: 429 });

function harness(responses, options = {}) {
  const calls = [];
  const waits = [];
  return { calls, waits, run: () => classifyCards(cards, {
    geminiApiKey: "gemini-secret", groqApiKey: "groq-secret",
    sleep: async (ms) => { waits.push(ms); },
    fetchImpl: async (url, request) => {
      calls.push({ url, request });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    ...options,
  }) };
}
function finalize(input) {
  return finalizeGeneratedCard({ ...input, reviewRegistry: createAbilityReviewRegistry() });
}
function resolve(card, abilities, statFocus = "balanced") {
  return resolveClassifiedCard({ card: normalizeCardInput(card), classification: { index: 0, statFocus, abilities }, idPrefix: "card", finalize });
}

test("카드 전부를 Gemini Helium 요청 한 번에 보내고 index로 결과를 맞춘다", async () => {
  const h = harness([gemini(output)]);
  const result = await h.run();
  assert.equal(h.calls.length, 1);
  assert.match(h.calls[0].url, /models\/gemini-helium:generateContent$/);
  assert.equal(h.calls[0].request.headers["x-goog-api-key"], "gemini-secret");
  assert.match(h.calls[0].request.body, /보급 병사/);
  assert.match(h.calls[0].request.body, /저격/);
  assert.doesNotMatch(h.calls[0].request.body, /gemini-secret/);
  assert.equal(result.model, "Gemini Helium");
  assert.equal(result.classifications[0].abilities[0].kind, "draw-cards");
  assert.equal(result.classifications[1].abilities[0].kind, "damage-character");
});

test("AI 출력 스키마에는 점수·스탯·피해량 같은 숫자 칸이 없다", async () => {
  const h = harness([gemini(output)]);
  await h.run();
  const schema = JSON.parse(h.calls[0].request.body).generationConfig.responseJsonSchema;
  const item = schema.properties.cards.items.properties;
  assert.deepEqual(item.abilities.items.properties.strength.enum, ["weak", "medium", "strong"]);
  for (const key of ["amount", "magnitude", "attack", "health", "maxHealth", "fixedTurns", "powerScore"]) {
    assert.equal(item[key], undefined);
    assert.equal(item.abilities.items.properties[key], undefined);
  }
});

test("분당 한도에 걸리면 안내된 시간만큼 기다렸다 같은 모델로 다시 보낸다", async () => {
  const h = harness([limited("3.2s"), gemini(output)]);
  const result = await h.run();
  assert.deepEqual(h.waits, [4000]);
  assert.match(h.calls[1].url, /gemini-helium/);
  assert.equal(result.model, "Gemini Helium");
});

test("한도가 풀리지 않으면 3.8 Flash, 그다음 Groq GPT-OSS 120B로 넘어간다", async () => {
  const h = harness([limited(), limited(), limited("2s"), limited("2s"), groq(output)]);
  const result = await h.run();
  assert.deepEqual(h.waits, [5000, 2000]);
  assert.match(h.calls[2].url, /gemini-3\.8-flash/);
  assert.equal(h.calls[4].url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(h.calls[4].request.headers.Authorization, "Bearer groq-secret");
  assert.equal(JSON.parse(h.calls[4].request.body).model, "openai/gpt-oss-120b");
  assert.equal(result.model, "GPT-OSS 120B (Groq)");
});

test("일일 한도와 긴 대기는 기다리지 않고 바로 다음 모델로 넘어간다", async () => {
  const h = harness([limited("5s", "GenerateRequestsPerDayPerProject"), limited("55s"), groq(output)]);
  assert.equal((await h.run()).model, "GPT-OSS 120B (Groq)");
  assert.deepEqual(h.waits, []);
  assert.equal(h.calls.length, 3);
});

test("모델 오류·연결 실패·깨진 결과도 다음 모델로 넘긴다", async () => {
  const h = harness([new Response("{}", { status: 404 }), new Error("timeout"), groq(output)]);
  assert.equal((await h.run()).model, "GPT-OSS 120B (Groq)");
  const broken = harness([gemini({ wrong: true }), gemini(output)]);
  assert.equal((await broken.run()).model, "Gemini 3.8 Flash");
});

test("모두 한도면 429와 재시도 시간을 알리고, 키 없는 공급자는 건너뛴다", async () => {
  const h = harness([limited("30s"), limited("40s")], { groqApiKey: "" });
  await assert.rejects(h.run(), (error) => error.status === 429 && error.retryAfterSeconds === 30);
  assert.equal(h.calls.length, 2);
  await assert.rejects(harness([], { geminiApiKey: "", groqApiKey: "" }).run(), (error) => error.code === "AI_KEY_MISSING");
  await assert.rejects(classifyCards(Array(MAX_CARDS_PER_REQUEST + 1).fill(cards[0])), RangeError);
});

test("등급표의 모든 행동·강도는 실행 검증을 통과하는 수치가 된다", () => {
  const extra = { "search-card": { searchType: "effect" }, "field-stats": { stat: "both" } };
  const targets = { "damage-character": "champion", "seal-character": "champion", "disable-attack": "champion", "destroy-character": "champion", "force-replace": "champion", "skip-turns": "championOwner", "force-discard": "championOwner" };
  for (const [kind, tiers] of Object.entries(ABILITY_TIERS)) {
    if (["designated-evolution", "insert-card"].includes(kind)) continue;
    for (const strength of Object.keys(tiers)) {
      const type = kind === "field-stats" || kind === "destroy-character" || kind === "disable-attack" ? "effect" : "joker";
      let program;
      resolveClassifiedCard({
        card: { type, grade: type === "effect" ? 6 : null, name: "검증", description: "", abilityDescription: "검증" },
        classification: { statFocus: "balanced", abilities: [{ sourceText: "검증", kind, strength, trigger: "on-play", target: targets[kind] ?? "owner", ...extra[kind] }] },
        idPrefix: "tier",
        finalize: ({ candidate }) => { [program] = candidate.runtimeAbilities; return { accepted: true }; },
      });
      const validation = validateAbilityProgram(program);
      assert.equal(validation.valid, true, `${kind}/${strength}: ${validation.reasons.join(" ")}`);
      assert.equal(validation.powerScore, tiers[strength].points);
    }
  }
});

test("코드가 능력 점수를 뺀 예산으로 스탯과 고정턴을 정한다", () => {
  const base = { name: "카드", abilityDescription: "능력" };
  const soldier = resolve({ ...base, type: "character", grade: 3 }, [draw]);
  assert.equal(soldier.accepted, true);
  assert.equal(soldier.card.attack + soldier.card.health, 5);
  const attacker = resolve({ ...base, type: "character", grade: 6 }, [draw], "attack");
  assert.ok(attacker.card.attack > attacker.card.health);
  const effect = resolve({ ...base, type: "effect", grade: 3 }, [{ sourceText: "공격력", kind: "field-stats", strength: "weak", trigger: "continuous", target: "field", stat: "attack" }]);
  assert.equal(effect.card.fixedTurns, 3);
});

test("등급표와 다른 수치로 바꾼 카드는 반려한다", () => {
  const { card } = resolve({ type: "joker", name: "저격", abilityDescription: "피해" }, [{ sourceText: "피해", kind: "damage-character", strength: "weak", trigger: "reaction", target: "champion" }]);
  const [program] = card.runtimeAbilities;
  assert.equal(validateAbilityProgram({ ...program, magnitude: 30, action: { ...program.action, amount: 30 } }).valid, false);
});

test("등급에 비해 강한 카드·발동할 수 없는 조합·미지원 효과는 카드별로 반려한다", () => {
  const destroy = { sourceText: "파괴", kind: "destroy-character", strength: "strong", trigger: "before-battle", target: "opponent" };
  assert.match(resolve({ type: "character", grade: 3, name: "파괴자", abilityDescription: "파괴" }, [destroy]).error.reasons[0], /너무 강합니다/);
  assert.match(resolve({ type: "joker", name: "파괴자", abilityDescription: "파괴" }, [destroy]).error.reasons[0], /조커/);
  assert.equal(resolve({ type: "joker", name: "역전", abilityDescription: "턴 순서 역전" }, [{ sourceText: "역전", kind: "unsupported", strength: "medium", trigger: "reaction", target: "owner" }]).error.reviewIds.length, 1);
  const strong = { sourceText: "피해", kind: "damage-character", strength: "strong", trigger: "reaction", target: "champion" };
  assert.match(resolve({ type: "joker", name: "폭격", abilityDescription: "피해" }, [strong, strong]).error.reasons.join(" "), /15점/);
  assert.equal(resolveClassifiedCard({ card: cards[0], classification: null, idPrefix: "x", finalize }).accepted, false);
});

test("진화 카드는 대상을 고른 뒤 스탯을 계산해 확정한다", () => {
  const card = { type: "character", grade: 5, name: "수습 기사", abilityDescription: "훈련병을 만나면 진화" };
  const pending = resolve(card, [{ sourceText: "진화", kind: "designated-evolution", strength: "medium", trigger: "before-battle", target: "self", encounterCardName: "훈련병", encounterGrade: 3 }]);
  assert.equal(pending.requiresReference, true);
  const target = { ...resolve({ type: "character", grade: 6, name: "기사단장", abilityDescription: "드로우" }, [draw]).card, id: "target" };
  const bound = bindCardReference({ sourceCard: { ...pending.candidate, id: "source" }, programId: pending.references[0].programId, targetCard: target, library: [target] });
  const result = finalizeWithNumbers({ candidate: bound, draftText: "진화", finalize });
  assert.equal(result.accepted, true, result.error?.reasons.join(" "));
  assert.equal(result.card.attack + result.card.health, 9);
});

const deckInput = ["character", "character", "character", "effect", "effect"].map((type, index) =>
  normalizeCardInput({ type, name: `카드${index}`, abilityDescription: "능력" }));
const plain = { statFocus: "balanced", abilities: [draw] };

test("성급 미정 카드는 AI 순서대로 덱 자리에 배정하고 5·6성은 서로 다른 종류가 된다", () => {
  const run = (gradeOrder) => assignGrades({ cards: deckInput, classifications: Array(5).fill(plain), gradeOrder }).cards.map(({ grade }) => grade);
  assert.deepEqual(run([2, 4, 0, 1, 3]), [4, 3, 6, 3, 5]);
  assert.deepEqual(run([4, 2, 0, 1, 3]), [4, 3, 5, 3, 6]);
  assert.deepEqual(run([99, 2, 2, "x"]).toSorted(), [3, 3, 4, 5, 6]);
});

test("AI 순서가 어긋나도 강한 능력은 감당할 수 있는 성급으로 옮긴다", () => {
  const destroy = { statFocus: "balanced", abilities: [{ sourceText: "파괴", kind: "destroy-character", strength: "strong", trigger: "before-battle", target: "opponent" }] };
  const { cards: graded } = assignGrades({ cards: deckInput, classifications: [plain, plain, destroy, plain, plain], gradeOrder: [0, 1, 2, 3, 4] });
  assert.ok(graded[2].grade >= 5);
});

test("같은 묶음의 카드를 만나는 진화는 정해진 성급을 조건으로 쓴다", () => {
  const evolve = { statFocus: "balanced", abilities: [{ sourceText: "진화", kind: "designated-evolution", strength: "medium", trigger: "before-battle", target: "self", encounterCardName: "카드1" }] };
  const result = assignGrades({ cards: deckInput, classifications: [evolve, plain, plain, plain, plain], gradeOrder: [0, 2, 1, 3, 4] });
  assert.equal(result.classifications[0].abilities[0].encounterGrade, result.cards[1].grade);
});

test("묶음 장수가 모자라면 필요한 장수를 알리고, 성급이 정해진 카드와 조커는 따로 만들 수 있다", () => {
  assert.equal(findGradeSetIssue(deckInput), null);
  assert.match(findGradeSetIssue(deckInput.slice(1)), /캐릭터 2장, 효과 2장/);
  assert.equal(findGradeSetIssue(cards), null);
});
