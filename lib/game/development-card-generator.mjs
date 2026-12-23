import { assignCardNumbers, compileClassifiedCard } from "./card-batch.mjs";
import { CARD_CREATION_SLOTS } from "./card-creation.mjs";

/** 외부 호출 없이 쓰는 고정 분류. 실제 모드와 같은 등급표·예산 코드를 거친다. */
export function classifyCardForDevelopment({ type }) {
  const ability = type === "joker"
    ? { sourceText: "자신의 생명력을 회복한다.", kind: "heal-life", strength: "weak", trigger: "reaction", target: "owner" }
    : { sourceText: "카드를 뽑는다.", kind: "draw-cards", strength: "weak", trigger: "on-play", target: "owner" };
  return { statFocus: "balanced", abilities: [ability] };
}

export function generateDevelopmentCardCandidate({ type, grade, name, description, abilityDescription, requestedType, slot, draftText }) {
  const definition = slot ? CARD_CREATION_SLOTS[slot] : null;
  const resolvedType = requestedType ?? type ?? definition?.type;
  const resolvedGrade = grade ?? definition?.grade ?? null;
  if (!["character", "effect", "joker"].includes(resolvedType)) throw new Error("5·6성 슬롯의 카드 종류를 먼저 선택해야 합니다.");
  const id = `development-${resolvedType}-${resolvedGrade ?? "joker"}`;
  const card = {
    type: resolvedType,
    grade: resolvedGrade,
    name: name?.trim() || `개발용 ${resolvedGrade ? `${resolvedGrade}성 ` : ""}${{ character: "캐릭터", effect: "효과", joker: "조커" }[resolvedType]}`,
    description: description?.trim() || `[개발 모드] ${String(draftText ?? abilityDescription).trim()}`,
    abilityDescription: String(abilityDescription ?? draftText ?? ""),
  };
  const { candidate } = compileClassifiedCard(card, classifyCardForDevelopment(card), id);
  return { ...assignCardNumbers(candidate).candidate, id, ...(definition ? { pool: definition.pool } : {}) };
}
