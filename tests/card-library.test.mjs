import assert from "node:assert/strict";
import test from "node:test";

import { bindCardReference, cardMatchesSlot, createCardTemplateSnapshot, findCardsReferencing, getCardReferenceDepth, getLibraryReferenceIssues, isEvolutionTarget, isInsertionTarget, validateLibraryDeck } from "../lib/game/card-library.mjs";

function card(id, type, grade, abilities = []) {
  return { id, name: id, type, grade, description: `${id} 설명`, attack: type === "character" ? grade : undefined, health: type === "character" ? grade : undefined, fixedTurns: type === "effect" ? 1 : undefined, runtimeAbilities: abilities };
}

test("진화와 삽입 대상 후보 필터는 확정 규칙을 따른다", () => {
  assert.equal(isEvolutionTarget(card("c6", "character", 6)), true);
  assert.equal(isEvolutionTarget(card("e3", "effect", 3)), false);
  assert.equal(isInsertionTarget(card("c3", "character", 3)), true);
  assert.equal(isInsertionTarget(card("e3", "effect", 3)), true);
  assert.equal(isInsertionTarget(card("c4", "character", 4)), false);
  assert.equal(isInsertionTarget(card("j", "joker", null)), false);
});

test("cardTemplate 스냅샷은 실행 필드만 복사하고 관리 메타데이터를 제외한다", () => {
  const snapshot = createCardTemplateSnapshot({ ...card("target", "character", 4), instanceId: "old", ownerId: "p1", pool: "public", createdAt: 1 });
  assert.equal(snapshot.name, "target");
  assert.equal(snapshot.health, 4);
  assert.equal(snapshot.instanceId, undefined);
  assert.equal(snapshot.ownerId, undefined);
  assert.equal(snapshot.pool, undefined);
  assert.equal(snapshot.createdAt, undefined);
});

test("대상 지정은 스냅샷과 보관함 참조 ID를 저장하고 자기 참조를 막는다", () => {
  const source = card("source", "character", 5, [{ id: "evolve", sourceText: "갸루로 진화", action: { kind: "designated-evolution", target: "self" } }]);
  const target = card("gyaru", "character", 6);
  const bound = bindCardReference({ sourceCard: source, programId: "evolve", targetCard: target });
  assert.equal(bound.runtimeAbilities[0].action.referenceCardId, "gyaru");
  assert.equal(bound.runtimeAbilities[0].action.cardTemplate.name, "gyaru");
  assert.deepEqual(findCardsReferencing([bound, target], "gyaru").map((entry) => entry.id), ["source"]);
  assert.throws(() => bindCardReference({ sourceCard: source, programId: "evolve", targetCard: source }), /자기 자신/);
});

test("카드 참조 깊이는 2단계까지만 허용한다", () => {
  const leaf = card("leaf", "character", 6);
  const middle = bindCardReference({ sourceCard: card("middle", "character", 5, [{ id: "m", action: { kind: "designated-evolution", target: "self" } }]), programId: "m", targetCard: leaf });
  const root = bindCardReference({ sourceCard: card("root", "character", 4, [{ id: "r", action: { kind: "designated-evolution", target: "self" } }]), programId: "r", targetCard: middle });
  assert.equal(getCardReferenceDepth(root), 2);
  assert.throws(() => bindCardReference({ sourceCard: card("outer", "character", 3, [{ id: "o", action: { kind: "designated-evolution", target: "self" } }]), programId: "o", targetCard: root }), /최대 2단계/);
});

test("보관함 참조 ID 그래프의 순환을 별도로 반려한다", () => {
  const a = card("a", "character", 3, [{ id: "a-ref", action: { kind: "designated-evolution", target: "self", referenceCardId: "b" } }]);
  const b = card("b", "character", 4, [{ id: "b-ref", action: { kind: "designated-evolution", target: "self", referenceCardId: "a" } }]);
  assert.match(getLibraryReferenceIssues([a, b])[0], /순환/);
});

test("덱 배치는 슬롯 일치·중복·5성 6성 반대 종류를 검증한다", () => {
  const library = [card("c3", "character", 3), card("c4", "character", 4), card("e3", "effect", 3), card("pj", "joker", null), card("c6", "character", 6), card("e5", "effect", 5), card("qj", "joker", null)];
  const placements = { "public-character-3": "c3", "public-character-4": "c4", "public-effect-3": "e3", "public-joker": "pj", "private-grade-6": "c6", "private-grade-5": "e5", "private-joker": "qj" };
  assert.equal(cardMatchesSlot(library[4], "private-grade-6", { "private-grade-5": library[5] }), true);
  assert.equal(validateLibraryDeck({ library, placements }).valid, true);
  assert.equal(validateLibraryDeck({ library, placements: { ...placements, "private-joker": "pj" } }).valid, false);
});

test("덱에 쓰지 않는 보관함 카드의 미지정 참조는 덱 확정을 막지 않는다", () => {
  const unused = card("unused", "character", 3, [{ id: "pending", sourceText: "나중에 진화", action: { kind: "designated-evolution", target: "self" } }]);
  const library = [card("c3", "character", 3), card("c4", "character", 4), card("e3", "effect", 3), card("pj", "joker", null), card("c6", "character", 6), card("e5", "effect", 5), card("qj", "joker", null), unused];
  const placements = { "public-character-3": "c3", "public-character-4": "c4", "public-effect-3": "e3", "public-joker": "pj", "private-grade-6": "c6", "private-grade-5": "e5", "private-joker": "qj" };
  assert.equal(validateLibraryDeck({ library, placements }).valid, true);
});

test("배치 카드가 참조하는 중첩 카드의 미지정 대상은 덱 확정을 막는다", () => {
  const nested = card("nested", "character", 4, [{ id: "pending", sourceText: "나중에 진화", action: { kind: "designated-evolution", target: "self" } }]);
  const source = bindCardReference({ sourceCard: card("c3", "character", 3, [{ id: "evolve", action: { kind: "designated-evolution", target: "self" } }]), programId: "evolve", targetCard: nested });
  const library = [source, nested, card("c4", "character", 4), card("e3", "effect", 3), card("pj", "joker", null), card("c6", "character", 6), card("e5", "effect", 5), card("qj", "joker", null)];
  const placements = { "public-character-3": "c3", "public-character-4": "c4", "public-effect-3": "e3", "public-joker": "pj", "private-grade-6": "c6", "private-grade-5": "e5", "private-joker": "qj" };
  assert.equal(validateLibraryDeck({ library, placements }).valid, false);
  assert.match(validateLibraryDeck({ library, placements }).reasons.join("\n"), /nested.*대상이 지정되지/);
});
