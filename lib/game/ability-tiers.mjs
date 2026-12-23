// AI는 약·중·강만 고르고, 실제 수치와 예산 점수는 이 표가 정한다.
export const STRENGTHS = Object.freeze(["weak", "medium", "strong"]);
export const STRENGTH_LABELS = Object.freeze({ weak: "약", medium: "중", strong: "강" });
export const FIELD_STATS = Object.freeze(["attack", "maxHealth", "both"]);

const amounts = (weak, medium, strong) => Object.freeze({
  weak: Object.freeze({ amount: weak[0], points: weak[1] }),
  medium: Object.freeze({ amount: medium[0], points: medium[1] }),
  strong: Object.freeze({ amount: strong[0], points: strong[1] }),
});
// 수치를 바꿀 수 없는 행동은 고정 강도 하나만 가진다.
const fixed = (strength, points, amount) => Object.freeze({
  [strength]: Object.freeze({ points, ...(amount ? { amount } : {}) }),
});

export const ABILITY_TIERS = Object.freeze({
  "field-stats": amounts([1, 2], [2, 3], [3, 5]),
  "heal-life": amounts([2, 3], [3, 5], [5, 8]),
  "damage-life": amounts([2, 3], [3, 5], [5, 8]),
  "damage-character": amounts([1, 3], [2, 6], [3, 9]),
  "draw-cards": amounts([1, 2], [2, 4], [3, 6]),
  "reduce-fixed-turns": amounts([1, 3], [2, 6], [3, 9]),
  "skip-turns": Object.freeze({
    medium: Object.freeze({ amount: 1, points: 6 }),
    strong: Object.freeze({ amount: 2, points: 12 }),
  }),
  "force-discard": Object.freeze({
    medium: Object.freeze({ amount: 1, points: 8 }),
    strong: Object.freeze({ amount: 2, points: 14 }),
  }),
  "search-card": fixed("medium", 3),
  "disable-attack": fixed("medium", 6),
  "seal-character": fixed("medium", 6, 1),
  "insert-card": fixed("medium", 8),
  "force-replace": fixed("medium", 8),
  "designated-evolution": fixed("medium", 4),
  "destroy-effect": fixed("strong", 7),
  "destroy-character": fixed("strong", 14),
});

const BOTH_STATS = Object.freeze({
  weak: Object.freeze({ attack: 1, maxHealth: 1 }),
  medium: Object.freeze({ attack: 2, maxHealth: 1 }),
  strong: Object.freeze({ attack: 2, maxHealth: 2 }),
});
const RECURRING_TRIGGERS = Object.freeze(["before-battle", "after-battle", "turn-start", "turn-end"]);
export const RECURRING_SURCHARGE = 2;
export const CONDITION_DISCOUNT = 1;

/** 표에 없는 강도는 그 행동이 지원하는 가장 가까운 상위(없으면 최상위) 강도로 맞춘다. */
export function normalizeStrength(kind, strength) {
  const tiers = ABILITY_TIERS[kind];
  const requested = STRENGTHS.indexOf(strength);
  if (!tiers || requested < 0) return null;
  const available = STRENGTHS.filter((entry) => tiers[entry]);
  return available.find((entry) => STRENGTHS.indexOf(entry) >= requested) ?? available.at(-1);
}

export function getTierNumbers(kind, strength, stat = "attack") {
  const tier = ABILITY_TIERS[kind]?.[strength];
  if (!tier) throw new RangeError("약·중·강으로 분류할 수 없는 능력입니다.");
  if (kind === "field-stats") {
    if (stat === "both") return { ...BOTH_STATS[strength] };
    return stat === "maxHealth" ? { attack: 0, maxHealth: tier.amount } : { attack: tier.amount, maxHealth: 0 };
  }
  return tier.amount ? { amount: tier.amount } : {};
}

export function getTierMagnitude(action) {
  return action.kind === "field-stats" ? (action.attack ?? 0) + (action.maxHealth ?? 0) : action.amount ?? 1;
}

export function matchesTierNumbers(program) {
  const { action, strength } = program;
  if (!ABILITY_TIERS[action?.kind]?.[strength]) return false;
  const candidates = action.kind === "field-stats"
    ? FIELD_STATS.map((stat) => getTierNumbers(action.kind, strength, stat))
    : [getTierNumbers(action.kind, strength)];
  return program.magnitude === getTierMagnitude(action) && candidates.some((numbers) =>
    ["amount", "attack", "maxHealth"].every((key) => (action[key] ?? 0) === (numbers[key] ?? 0)));
}

export function calculateTierPoints({ cardType, action, strength, trigger, condition, targetGradeDifference }) {
  const tier = ABILITY_TIERS[action?.kind]?.[strength];
  if (!tier) throw new RangeError("약·중·강 강도가 올바르지 않습니다.");
  if (action.kind === "designated-evolution") return 3 + Math.max(1, targetGradeDifference ?? 1);
  const recurring = cardType === "character" && RECURRING_TRIGGERS.includes(trigger) ? RECURRING_SURCHARGE : 0;
  const discount = condition === "specific" ? CONDITION_DISCOUNT : 0;
  return Math.max(1, tier.points + recurring - discount);
}

export function abilityStrengthText(programs) {
  return (programs ?? []).map((program) => STRENGTH_LABELS[program?.strength]).filter(Boolean).join(" · ");
}
