import assert from "node:assert/strict";
import test from "node:test";

import { executeAbilityPrograms, getEffectSlotBonuses } from "../lib/game/ability-runtime.mjs";
import { BALANCE_LIMITS, limitLifeDamage, MAX_FIELD_BONUS, stackFieldBonuses } from "../lib/game/balance-limits.mjs";
import { applyBattleConsequences } from "../lib/game/engine.mjs";
import { advanceOnlineGame, createInitialOnlineGame, submitTurnEffect } from "../lib/game/session.mjs";

function program(id, kind, target, amount, extra = {}) {
  const effectType = { "draw-cards": "draw", "force-discard": "forcedDiscard", "skip-turns": "statusEffect" }[kind] ?? "directDamageOrHealing";
  return { schemaVersion: 1, id, cardType: "joker", sourceText: id, trigger: "reaction", effectType, magnitude: amount, scope: "self", condition: "always", action: { kind, target, amount }, ...extra };
}
const buff = (id, attack, maxHealth) => ({ schemaVersion: 1, id, cardType: "effect", sourceText: id, trigger: "continuous", effectType: "statChange", magnitude: attack + maxHealth, scope: "field", condition: "always", action: { kind: "field-stats", target: "field", attack, maxHealth } });
const slot = (...abilities) => ({ card: { name: "버프", runtimeAbilities: abilities }, remainingFixedTurns: 3 });
const character = (id, ownerId, hp = 21) => ({ ownerId, card: { instanceId: id, name: id, type: "character", grade: 6, attack: 13, health: 14 }, maxHealth: hp, currentHealth: hp });
function state(extra = {}) {
  return {
    players: ["p1", "p2", "p3"].map((id) => ({ id, name: id, life: 40, hand: [], eliminated: false })),
    publicDeck: Array.from({ length: 12 }, (_, index) => ({ instanceId: `d${index}`, type: "joker" })),
    privateDecks: { p1: [], p2: [], p3: [] }, discardPile: [], effectSlots: [], champion: null, challenger: null,
    abilityRandomValues: Array(80).fill(0), ...extra,
  };
}
const run = (current, programs) => executeAbilityPrograms({ state: current, programs, trigger: "reaction", ownerId: "p1" });

test("조커를 여러 장 겹쳐도 한 캐릭터의 한 턴 능력 피해는 상한에서 멈춘다", () => {
  const first = run(state({ champion: character("boss", "p2") }), [1, 2, 3].map((n) => program(`hit-${n}`, "damage-character", "champion", 5)));
  assert.equal(first.champion.currentHealth, 21 - BALANCE_LIMITS.characterDamagePerTurn);
  const sameTurn = run(first, [program("again", "damage-character", "champion", 5)]);
  assert.equal(sameTurn.champion.currentHealth, first.champion.currentHealth);
  const nextTurn = run({ ...sameTurn, turnTotals: {} }, [program("next", "damage-character", "champion", 5)]);
  assert.equal(nextTurn.champion.currentHealth, first.champion.currentHealth - 5);
});

test("한 턴 생명력 피해·회복·드로우·버리기·턴 스킵에 상한을 적용한다", () => {
  const many = (kind, target, amount) => [1, 2, 3, 4].map((n) => program(`${kind}-${n}`, kind, target, amount));
  assert.equal(run(state(), many("damage-life", "owner", 10)).players[0].life, 40 - BALANCE_LIMITS.lifeDamagePerTurn);
  const hurt = state(); hurt.players[0].life = 10;
  assert.equal(run(hurt, many("heal-life", "owner", 5)).players[0].life, 10 + BALANCE_LIMITS.healPerTurn);
  assert.equal(run(state(), many("draw-cards", "owner", 3)).players[0].hand.length, BALANCE_LIMITS.drawPerTurn);
  const full = state({ champion: character("boss", "p2") });
  full.players[1].hand = Array.from({ length: 6 }, (_, index) => ({ instanceId: `h${index}`, type: "joker" }));
  assert.equal(run(full, many("force-discard", "championOwner", 2)).players[1].hand.length, 6 - BALANCE_LIMITS.discardPerTurn);
  assert.equal(run(full, [program("skip", "skip-turns", "championOwner", 9)]).players[1].skipTurns, 2);
});

test("전투 피해는 같은 턴의 능력 피해와 합쳐 상한을 넘지 않는다", () => {
  const players = state().players;
  const battle = { outcome: "champion-wins", champion: { ownerId: "p1" }, challenger: { ownerId: "p2" }, lifeDamage: [{ playerId: "p2", amount: 17 }] };
  const result = applyBattleConsequences({ players, battle, championWinStreak: 2, turnTotals: { lifeDamagePerTurn: { p2: 5 } } });
  assert.equal(result.players[1].life, 40 - 7);
  assert.equal(result.lifeDamage[0].amount, 7);
  assert.equal(result.players[2].life, 38);
  assert.equal(limitLifeDamage([{ playerId: "p2", amount: 9 }, { playerId: "p2", amount: 9 }]).entries[1].amount, 3);
});

test("버프는 스탯별 최대 3번까지만 겹치고 합계도 상한을 넘지 않는다", () => {
  assert.deepEqual(stackFieldBonuses(Array(5).fill({ attack: 1, maxHealth: 0 })), { attack: 3, maxHealth: 0 });
  assert.deepEqual(getEffectSlotBonuses([slot(buff("a", 3, 3)), slot(buff("b", 3, 3))]), { attack: MAX_FIELD_BONUS, maxHealth: MAX_FIELD_BONUS });
});

function battleGame(extra) {
  const base = createInitialOnlineGame({
    roomPlayers: ["p1", "p2", "p3"].map((id, seat) => ({ id, name: id, seat })), startedAt: 0, random: () => 0.1,
  });
  return { ...base, turnPlayerId: "p2", phaseStartedAt: 0, phaseEndsAt: 30_000, champion: character("boss", "p1"), challenger: character("rival", "p2"), ...extra };
}

test("상한에 걸린 체력 버프는 카드가 만료될 때 실제로 더한 만큼만 빠진다", () => {
  const strong = { instanceId: "buff-2", name: "버프2", type: "effect", grade: 6, fixedTurns: 1, ownerId: "p2", pool: "private", runtimeAbilities: [buff("b", 0, 3)] };
  const boosted = character("boss", "p1"); boosted.maxHealth += 3; boosted.currentHealth += 3;
  const game = battleGame({ phase: "effect-submit", champion: boosted, effectSlots: [slot(buff("a", 0, 3)), { card: null, remainingFixedTurns: 0 }] });
  game.players = game.players.map((player) => player.id === "p2" ? { ...player, hand: [strong] } : player);
  const next = submitTurnEffect({ game, playerId: "p2", cardInstanceId: "buff-2", expectedRevision: game.revision, actedAt: 1 });
  assert.equal(next.champion.maxHealth, 21 + MAX_FIELD_BONUS);
  const destroyed = executeAbilityPrograms({
    state: { ...state(), ...next, abilityRandomValues: [] }, trigger: "reaction", ownerId: "p1",
    programs: [{ ...program("break", "destroy-effect", "effect-slot", 1), effectType: "destruction", action: { kind: "destroy-effect", target: "effect-slot", slotIndex: 1 } }],
  });
  assert.equal(destroyed.champion.maxHealth, 21 + 3);
});

test("클라이언트가 선택값에 피해량을 끼워 보내도 카드 수치를 바꿀 수 없다", () => {
  const joker = { instanceId: "joker", name: "저격", type: "joker", pool: "private", ownerId: "p3", runtimeAbilities: [program("snipe", "damage-character", "champion", 1)] };
  const tampered = { amount: 6, target: "challenger", byProgramId: { snipe: { amount: 6 } } };
  const game = battleGame({ phase: "reaction-open", phaseEndsAt: 10, reactionContext: "battle", jokerStack: [{ card: joker, ownerId: "p3", target: "champion", abilitySelection: tampered }] });
  const next = advanceOnlineGame({ game, now: 20, random: () => 0.1 });
  const events = next.lastBattle.jokerEvents.filter((event) => event.kind === "character-damage");
  assert.deepEqual(events.map(({ role, amount }) => ({ role, amount })), [{ role: "champion", amount: 1 }]);
  assert.ok(next.lastBattle.lifeDamage.every(({ amount }) => amount <= BALANCE_LIMITS.lifeDamagePerTurn));
  assert.ok(next.turnTotals.lifeDamagePerTurn);
});
