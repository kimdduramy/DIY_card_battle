import { CARD_CREATION_SLOTS } from "./card-creation.mjs";

export const CARD_LIBRARY_KINDS = Object.freeze([
  Object.freeze({ id: "character-3", type: "character", grade: 3, label: "3성 캐릭터" }),
  Object.freeze({ id: "character-4", type: "character", grade: 4, label: "4성 캐릭터" }),
  Object.freeze({ id: "effect-3", type: "effect", grade: 3, label: "3성 효과" }),
  Object.freeze({ id: "character-5", type: "character", grade: 5, label: "5성 캐릭터" }),
  Object.freeze({ id: "effect-5", type: "effect", grade: 5, label: "5성 효과" }),
  Object.freeze({ id: "character-6", type: "character", grade: 6, label: "6성 캐릭터" }),
  Object.freeze({ id: "effect-6", type: "effect", grade: 6, label: "6성 효과" }),
  Object.freeze({ id: "joker", type: "joker", grade: null, label: "조커" }),
]);

export const MAX_CARD_REFERENCE_DEPTH = 2;

export function getLibraryKind(type, grade) {
  return CARD_LIBRARY_KINDS.find((kind) => kind.type === type && kind.grade === (grade ?? null));
}

export function isEvolutionTarget(card) {
  return card?.type === "character" && Number.isInteger(card.grade) && card.grade >= 3 && card.grade <= 6;
}

export function isInsertionTarget(card) {
  return card?.grade === 3 && ["character", "effect"].includes(card.type);
}

export function createCardTemplateSnapshot(card) {
  const snapshot = {
    name: card.name,
    type: card.type,
    grade: card.grade ?? null,
    description: card.description ?? "설명 없음",
    runtimeAbilities: (card.runtimeAbilities ?? []).map((program) => ({
      ...program,
      action: { ...program.action },
      ...(program.duration ? { duration: { ...program.duration } } : {}),
    })),
  };
  if (card.type === "character") {
    snapshot.attack = card.attack;
    snapshot.health = card.health;
  } else if (card.type === "effect") {
    snapshot.fixedTurns = card.fixedTurns;
  }
  return snapshot;
}

function referencedTemplates(card) {
  return (card?.runtimeAbilities ?? [])
    .filter((program) => ["designated-evolution", "insert-card"].includes(program?.action?.kind))
    .map((program) => program.action.cardTemplate)
    .filter(Boolean);
}

export function getCardReferenceDepth(card, seen = new Set()) {
  if (!card || typeof card !== "object") return 0;
  if (seen.has(card)) return Number.POSITIVE_INFINITY;
  const nextSeen = new Set(seen).add(card);
  const children = referencedTemplates(card);
  return children.length === 0 ? 0 : 1 + Math.max(...children.map((child) => getCardReferenceDepth(child, nextSeen)));
}

export function getLibraryReferenceIssues(library) {
  const byId = new Map(library.map((card) => [card.id, card]));
  const reasons = [];
  function visit(cardId, path = []) {
    if (path.includes(cardId)) {
      reasons.push(`카드 참조가 순환합니다: ${[...path.slice(path.indexOf(cardId)), cardId].map((id) => byId.get(id)?.name ?? id).join(" → ")}`);
      return;
    }
    if (path.length > MAX_CARD_REFERENCE_DEPTH) {
      reasons.push(`${byId.get(path[0])?.name ?? path[0]}의 카드 참조가 ${MAX_CARD_REFERENCE_DEPTH}단계를 초과합니다.`);
      return;
    }
    const card = byId.get(cardId);
    for (const program of card?.runtimeAbilities ?? []) {
      if (program.action?.referenceCardId && byId.has(program.action.referenceCardId)) visit(program.action.referenceCardId, [...path, cardId]);
    }
  }
  for (const card of library) visit(card.id);
  return [...new Set(reasons)];
}

export function bindCardReference({ sourceCard, programId, targetCard, library = [] }) {
  const program = sourceCard?.runtimeAbilities?.find((entry) => entry.id === programId);
  if (!program || !["designated-evolution", "insert-card"].includes(program.action?.kind)) {
    throw new RangeError("진화 또는 강제 삽입 능력을 찾을 수 없습니다.");
  }
  if (sourceCard.id === targetCard?.id) throw new RangeError("카드는 자기 자신을 참조할 수 없습니다.");
  if (program.action.kind === "designated-evolution" && !isEvolutionTarget(targetCard)) {
    throw new RangeError("진화 대상은 3~6성 캐릭터여야 합니다.");
  }
  if (program.action.kind === "insert-card" && !isInsertionTarget(targetCard)) {
    throw new RangeError("강제 삽입 대상은 3성 캐릭터 또는 효과 카드여야 합니다.");
  }
  const cardTemplate = createCardTemplateSnapshot(targetCard);
  const nextCard = {
    ...sourceCard,
    runtimeAbilities: sourceCard.runtimeAbilities.map((entry) => entry.id === programId
      ? { ...entry, sourceText: `${entry.sourceText ?? "카드 참조"} → 대상: ${targetCard.name}`, action: { ...entry.action, referenceCardId: targetCard.id, cardTemplate } }
      : entry),
  };
  if (program.action.kind === "designated-evolution") {
    nextCard.runtimeAbilities = nextCard.runtimeAbilities.map((entry) => entry.id === programId
      ? { ...entry, targetGradeDifference: Math.abs((sourceCard.grade ?? 0) - targetCard.grade) }
      : entry);
  }
  if (getCardReferenceDepth(nextCard) > MAX_CARD_REFERENCE_DEPTH) {
    throw new RangeError(`카드 참조는 최대 ${MAX_CARD_REFERENCE_DEPTH}단계까지만 허용됩니다.`);
  }
  const issues = getLibraryReferenceIssues([...library.filter((card) => card.id !== sourceCard.id), nextCard]);
  if (issues.length > 0) throw new RangeError(issues[0]);
  return nextCard;
}

export function findCardsReferencing(library, targetCardId) {
  return library.filter((entry) => (entry.runtimeAbilities ?? []).some((program) => program.action?.referenceCardId === targetCardId));
}

export function cardMatchesSlot(card, slotId, placements = {}) {
  const slot = CARD_CREATION_SLOTS[slotId];
  if (!slot || !card) return false;
  if (slot.type === "high-grade") {
    if (card.grade !== slot.grade || !["character", "effect"].includes(card.type)) return false;
    const oppositeSlotId = slot.grade === 6 ? "private-grade-5" : "private-grade-6";
    const opposite = placements[oppositeSlotId];
    return !opposite || opposite.type !== card.type;
  }
  return card.type === slot.type && card.grade === slot.grade;
}

export function validateLibraryDeck({ library, placements }) {
  const reasons = [];
  const cards = [];
  const used = new Set();
  const relevantIds = new Set();
  const byId = new Map(library.map((card) => [card.id, card]));
  function includeReferences(cardId) {
    if (!cardId || relevantIds.has(cardId)) return;
    relevantIds.add(cardId);
    const card = byId.get(cardId);
    for (const program of card?.runtimeAbilities ?? []) {
      includeReferences(program.action?.referenceCardId);
    }
  }
  for (const cardId of Object.values(placements ?? {})) includeReferences(cardId);
  const relevantLibrary = library.filter((card) => relevantIds.has(card.id));
  reasons.push(...getLibraryReferenceIssues(relevantLibrary));
  for (const slotId of Object.keys(CARD_CREATION_SLOTS)) {
    const cardId = placements?.[slotId];
    const card = library.find((entry) => entry.id === cardId);
    if (!card) {
      reasons.push(`${slotId} 슬롯이 비어 있습니다.`);
      continue;
    }
    if (used.has(card.id)) reasons.push(`${card.name} 카드는 두 슬롯에 중복 배치할 수 없습니다.`);
    used.add(card.id);
    if (!cardMatchesSlot(card, slotId, Object.fromEntries(Object.entries(placements).map(([id, value]) => [id, library.find((entry) => entry.id === value)])))) {
      reasons.push(`${card.name} 카드의 타입·등급이 ${slotId} 슬롯과 맞지 않습니다.`);
    }
    for (const program of card.runtimeAbilities ?? []) {
      if (["designated-evolution", "insert-card"].includes(program.action?.kind) && !program.action.cardTemplate) {
        reasons.push(`${card.name}의 ${program.sourceText ?? program.id} 능력 대상이 지정되지 않았습니다.`);
      }
      if (["designated-evolution", "insert-card"].includes(program.action?.kind) && program.action.referenceCardId && !library.some((entry) => entry.id === program.action.referenceCardId)) {
        reasons.push(`${card.name}의 참조 대상 카드가 보관함에 없습니다.`);
      }
    }
    if (getCardReferenceDepth(card) > MAX_CARD_REFERENCE_DEPTH) reasons.push(`${card.name}의 카드 참조가 ${MAX_CARD_REFERENCE_DEPTH}단계를 초과합니다.`);
    cards.push({ ...card, pool: CARD_CREATION_SLOTS[slotId].pool, slotId });
  }
  for (const card of relevantLibrary) {
    for (const program of card.runtimeAbilities ?? []) {
      if (!["designated-evolution", "insert-card"].includes(program.action?.kind)) continue;
      if (!program.action.cardTemplate) {
        reasons.push(`${card.name}의 ${program.sourceText ?? program.id} 능력 대상이 지정되지 않았습니다.`);
      }
      if (program.action.referenceCardId && !byId.has(program.action.referenceCardId)) {
        reasons.push(`${card.name}의 참조 대상 카드가 보관함에 없습니다.`);
      }
    }
  }
  return { valid: reasons.length === 0, reasons: [...new Set(reasons)], cards };
}
