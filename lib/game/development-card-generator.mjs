import { CARD_CREATION_SLOTS } from "./card-creation.mjs";

function drawAbility(cardType, id) {
  return {
    schemaVersion: 1,
    id,
    cardType,
    sourceText: "카드 1장을 뽑는다.",
    trigger: cardType === "character" ? "on-play" : "continuous",
    effectType: "draw",
    magnitude: 1,
    scope: "self",
    condition: "always",
    ...(cardType === "character" ? { duration: { kind: "once" } } : {}),
    action: { kind: "draw-cards", target: "owner", amount: 1 },
  };
}

function jokerAbility(id) {
  return {
    schemaVersion: 1,
    id,
    cardType: "joker",
    sourceText: "자신의 생명력을 2 회복한다.",
    trigger: "reaction",
    effectType: "directDamageOrHealing",
    magnitude: 2,
    scope: "ownerDesignated",
    condition: "always",
    action: { kind: "heal-life", target: "owner", amount: 2 },
  };
}

export function generateDevelopmentCardCandidate({ type, grade, name, description, abilityDescription, requestedType, slot, draftText }) {
  const legacyDefinition = slot ? CARD_CREATION_SLOTS[slot] : null;
  const resolvedType = requestedType ?? type ?? (legacyDefinition?.type === "high-grade" ? requestedType : legacyDefinition?.type);
  const resolvedGrade = grade ?? legacyDefinition?.grade ?? null;
  type = resolvedType;
  if (!["character", "effect", "joker"].includes(type)) throw new Error("5·6성 슬롯의 카드 종류를 먼저 선택해야 합니다.");
  const id = `development-${type}-${resolvedGrade ?? "joker"}`;
  const base = {
    id,
    ...(legacyDefinition ? { pool: legacyDefinition.pool } : {}),
    type,
    grade: resolvedGrade,
    name: name?.trim() || `개발용 ${resolvedGrade ?? ""}${type === "character" ? "성 캐릭터" : type === "effect" ? "성 효과" : " 조커"}`.replace("성성", "성").trim(),
    description: description?.trim() || `[개발 모드] ${String(draftText ?? abilityDescription).trim()}`,
  };
  if (type === "character") {
    const stats = { 3: [2, 3], 4: [3, 4], 5: [4, 5], 6: [6, 6] }[resolvedGrade];
    return { ...base, attack: stats[0], health: stats[1], runtimeAbilities: [drawAbility(type, `${id}-draw`)] };
  }
  if (type === "effect") {
    const fixedTurns = resolvedGrade === 3 ? 3 : resolvedGrade === 5 ? 7 : resolvedGrade === 6 ? 9 : 5;
    return { ...base, fixedTurns, runtimeAbilities: [drawAbility(type, `${id}-draw`)] };
  }
  return { ...base, runtimeAbilities: [jokerAbility(`${id}-heal`)] };
}
