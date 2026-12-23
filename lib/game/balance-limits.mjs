// 카드 조합과 무관하게 항상 지키는 상한. 밸런스 조정은 이 값만 바꾼다.
export const BALANCE_LIMITS = Object.freeze({
  lifeDamagePerTurn: 12, // 한 플레이어가 한 턴에 잃는 생명력(전투·능력·왕관의 무게 합계)
  characterDamagePerTurn: 6, // 한 캐릭터가 한 턴에 능력으로 받는 피해(일반 전투 공격 제외)
  healPerTurn: 8, // 한 플레이어가 한 턴에 능력으로 회복하는 생명력
  drawPerTurn: 3, // 한 플레이어가 한 턴에 능력으로 뽑는 카드
  discardPerTurn: 2, // 한 플레이어가 한 턴에 능력으로 버리는 카드
  insertPerTurn: 2, // 한 플레이어가 한 턴에 강제 삽입으로 받는 카드
});
export const MAX_BUFF_STACKS = 3; // 같은 스탯 버프가 겹치는 최대 횟수
export const MAX_FIELD_BONUS = 4; // 겹친 버프의 스탯별 합계
export const MAX_SKIP_TURNS = 2;
export const JOKER_POINT_LIMIT = 15;

/** 남은 한도만큼만 허용하고, 사용량을 더한 새 집계를 돌려준다. */
export function takeWithinTurnLimit(turnTotals, limitName, key, amount) {
  const limit = BALANCE_LIMITS[limitName];
  if (limit === undefined) throw new RangeError(`정의되지 않은 상한입니다: ${limitName}`);
  const used = turnTotals?.[limitName]?.[key] ?? 0;
  const allowed = Math.max(0, Math.min(amount, limit - used));
  return {
    allowed,
    turnTotals: { ...turnTotals, [limitName]: { ...turnTotals?.[limitName], [key]: used + allowed } },
  };
}

export function limitLifeDamage(entries, turnTotals = {}) {
  let totals = turnTotals;
  const limited = entries.map((entry) => {
    const taken = takeWithinTurnLimit(totals, "lifeDamagePerTurn", entry.playerId, entry.amount);
    totals = taken.turnTotals;
    return { ...entry, amount: taken.allowed };
  });
  return { entries: limited, turnTotals: totals };
}

/** 스탯별로 큰 버프부터 최대 횟수까지 더한 뒤 합계 상한을 적용한다. */
export function stackFieldBonuses(bonuses) {
  const stack = (key) => Math.min(MAX_FIELD_BONUS, bonuses
    .map((bonus) => bonus[key] ?? 0)
    .filter((value) => value > 0)
    .sort((left, right) => right - left)
    .slice(0, MAX_BUFF_STACKS)
    .reduce((total, value) => total + value, 0));
  return { attack: stack("attack"), maxHealth: stack("maxHealth") };
}
