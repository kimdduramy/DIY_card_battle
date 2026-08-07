import assert from "node:assert/strict";
import test from "node:test";

import {
  advanceOnlineGame,
  BATTLE_RESULT_DURATION_MS,
  claimReactionWindow,
  confirmJokerReveal,
  createInitialOnlineGame,
  createOnlineGameView,
  JOKER_SELECTION_DURATION_MS,
  REACTION_WINDOW_DURATION_MS,
  submitReactionJoker,
  submitChampionTurnEffect,
  submitOpeningChampion,
  submitVacantChampion,
  submitTurnCharacter,
  submitTurnEffect,
  swapChampionOnTurn,
  TURN_DURATION_MS,
  withdrawChampionAfterBattle,
} from "../lib/game/session.mjs";
import { getDefaultTestCards } from "../lib/game/default-deck.mjs";
import { calculateEffectiveHealth } from "../lib/game/core.mjs";

const players = [
  { id: "p1", name: "플레이어 1", seat: 1 },
  { id: "p2", name: "플레이어 2", seat: 2 },
  { id: "p3", name: "플레이어 3", seat: 3 },
];

test("온라인 게임 시작 시 실제 참가자와 시작 핸드 4장을 만든다", () => {
  const game = createInitialOnlineGame({
    roomPlayers: players,
    startedAt: 1234,
    random: () => 0.5,
  });

  assert.equal(game.startedAt, 1234);
  assert.equal(game.phase, "opening");
  assert.equal(game.turnPlayerId, "p1");
  assert.deepEqual(
    game.players.map((player) => player.name),
    ["플레이어 1", "플레이어 2", "플레이어 3"],
  );
  assert.ok(game.players.every((player) => player.hand.length === 4));
  assert.ok(game.players.every((player) => player.life === 40));
});

test("플레이어별 선택 덱이 기본 덱 대신 각자의 게임 카드 풀에 사용된다", () => {
  const customCards = getDefaultTestCards().map((card, index) => index === 0 ? { ...card, name: "사용자 선택 덱 전용 카드" } : card);
  const game = createInitialOnlineGame({
    roomPlayers: players,
    startedAt: 1234,
    random: () => 0.5,
    playerDecks: { p1: customCards },
  });
  const allCards = [
    ...game.publicDeck,
    ...Object.values(game.privateDecks).flat(),
    ...game.players.flatMap((player) => player.hand),
  ];
  assert.equal(allCards.filter((card) => card.name === "사용자 선택 덱 전용 카드").length, 2);
  assert.ok(allCards.filter((card) => card.name === "훈련병").every((card) => card.designedBy !== "p1"));
});

test("첫 플레이어의 시작 핸드에 캐릭터가 없으면 규칙대로 2장을 더 뽑는다", () => {
  const game = createInitialOnlineGame({
    roomPlayers: players,
    startedAt: 1234,
    random: () => 0,
  });
  const openingPlayer = game.players.find(
    (player) => player.id === game.turnPlayerId,
  );

  assert.equal(openingPlayer.hand.length, 6);
  assert.ok(openingPlayer.hand.some((card) => card.type === "character"));
  assert.ok(game.logs.some((log) => log.includes("2장을 추가로")));
});

test("각 참가자에게 자신의 핸드만 보내고 인쇄 체력은 숨긴다", () => {
  const game = createInitialOnlineGame({
    roomPlayers: players,
    startedAt: 1234,
    random: () => 0.25,
  });
  const view = createOnlineGameView(game, "p2");

  assert.equal(view.yourHand.length, 4);
  assert.ok(view.players.every((player) => player.handCount === 4));
  assert.ok(view.yourHand.every((card) => !("health" in card)));
  assert.ok(
    view.yourHand
      .filter((card) => card.type === "character")
      .every((card) => card.effectiveMaxHealth >= 1),
  );
});

test("모든 참가자 화면은 같은 시작 시각·턴·진행 단계를 공유한다", () => {
  const game = createInitialOnlineGame({
    roomPlayers: players,
    startedAt: 4321,
    random: () => 0.75,
  });
  const firstView = createOnlineGameView(game, "p1");
  const thirdView = createOnlineGameView(game, "p3");

  assert.equal(firstView.startedAt, thirdView.startedAt);
  assert.equal(firstView.turnPlayerId, thirdView.turnPlayerId);
  assert.equal(firstView.phase, thirdView.phase);
  assert.deepEqual(firstView.logs, thirdView.logs);
});

test("게임 참가 기록은 유지하면서 현재 접속 여부를 따로 표시한다", () => {
  const game = createInitialOnlineGame({
    roomPlayers: players,
    startedAt: 4321,
    random: () => 0.5,
  });
  const view = createOnlineGameView(game, "p1", ["p1"]);

  assert.deepEqual(
    view.players.map((player) => player.connected),
    [true, false, false],
  );
  assert.equal(view.players.length, 3);
});

test("연결이 끊긴 현재 플레이어는 즉시 턴 순서에서 제외한다", () => {
  const game = createGameAfterOpening();
  const disconnectedPlayerId = game.turnPlayerId;
  const nextGame = advanceOnlineGame({
    game,
    now: 200,
    eligiblePlayerIds: game.players
      .filter((player) => player.id !== disconnectedPlayerId)
      .map((player) => player.id),
    random: () => 0.5,
  });

  assert.notEqual(nextGame.turnPlayerId, disconnectedPlayerId);
  assert.equal(nextGame.turnPlayerId, "p3");
  assert.equal(nextGame.phase, "character-submit");
});

test("접속 중인 생존자가 한 명만 남으면 즉시 그 플레이어가 승리한다", () => {
  const openedGame = createGameAfterOpening();
  const game = {
    ...openedGame,
    players: openedGame.players.map((player, index) => ({
      ...player,
      life: index === 0 ? 1 : 40,
    })),
  };
  const nextGame = advanceOnlineGame({
    game,
    now: 200,
    eligiblePlayerIds: ["p1"],
  });

  assert.equal(nextGame.phase, "game-over");
  assert.equal(nextGame.winnerPlayerId, "p1");
  assert.deepEqual(nextGame.winnerPlayerIds, ["p1"]);
});

test("조커 확인 인원은 전체 인원의 절반을 반올림한다", () => {
  const fourPlayers = [
    ...players,
    { id: "p4", name: "플레이어 4", seat: 4 },
  ];
  const game = createInitialOnlineGame({
    roomPlayers: fourPlayers,
    startedAt: 4321,
    random: () => 0.5,
  });

  assert.equal(
    createOnlineGameView(game, "p1", ["p1", "p2", "p3", "p4"])
      .jokerConfirmationRequired,
    2,
  );
  assert.equal(
    createOnlineGameView(game, "p1", ["p1", "p2", "p3"])
      .jokerConfirmationRequired,
    2,
  );
});

test("첫 플레이어가 캐릭터를 제출하면 무혈 등극하고 다음 턴으로 넘어간다", () => {
  const game = createInitialOnlineGame({
    roomPlayers: players,
    startedAt: 4321,
    random: () => 0.5,
  });
  const openingPlayer = game.players.find(
    (player) => player.id === game.turnPlayerId,
  );
  const character = openingPlayer.hand.find(
    (card) => card.type === "character",
  );
  const nextGame = submitOpeningChampion({
    game,
    playerId: openingPlayer.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
  });
  const view = createOnlineGameView(nextGame, "p2");

  assert.equal(nextGame.revision, 2);
  assert.equal(nextGame.phase, "character-submit");
  assert.equal(nextGame.turnPlayerId, "p2");
  assert.equal(nextGame.champion.ownerId, openingPlayer.id);
  assert.equal(openingPlayer.hand.length - nextGame.players[0].hand.length, 1);
  assert.equal(view.champion.card.name, character.name);
  assert.equal("health" in view.champion.card, false);
});

test("현재 차례와 revision이 맞지 않으면 첫 챔피언을 제출할 수 없다", () => {
  const game = createInitialOnlineGame({
    roomPlayers: players,
    startedAt: 4321,
    random: () => 0.5,
  });
  const character = game.players[0].hand.find(
    (card) => card.type === "character",
  );

  assert.throws(() =>
    submitOpeningChampion({
      game,
      playerId: "p2",
      cardInstanceId: character.instanceId,
      expectedRevision: game.revision,
    }),
  );
  assert.throws(() =>
    submitOpeningChampion({
      game,
      playerId: "p1",
      cardInstanceId: character.instanceId,
      expectedRevision: game.revision - 1,
    }),
  );
});

test("턴과 리액션 윈도우 시간은 확정값을 사용한다", () => {
  assert.equal(TURN_DURATION_MS, 30_000);
  assert.equal(REACTION_WINDOW_DURATION_MS, 4_000);
  assert.equal(JOKER_SELECTION_DURATION_MS, 20_000);
});

function createGameAfterOpening() {
  const game = createInitialOnlineGame({
    roomPlayers: players,
    startedAt: 0,
    random: () => 0.5,
  });
  const openingPlayer = game.players[0];
  const character = openingPlayer.hand.find((card) => card.type === "character");
  return submitOpeningChampion({
    game,
    playerId: openingPlayer.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 100,
    random: () => 0.5,
  });
}

function withOnPlayLifeAbility(card, { id, kind, amount }) {
  return {
    ...card,
    runtimeAbilities: [{
      schemaVersion: 1,
      id,
      cardType: "character",
      sourceText: `등장 시 자신의 생명력을 ${amount} ${kind === "heal-life" ? "회복" : "감소"}한다.`,
      trigger: "on-play",
      effectType: "directDamageOrHealing",
      magnitude: amount,
      scope: "self",
      condition: "always",
      duration: { kind: "once" },
      action: { kind, target: "owner", amount },
    }],
  };
}

test("첫 챔피언 등극 시 캐릭터 on-play 능력을 발동한다", () => {
  let game = createInitialOnlineGame({
    roomPlayers: players,
    startedAt: 0,
    random: () => 0.5,
  });
  const player = game.players[0];
  const character = player.hand.find((card) => card.type === "character");
  const abilityCharacter = withOnPlayLifeAbility(character, {
    id: "opening-character:damage-life",
    kind: "damage-life",
    amount: 4,
  });
  game = {
    ...game,
    players: game.players.map((entry) => entry.id === player.id
      ? { ...entry, hand: entry.hand.map((card) => card.instanceId === character.instanceId ? abilityCharacter : card) }
      : entry),
  };

  game = submitOpeningChampion({
    game,
    playerId: player.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 100,
    random: () => 0.5,
  });

  assert.equal(game.players[0].life, 36);
  assert.equal(game.champion.card.instanceId, character.instanceId);
});

test("공석 등극과 챔피언 교체 시에도 캐릭터 on-play 능력을 발동한다", () => {
  let game = createGameAfterOpening();
  const vacantPlayer = game.players.find((entry) => entry.id === game.turnPlayerId);
  const vacantCard = vacantPlayer.hand.find((card) => card.type === "character");
  const vacantAbilityCard = withOnPlayLifeAbility(vacantCard, {
    id: "vacant-character:damage-life",
    kind: "damage-life",
    amount: 3,
  });
  game = {
    ...game,
    phase: "vacant-submit",
    champion: null,
    players: game.players.map((entry) => entry.id === vacantPlayer.id
      ? { ...entry, hand: entry.hand.map((card) => card.instanceId === vacantCard.instanceId ? vacantAbilityCard : card) }
      : entry),
  };
  game = submitVacantChampion({
    game,
    playerId: vacantPlayer.id,
    cardInstanceId: vacantCard.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  assert.equal(game.players.find((entry) => entry.id === vacantPlayer.id).life, 37);

  const ownerId = game.champion.ownerId;
  const owner = game.players.find((entry) => entry.id === ownerId);
  const replacement = owner.hand.find((card) => card.type === "character");
  const replacementAbilityCard = withOnPlayLifeAbility(replacement, {
    id: "swap-character:damage-life",
    kind: "damage-life",
    amount: 2,
  });
  game = {
    ...game,
    phase: "champion-main",
    turnPlayerId: ownerId,
    championSwapUsed: false,
    players: game.players.map((entry) => entry.id === ownerId
      ? { ...entry, hand: entry.hand.map((card) => card.instanceId === replacement.instanceId ? replacementAbilityCard : card) }
      : entry),
  };
  game = swapChampionOnTurn({
    game,
    playerId: ownerId,
    cardInstanceId: replacement.instanceId,
    expectedRevision: game.revision,
    actedAt: 300,
  });

  assert.equal(game.players.find((entry) => entry.id === ownerId).life, 35);
  assert.equal(game.champion.card.instanceId, replacement.instanceId);
});

test("30초가 끝나면 캐릭터를 자동 제출하고 효과 단계를 자동으로 건너뛴다", () => {
  let game = createGameAfterOpening();
  const turnPlayerId = game.turnPlayerId;
  const deadline = game.phaseEndsAt;
  const eligiblePlayerIds = game.players.map((player) => player.id);

  game = advanceOnlineGame({
    game,
    now: deadline,
    eligiblePlayerIds,
    random: () => 0.5,
  });
  assert.equal(game.phase, "effect-submit");
  assert.equal(game.challenger.ownerId, turnPlayerId);

  game = advanceOnlineGame({
    game,
    now: deadline,
    eligiblePlayerIds,
    random: () => 0.5,
  });
  assert.equal(game.phase, "reaction-open");
  assert.equal(game.phaseEndsAt, deadline + REACTION_WINDOW_DURATION_MS);
});

test("챔피언의 30초가 끝나면 조커 응답 뒤 다음 플레이어로 넘긴다", () => {
  let game = {
    ...createGameAfterOpening(),
    phase: "battle-result",
    phaseEndsAt: 500,
    turnPlayerId: "p3",
  };
  const eligiblePlayerIds = game.players.map((player) => player.id);

  game = advanceOnlineGame({
    game,
    now: 500,
    eligiblePlayerIds,
    random: () => 0.5,
  });
  assert.equal(game.phase, "champion-main");
  assert.equal(game.turnPlayerId, "p1");

  game = advanceOnlineGame({
    game,
    now: game.phaseEndsAt,
    eligiblePlayerIds,
    random: () => 0.5,
  });
  assert.equal(game.phase, "reaction-open");

  game = advanceOnlineGame({
    game,
    now: game.phaseEndsAt,
    eligiblePlayerIds,
    random: () => 0.5,
  });
  assert.equal(game.phase, "character-submit");
  assert.equal(game.turnPlayerId, "p2");
});

test("캐릭터 없는 도전자들을 건너뛰어 챔피언에게 돌아오면 챔피언 턴으로 전환한다", () => {
  const base = createGameAfterOpening();
  const filler = getDefaultTestCards().find((card) => card.type === "effect");
  let game = {
    ...base,
    phase: "battle-result",
    phaseEndsAt: 500,
    turnPlayerId: base.champion.ownerId,
    publicDeck: Array.from({ length: 8 }, (_, index) => ({
      ...filler,
      instanceId: `skip-to-champion:effect:${index + 1}`,
      ownerId: null,
    })),
    privateDecks: Object.fromEntries(base.players.map((player) => [player.id, []])),
    players: base.players.map((player) =>
      player.id === base.champion.ownerId
        ? player
        : { ...player, hand: player.hand.filter((card) => card.type !== "character") },
    ),
  };

  game = advanceOnlineGame({
    game,
    now: 500,
    eligiblePlayerIds: game.players.map((player) => player.id),
    random: () => 0.5,
  });

  assert.equal(game.phase, "champion-main");
  assert.equal(game.turnPlayerId, base.champion.ownerId);
  assert.equal(game.champion.ownerId, base.champion.ownerId);
});

test("챔피언은 자기 턴에 효과 카드를 내고 조커 응답 뒤 전투 없이 턴을 마친다", () => {
  const base = createGameAfterOpening();
  const ownerId = base.champion.ownerId;
  const effect = {
    ...getDefaultTestCards().find((card) => card.type === "effect"),
    instanceId: "champion-turn:effect:1",
    ownerId,
  };
  let game = {
    ...base,
    phase: "champion-main",
    turnPlayerId: ownerId,
    phaseEndsAt: 30_000,
    players: base.players.map((player) =>
      player.id === ownerId
        ? { ...player, hand: [...player.hand, effect] }
        : player,
    ),
  };
  const eligiblePlayerIds = game.players.map((player) => player.id);

  game = submitChampionTurnEffect({
    game,
    playerId: ownerId,
    cardInstanceId: effect.instanceId,
    expectedRevision: game.revision,
    actedAt: 100,
  });

  assert.equal(game.phase, "reaction-open");
  assert.equal(game.reactionContext, "champion-turn");
  assert.equal(game.effectSlots[0].card.instanceId, effect.instanceId);
  assert.equal(game.challenger, null);

  game = advanceOnlineGame({
    game,
    now: game.phaseEndsAt,
    eligiblePlayerIds,
    random: () => 0.5,
  });

  assert.equal(game.phase, "character-submit");
  assert.equal(game.turnPlayerId, "p2");
  assert.equal(game.lastBattle, null);
  assert.equal(game.effectSlots[0].remainingFixedTurns, effect.fixedTurns - 1);
});

test("챔피언은 자기 턴에 캐릭터를 한 번만 교체한다", () => {
  const base = createGameAfterOpening();
  const ownerId = base.champion.ownerId;
  const owner = base.players.find((player) => player.id === ownerId);
  const replacement = owner.hand.find((card) => card.type === "character");
  const game = {
    ...base,
    phase: "champion-main",
    turnPlayerId: ownerId,
    phaseEndsAt: 30_000,
    championSwapUsed: false,
  };
  const next = swapChampionOnTurn({
    game,
    playerId: ownerId,
    cardInstanceId: replacement.instanceId,
    expectedRevision: game.revision,
    actedAt: 100,
  });

  assert.equal(next.champion.card.instanceId, replacement.instanceId);
  assert.equal(next.championSwapUsed, true);
  assert.ok(next.players.find((player) => player.id === ownerId).hand.some(
    (card) => card.instanceId === game.champion.card.instanceId,
  ));
  assert.throws(() => swapChampionOnTurn({
    game: next,
    playerId: ownerId,
    cardInstanceId: game.champion.card.instanceId,
    expectedRevision: next.revision,
    actedAt: 200,
  }), /한 턴에 한 번/);
});

test("캐릭터 제출 뒤 효과 카드 선택 단계로 이동한다", () => {
  const game = createGameAfterOpening();
  const player = game.players.find((entry) => entry.id === game.turnPlayerId);
  const character = player.hand.find((card) => card.type === "character");
  const nextGame = submitTurnCharacter({
    game,
    playerId: player.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });

  assert.equal(nextGame.phase, "effect-submit");
  assert.equal(nextGame.challenger.ownerId, player.id);
  assert.equal(nextGame.phaseEndsAt, 30_100);
});

test("효과를 건너뛰면 4초 조커 응답 창 뒤 전투를 계산하고 결과를 보여 준다", () => {
  let game = createGameAfterOpening();
  const player = game.players.find((entry) => entry.id === game.turnPlayerId);
  const character = player.hand.find((card) => card.type === "character");
  game = submitTurnCharacter({
    game,
    playerId: player.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  game = submitTurnEffect({
    game,
    playerId: player.id,
    expectedRevision: game.revision,
    actedAt: 300,
  });

  assert.equal(game.phase, "reaction-open");
  assert.equal(game.phaseEndsAt, 4_300);
  game = advanceOnlineGame({ game, now: 4_300 });
  assert.equal(game.phase, "battle-result");
  assert.equal(game.phaseEndsAt, 4_300 + BATTLE_RESULT_DURATION_MS);
  assert.equal(game.lastBattle.outcome, "double-ko");
  assert.equal(game.champion, null);

  game = advanceOnlineGame({ game, now: game.phaseEndsAt, random: () => 0.5 });
  assert.equal(game.phase, "vacant-submit");
  assert.equal(game.turnPlayerId, "p3");
});

test("전투 직후 챔피언이 자진하차하면 현재 체력 그대로 손패로 돌아간다", () => {
  const base = createGameAfterOpening();
  const ownerId = base.champion.ownerId;
  const baseMaxHealth = calculateEffectiveHealth(base.champion.card.health);
  const steel = getDefaultTestCards().find((card) => card.name === "강철 진형");
  const game = {
    ...base,
    phase: "battle-result",
    phaseStartedAt: 1_000,
    phaseEndsAt: 3_500,
    championWinStreak: 3,
    champion: {
      ...base.champion,
      maxHealth: baseMaxHealth + 2,
      currentHealth: baseMaxHealth - 1,
    },
    effectSlots: [
      { card: steel, remainingFixedTurns: 2 },
      { card: null, remainingFixedTurns: 0 },
    ],
    lastBattle: {
      outcome: "champion-wins",
      rounds: 1,
      champion: null,
      challenger: null,
      feedback: {},
      jokerEvents: [],
      activeEffectNames: [],
      lifeDamage: [],
    },
  };

  const next = withdrawChampionAfterBattle({
    game,
    playerId: ownerId,
    expectedRevision: game.revision,
    actedAt: 2_000,
  });
  const returned = next.players
    .find((player) => player.id === ownerId)
    .hand.find((card) => card.instanceId === game.champion.card.instanceId);

  assert.equal(next.champion, null);
  assert.equal(next.championWinStreak, 0);
  assert.equal(returned.currentHealth, baseMaxHealth - 1);
  assert.ok(next.logs.at(-1).includes("자진하차"));
  assert.equal(
    createOnlineGameView(next, ownerId).yourHand.find(
      (card) => card.instanceId === returned.instanceId,
    ).currentHealth,
    baseMaxHealth - 1,
  );
});

test("자진하차 뒤 다음 순번은 공석 챔피언 등극 단계로 진행한다", () => {
  const base = createGameAfterOpening();
  const ownerId = base.champion.ownerId;
  let game = {
    ...base,
    phase: "battle-result",
    phaseStartedAt: 1_000,
    phaseEndsAt: 3_500,
    lastBattle: {
      outcome: "champion-wins",
      rounds: 1,
      champion: null,
      challenger: null,
      feedback: {},
      jokerEvents: [],
      activeEffectNames: [],
      lifeDamage: [],
    },
  };

  assert.throws(
    () =>
      withdrawChampionAfterBattle({
        game,
        playerId: "p2",
        expectedRevision: game.revision,
        actedAt: 2_000,
      }),
    /소유자/,
  );

  game = withdrawChampionAfterBattle({
    game,
    playerId: ownerId,
    expectedRevision: game.revision,
    actedAt: 2_000,
  });
  game = advanceOnlineGame({
    game,
    now: game.phaseEndsAt,
    eligiblePlayerIds: game.players.map((player) => player.id),
    random: () => 0.5,
  });

  assert.equal(game.phase, "vacant-submit");
  assert.equal(game.champion, null);
  assert.equal(game.turnPlayerId, "p3");
});

test("더블 KO로 두 명이 탈락하면 결과를 보여 준 뒤 마지막 생존자가 승리한다", () => {
  let game = createGameAfterOpening();
  const turnPlayer = game.players.find((player) => player.id === game.turnPlayerId);
  const character = turnPlayer.hand.find((card) => card.type === "character");
  const eligiblePlayerIds = game.players.map((player) => player.id);

  game = submitTurnCharacter({
    game,
    playerId: turnPlayer.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  game = submitTurnEffect({
    game,
    playerId: turnPlayer.id,
    expectedRevision: game.revision,
    actedAt: 300,
  });
  game = {
    ...game,
    players: game.players.map((player) => ({
      ...player,
      life: player.id === "p1" ? 2 : player.id === "p2" ? 3 : 40,
    })),
  };

  game = advanceOnlineGame({
    game,
    now: game.phaseEndsAt,
    eligiblePlayerIds,
  });
  assert.equal(game.phase, "battle-result");
  assert.equal(game.lastBattle.outcome, "double-ko");
  assert.equal(game.players.find((player) => player.id === "p1").eliminated, true);
  assert.equal(game.players.find((player) => player.id === "p2").eliminated, true);

  const resultDeadline = game.phaseEndsAt;
  game = advanceOnlineGame({
    game,
    now: resultDeadline - 1,
    eligiblePlayerIds,
  });
  assert.equal(game.phase, "battle-result");

  game = advanceOnlineGame({
    game,
    now: resultDeadline,
    eligiblePlayerIds,
  });
  assert.equal(game.phase, "game-over");
  assert.equal(game.winnerPlayerId, "p3");
});

test("뽑기 카드가 모두 소진되면 생명력이 가장 높은 플레이어가 승리한다", () => {
  let game = createGameAfterOpening();
  game = {
    ...game,
    phase: "battle-result",
    phaseEndsAt: 500,
    publicDeck: [],
    privateDecks: Object.fromEntries(game.players.map((player) => [player.id, []])),
    players: game.players.map((player, index) => ({
      ...player,
      life: index === 0 ? 20 : 30,
    })),
  };
  game = advanceOnlineGame({
    game,
    now: 500,
    eligiblePlayerIds: game.players.map((player) => player.id),
  });

  assert.equal(game.phase, "game-over");
  assert.deepEqual(game.winnerPlayerIds, ["p2", "p3"]);
});

test("턴 진행 중이어도 모든 뽑기 카드가 소진되면 즉시 종료한다", () => {
  let game = createGameAfterOpening();
  game = {
    ...game,
    publicDeck: [],
    privateDecks: Object.fromEntries(game.players.map((player) => [player.id, []])),
  };

  game = advanceOnlineGame({
    game,
    now: 200,
    eligiblePlayerIds: game.players.map((player) => player.id),
  });

  assert.equal(game.phase, "game-over");
  assert.deepEqual(game.winnerPlayerIds, ["p1", "p2", "p3"]);
});

test("첫 뽑기 더미 소진 시 버린 카드만 원래 풀로 한 번 재순환한다", () => {
  let game = createGameAfterOpening();
  const privateOwnerId = game.players[1].id;
  const publicCard = {
    ...getDefaultTestCards().find((card) => card.pool === "public"),
    instanceId: "recycle:public:1",
    ownerId: game.players[0].id,
  };
  const privateCard = {
    ...getDefaultTestCards().find((card) => card.pool === "private"),
    instanceId: "recycle:private:1",
    ownerId: privateOwnerId,
  };
  game = {
    ...game,
    publicDeck: [],
    privateDecks: Object.fromEntries(game.players.map((player) => [player.id, []])),
    discardPile: [publicCard, privateCard],
    discardRecycleUsed: false,
  };

  game = advanceOnlineGame({
    game,
    now: 200,
    eligiblePlayerIds: game.players.map((player) => player.id),
    random: () => 0,
  });

  assert.notEqual(game.phase, "game-over");
  assert.equal(game.discardRecycleUsed, true);
  assert.equal(game.discardPile.length, 0);
  assert.equal(game.publicDeck[0].instanceId, publicCard.instanceId);
  assert.equal(game.publicDeck[0].ownerId, null);
  assert.equal(game.privateDecks[privateOwnerId][0].instanceId, privateCard.instanceId);
  assert.equal(
    Object.values(game.privateDecks).reduce((total, cards) => total + cards.length, 0),
    1,
  );
  assert.ok(game.logs.at(-1).includes("한 번 재순환"));
});

test("재순환을 사용한 뒤 뽑기 더미가 다시 소진되면 게임을 종료한다", () => {
  let game = createGameAfterOpening();
  game = {
    ...game,
    publicDeck: [],
    privateDecks: Object.fromEntries(game.players.map((player) => [player.id, []])),
    discardPile: [
      {
        ...getDefaultTestCards().find((card) => card.pool === "public"),
        instanceId: "second-exhaustion:public:1",
      },
    ],
    discardRecycleUsed: true,
  };

  game = advanceOnlineGame({
    game,
    now: 200,
    eligiblePlayerIds: game.players.map((player) => player.id),
  });

  assert.equal(game.phase, "game-over");
  assert.equal(game.discardPile.length, 1);
});

test("기본 필드 효과는 현재 캐릭터의 적용 공격력과 실효 최대체력에 반영된다", () => {
  let game = createGameAfterOpening();
  const playerId = game.turnPlayerId;
  const steelFormation = {
    ...getDefaultTestCards().find((card) => card.name === "강철 진형"),
    instanceId: "test:steel-formation:1",
    templateId: "default-steel-formation",
    ownerId: playerId,
  };
  game = {
    ...game,
    players: game.players.map((player) =>
      player.id === playerId
        ? { ...player, hand: [...player.hand, steelFormation] }
        : player,
    ),
  };
  const player = game.players.find((entry) => entry.id === playerId);
  const character = player.hand.find((card) => card.type === "character");
  game = submitTurnCharacter({
    game,
    playerId,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  const championMaxHealth = game.champion.maxHealth;
  const challengerMaxHealth = game.challenger.maxHealth;
  const challengerAttack = game.challenger.card.attack;
  game = submitTurnEffect({
    game,
    playerId,
    cardInstanceId: steelFormation.instanceId,
    expectedRevision: game.revision,
    actedAt: 300,
  });
  const view = createOnlineGameView(game, playerId);

  assert.equal(game.champion.maxHealth, championMaxHealth + 2);
  assert.equal(game.challenger.maxHealth, challengerMaxHealth + 2);
  assert.equal(view.challenger.card.attack, challengerAttack + 2);
  assert.equal(view.effectSlots[0].card.name, "강철 진형");
});

test("온라인 전투에서 조건을 만난 캐릭터가 고정 원본 진화체를 생성한다", () => {
  let game = createGameAfterOpening();
  const playerId = game.turnPlayerId;
  const player = game.players.find((entry) => entry.id === playerId);
  const baseCharacter = player.hand.find((card) => card.type === "character");
  const character = {
    ...baseCharacter,
    name: "온라인 진화 전 캐릭터",
    runtimeAbilities: [{
      schemaVersion: 1, id: "online-fixed-evolution", cardType: "character",
      sourceText: `${game.champion.card.name}을 만나면 온라인 진화체로 진화한다.`,
      trigger: "before-battle", effectType: "evolution", magnitude: 1,
      scope: "self", condition: "specific", targetGradeDifference: 1,
      action: {
        kind: "designated-evolution", target: "self",
        encounter: { cardName: game.champion.card.name, grade: game.champion.card.grade },
        cardTemplate: { id: "online-fixed-evolution-result", name: "온라인 진화체", type: "character", grade: 5, attack: 5, health: 5, description: "고정 진화 결과" },
      },
    }],
  };
  const publicDeckBefore = game.publicDeck.length;
  game = {
    ...game,
    players: game.players.map((entry) =>
      entry.id === playerId
        ? { ...entry, hand: entry.hand.map((card) => card.instanceId === character.instanceId ? character : card) }
        : entry,
    ),
  };

  game = submitTurnCharacter({
    game,
    playerId,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  game = submitTurnEffect({
    game,
    playerId,
    cardInstanceId: null,
    expectedRevision: game.revision,
    actedAt: 300,
  });
  game = advanceOnlineGame({ game, now: game.phaseEndsAt, random: () => 0.5 });

  assert.equal(game.lastBattle.challenger.card.name, "온라인 진화체");
  assert.equal(game.lastBattle.challenger.card.generatedByEvolution, true);
  assert.equal(game.lastBattle.challenger.ownerId, playerId);
  assert.equal(game.lastBattle.challenger.maxHealth, calculateEffectiveHealth(5));
  assert.equal(game.publicDeck.length, publicDeckBefore);
  assert.ok(game.logs.some((log) => log.includes("온라인 진화체")));
});

test("강철 진형이 지속 중이면 새로 제출한 캐릭터도 공격력과 체력 2를 받는다", () => {
  let game = createGameAfterOpening();
  const playerId = game.turnPlayerId;
  const steelFormation = {
    ...getDefaultTestCards().find((card) => card.name === "강철 진형"),
    instanceId: "active-steel-formation:1",
    ownerId: playerId,
  };
  game = {
    ...game,
    effectSlots: [
      { card: steelFormation, remainingFixedTurns: 3 },
      { card: null, remainingFixedTurns: 0 },
    ],
  };
  const player = game.players.find((entry) => entry.id === playerId);
  const character = player.hand.find((card) => card.type === "character");
  const baseMaxHealth = calculateEffectiveHealth(character.health);

  game = submitTurnCharacter({
    game,
    playerId,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  const view = createOnlineGameView(game, playerId);

  assert.equal(game.challenger.maxHealth, baseMaxHealth + 2);
  assert.equal(game.challenger.currentHealth, baseMaxHealth + 2);
  assert.equal(view.challenger.card.attack, character.attack + 2);
});

test("온라인 캐릭터 제출 시 on-play 능력을 같은 레이어 LIFO로 발동한다", () => {
  let game = createGameAfterOpening();
  const playerId = game.turnPlayerId;
  const player = game.players.find((entry) => entry.id === playerId);
  const character = player.hand.find((card) => card.type === "character");
  const abilityCharacter = {
    ...character,
    name: "피의 구원자",
    runtimeAbilities: [
      {
        schemaVersion: 1,
        id: "character-on-play:damage",
        cardType: "character",
        sourceText: "등장 시 자신의 생명력이 10 감소한다.",
        trigger: "on-play",
        effectType: "directDamageOrHealing",
        magnitude: 10,
        scope: "self",
        condition: "always",
        duration: { kind: "once" },
        action: { kind: "damage-life", target: "owner", amount: 10 },
      },
      {
        schemaVersion: 1,
        id: "character-on-play:heal",
        cardType: "character",
        sourceText: "등장 시 자신의 생명력을 5 회복한다.",
        trigger: "on-play",
        effectType: "directDamageOrHealing",
        magnitude: 5,
        scope: "self",
        condition: "always",
        duration: { kind: "once" },
        action: { kind: "heal-life", target: "owner", amount: 5 },
      },
    ],
  };
  game = {
    ...game,
    players: game.players.map((entry) =>
      entry.id === playerId
        ? {
            ...entry,
            hand: entry.hand.map((card) =>
              card.instanceId === character.instanceId ? abilityCharacter : card,
            ),
          }
        : entry,
    ),
  };

  game = submitTurnCharacter({
    game,
    playerId,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });

  assert.equal(game.players.find((entry) => entry.id === playerId).life, 30);
  assert.equal(game.challenger.card.name, "피의 구원자");
  assert.ok(game.logs.some((log) => log.includes("회복")));
  assert.ok(game.logs.some((log) => log.includes("감소")));
});

test("효과 슬롯이 모두 잠겨 있으면 효과 제출 단계를 자동으로 건너뛴다", () => {
  let game = createGameAfterOpening();
  const effects = getDefaultTestCards().filter((card) => card.type === "effect");
  game = {
    ...game,
    effectSlots: effects.map((card) => ({ card, remainingFixedTurns: card.fixedTurns })),
  };
  const player = game.players.find((entry) => entry.id === game.turnPlayerId);
  const character = player.hand.find((card) => card.type === "character");
  game = submitTurnCharacter({
    game,
    playerId: player.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });

  assert.equal(game.phase, "reaction-open");
  assert.equal(game.phaseEndsAt, 4_200);
  assert.ok(game.logs.at(-2).includes("자동으로 건너뜁니다"));
});

test("양쪽 공격 불가면 전투를 무효로 하고 도전자를 핸드로 돌려보낸다", () => {
  let game = createGameAfterOpening();
  const turnPlayerId = game.turnPlayerId;
  const originalChampion = game.champion;
  const originalHealth = originalChampion.currentHealth;
  const makeAttackLock = (target) => ({
    id: `attack-lock-${target}`,
    instanceId: `attack-lock-${target}:1`,
    name: `${target} 공격 봉쇄`,
    type: "effect",
    grade: 3,
    fixedTurns: 1,
    ownerId: game.turnPlayerId,
    runtimeAbilities: [{
      schemaVersion: 1,
      id: `attack-lock-${target}:ability`,
      cardType: "effect",
      sourceText: `${target}은 이번 전투에서 공격할 수 없다.`,
      trigger: "before-battle",
      effectType: "statusEffect",
      magnitude: 1,
      scope: "singleRole",
      condition: "always",
      action: { kind: "disable-attack", target },
    }],
  });
  game = {
    ...game,
    championWinStreak: 2,
    effectSlots: ["champion", "challenger"].map((target) => ({
      card: makeAttackLock(target),
      remainingFixedTurns: 1,
    })),
  };
  const player = game.players.find((entry) => entry.id === game.turnPlayerId);
  const character = player.hand.find((card) => card.type === "character");
  game = submitTurnCharacter({
    game,
    playerId: player.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  game = advanceOnlineGame({ game, now: game.phaseEndsAt });

  assert.equal(game.lastBattle.outcome, "mutual-attack-disabled");
  assert.equal(game.lastBattle.rounds, 0);
  assert.equal(game.champion.card.instanceId, originalChampion.card.instanceId);
  assert.equal(game.champion.currentHealth, originalHealth);
  assert.equal(game.champion.attackDisabled, undefined);
  assert.equal(game.championWinStreak, 2);
  assert.equal(game.lastBattle.feedback.championRecovery, 0);
  assert.deepEqual(game.lastBattle.lifeDamage, []);
  assert.equal(game.discardPile.some((card) => card.instanceId === character.instanceId), false);
  assert.ok(game.players.find((entry) => entry.id === player.id).hand.some(
    (card) => card.instanceId === character.instanceId,
  ));

  game = advanceOnlineGame({
    game,
    now: game.phaseEndsAt,
    eligiblePlayerIds: game.players.map((entry) => entry.id),
    random: () => 0.5,
  });

  assert.ok(game.effectSlots.every((slot) => slot.card === null));
  assert.notEqual(game.turnPlayerId, turnPlayerId);
  assert.ok(game.logs.some((log) => log.includes("고정턴이 끝나")));
});

test("전투 결과가 확정되면 활성 효과 카드의 전투 후 능력을 적용한다", () => {
  let game = createGameAfterOpening();
  const ownerId = game.players[0].id;
  const effect = {
    id: "after-battle-effect",
    instanceId: "after-battle-effect:1",
    name: "전투 후 회복",
    type: "effect",
    grade: 3,
    fixedTurns: 2,
    ownerId,
    runtimeAbilities: [{
      schemaVersion: 1,
      id: "after-battle-effect:heal",
      cardType: "effect",
      sourceText: "전투 후 내 생명력 1 회복",
      trigger: "after-battle",
      effectType: "directDamageOrHealing",
      magnitude: 1,
      scope: "ownerDesignated",
      condition: "always",
      action: { kind: "heal-life", target: "owner", amount: 1 },
    }],
  };
  game = {
    ...game,
    players: game.players.map((player) => player.id === ownerId ? { ...player, life: 39 } : player),
    effectSlots: [
      { card: effect, remainingFixedTurns: 2 },
      { card: null, remainingFixedTurns: 0 },
    ],
  };
  const challenger = game.players.find((player) => player.id === game.turnPlayerId);
  const character = challenger.hand.find((card) => card.type === "character");
  game = submitTurnCharacter({
    game,
    playerId: challenger.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  if (game.phase === "effect-submit") {
    game = submitTurnEffect({ game, playerId: challenger.id, expectedRevision: game.revision, actedAt: 300 });
  }

  const resolved = advanceOnlineGame({ game, now: game.phaseEndsAt, random: () => 0.5 });

  assert.equal(resolved.phase, "battle-result");
  assert.ok(resolved.events.some((event) =>
    event.kind === "heal-life"
    && event.playerId === ownerId
    && event.amount === 1
    && event.programId === "after-battle-effect:heal"));
});

test("전투에서 파괴된 캐릭터는 버림 더미로 간 뒤 파괴 시 능력을 발동한다", () => {
  let game = createGameAfterOpening();
  const challengerId = game.turnPlayerId;
  const challenger = game.players.find((player) => player.id === challengerId);
  const originalCard = challenger.hand.find((card) => card.type === "character");
  const doomedCard = {
    ...originalCard,
    attack: 1,
    health: 1,
    runtimeAbilities: [{
      schemaVersion: 1,
      id: "destroyed-character:heal",
      cardType: "character",
      sourceText: "파괴되면 내 생명력 1 회복",
      trigger: "on-destroyed",
      effectType: "directDamageOrHealing",
      magnitude: 1,
      scope: "ownerDesignated",
      condition: "always",
      duration: { kind: "once" },
      action: { kind: "heal-life", target: "owner", amount: 1 },
    }],
  };
  game = {
    ...game,
    players: game.players.map((player) => player.id === challengerId
      ? { ...player, life: 39, hand: player.hand.map((card) => card.instanceId === originalCard.instanceId ? doomedCard : card) }
      : player),
  };
  game = submitTurnCharacter({
    game,
    playerId: challengerId,
    cardInstanceId: doomedCard.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  if (game.phase === "effect-submit") {
    game = submitTurnEffect({ game, playerId: challengerId, expectedRevision: game.revision, actedAt: 300 });
  }

  const resolved = advanceOnlineGame({ game, now: game.phaseEndsAt, random: () => 0.5 });

  assert.equal(resolved.lastBattle.outcome, "champion-wins");
  assert.ok(resolved.discardPile.some((card) => card.instanceId === doomedCard.instanceId));
  assert.ok(resolved.events.some((event) =>
    event.kind === "heal-life"
    && event.playerId === challengerId
    && event.programId === "destroyed-character:heal"));
});

test("온라인 필드 조작으로 챔피언을 강제 파괴하면 도전자가 무혈 승계한다", () => {
  let game = createGameAfterOpening();
  const championOwnerId = game.champion.ownerId;
  const destroyedChampion = {
    ...game.champion,
    card: {
      ...game.champion.card,
      runtimeAbilities: [{
        schemaVersion: 1,
        id: "forced-destroyed-champion:heal",
        cardType: "character",
        sourceText: "강제 파괴되면 내 생명력 1 회복",
        trigger: "on-destroyed",
        effectType: "directDamageOrHealing",
        magnitude: 1,
        scope: "ownerDesignated",
        condition: "always",
        duration: { kind: "once" },
        action: { kind: "heal-life", target: "owner", amount: 1 },
      }],
    },
  };
  const player = game.players.find((entry) => entry.id === game.turnPlayerId);
  const character = player.hand.find((card) => card.type === "character");
  const destroyEffect = {
    id: "forced-destroy-effect",
    instanceId: "forced-destroy-effect:1",
    name: "왕좌 붕괴",
    type: "effect",
    grade: 4,
    fixedTurns: 1,
    ownerId: player.id,
    runtimeAbilities: [{
      schemaVersion: 1,
      id: "forced-destroy-effect:champion",
      cardType: "effect",
      sourceText: "전투 직전 챔피언을 강제로 파괴한다.",
      trigger: "before-battle",
      effectType: "destruction",
      magnitude: 1,
      scope: "singleRole",
      condition: "always",
      action: { kind: "destroy-character", target: "champion" },
    }],
  };
  game = {
    ...game,
    champion: destroyedChampion,
    players: game.players.map((entry) => entry.id === championOwnerId ? { ...entry, life: 39 } : entry),
    effectSlots: [
      { card: destroyEffect, remainingFixedTurns: 1 },
      { card: null, remainingFixedTurns: 0 },
    ],
  };
  game = submitTurnCharacter({
    game,
    playerId: player.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  game = submitTurnEffect({
    game,
    playerId: player.id,
    expectedRevision: game.revision,
    actedAt: 300,
  });
  game = advanceOnlineGame({ game, now: game.phaseEndsAt });

  assert.equal(game.lastBattle.outcome, "ability-destroyed-champion");
  assert.equal(game.champion.card.instanceId, character.instanceId);
  assert.ok(game.discardPile.some(
    (card) => card.instanceId === destroyedChampion.card.instanceId,
  ));
  assert.equal(game.championWinStreak, 0);
  assert.ok(game.events.some((event) =>
    event.kind === "heal-life"
    && event.playerId === championOwnerId
    && event.programId === "forced-destroyed-champion:heal"));
});

test("온라인 효과 카드의 드로우 능력이 소유자 핸드와 공용 더미에 반영된다", () => {
  let game = createGameAfterOpening();
  const player = game.players.find((entry) => entry.id === game.turnPlayerId);
  const character = player.hand.find((card) => card.type === "character");
  const drawTarget = {
    id: "ability-draw-target",
    instanceId: "ability-draw-target:1",
    name: "능력 드로우 대상",
    type: "character",
    grade: 3,
    attack: 2,
    health: 2,
    pool: "public",
    ownerId: null,
  };
  const drawEffect = {
    id: "draw-effect",
    instanceId: "draw-effect:1",
    name: "전술 보충",
    type: "effect",
    grade: 3,
    fixedTurns: 1,
    ownerId: player.id,
    runtimeAbilities: [{
      schemaVersion: 1,
      id: "draw-effect:draw-one",
      cardType: "effect",
      sourceText: "제출 시 카드 1장을 뽑는다.",
      trigger: "on-play",
      effectType: "draw",
      magnitude: 1,
      scope: "ownerDesignated",
      condition: "always",
      action: { kind: "draw-cards", target: "owner", amount: 1 },
    }],
  };
  game = {
    ...game,
    publicDeck: [],
    privateDecks: Object.fromEntries(game.players.map((entry) => [entry.id, []])),
    discardPile: [drawTarget],
    discardRecycleUsed: false,
    players: game.players.map((entry) => entry.id === player.id
      ? { ...entry, hand: [...entry.hand, drawEffect] }
      : entry),
  };
  game = submitTurnCharacter({
    game,
    playerId: player.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  game = submitTurnEffect({
    game,
    playerId: player.id,
    cardInstanceId: drawEffect.instanceId,
    expectedRevision: game.revision,
    actedAt: 300,
    random: () => 0,
  });

  const drawnCard = game.players.find((entry) => entry.id === player.id).hand.find(
    (card) => card.instanceId === drawTarget.instanceId,
  );
  assert.equal(drawnCard.ownerId, player.id);
  assert.equal(game.publicDeck.length, 0);
  assert.equal(game.discardRecycleUsed, true);
  assert.ok(game.logs.some((log) => log.includes("능력으로 카드 1장")));
});

test("턴이 끝나면 효과 고정턴을 줄이고 만료 효과를 버린다", () => {
  let game = createGameAfterOpening();
  const originalMaxHealth = game.champion.maxHealth;
  const effect = getDefaultTestCards().find((card) => card.name === "강철 진형");
  game = {
    ...game,
    phase: "battle-result",
    phaseEndsAt: 500,
    effectSlots: [
      { card: effect, remainingFixedTurns: 1 },
      { card: null, remainingFixedTurns: 0 },
    ],
    champion: {
      ...game.champion,
      maxHealth: originalMaxHealth + 2,
      currentHealth: originalMaxHealth + 2,
    },
  };
  game = advanceOnlineGame({
    game,
    now: 500,
    eligiblePlayerIds: game.players.map((player) => player.id),
    random: () => 0.5,
  });

  assert.equal(game.effectSlots[0].card, null);
  assert.equal(game.champion.maxHealth, originalMaxHealth);
  assert.equal(game.champion.currentHealth, originalMaxHealth);
  assert.equal(game.discardPile.at(-1).name, "강철 진형");
});

test("턴 종료 능력은 효과 고정턴이 감소하기 전에 실제 세션에 적용된다", () => {
  let game = createGameAfterOpening();
  const ownerId = game.players[0].id;
  const lifeBefore = game.players[0].life;
  const effect = {
    id: "turn-end-effect",
    instanceId: "turn-end-effect:1",
    name: "턴 종료 대가",
    type: "effect",
    grade: 3,
    fixedTurns: 1,
    ownerId,
    runtimeAbilities: [{
      schemaVersion: 1,
      id: "turn-end-effect:damage",
      cardType: "effect",
      sourceText: "턴 종료 시 내 생명력 1 감소",
      trigger: "turn-end",
      effectType: "directDamageOrHealing",
      magnitude: 1,
      scope: "ownerDesignated",
      condition: "always",
      action: { kind: "damage-life", target: "owner", amount: 1 },
    }],
  };
  game = {
    ...game,
    phase: "battle-result",
    phaseEndsAt: 500,
    effectSlots: [
      { card: effect, remainingFixedTurns: 1 },
      { card: null, remainingFixedTurns: 0 },
    ],
  };

  const advanced = advanceOnlineGame({ game, now: 500, random: () => 0.5 });

  assert.equal(advanced.players[0].life, lifeBefore - 1);
  assert.ok(advanced.discardPile.some((card) => card.instanceId === effect.instanceId));
});

test("공개가 끝난 기본 조커 효과는 연쇄 종료 뒤 실제 게임 상태에 적용된다", () => {
  let game = createGameAfterOpening();
  const turnPlayer = game.players.find((entry) => entry.id === game.turnPlayerId);
  const character = turnPlayer.hand.find((card) => card.type === "character");
  const jokerOwnerId = "p3";
  const supplies = {
    ...getDefaultTestCards().find((card) => card.name === "비상 보급"),
    instanceId: "test:emergency-supplies:1",
    templateId: "default-emergency-supplies",
    ownerId: jokerOwnerId,
  };
  game = {
    ...game,
    players: game.players.map((player) =>
      player.id === jokerOwnerId
        ? { ...player, life: 35, hand: [...player.hand, supplies] }
        : player,
    ),
  };
  game = submitTurnCharacter({
    game,
    playerId: turnPlayer.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  game = submitTurnEffect({
    game,
    playerId: turnPlayer.id,
    expectedRevision: game.revision,
    actedAt: 300,
  });
  game = claimReactionWindow({
    game,
    playerId: jokerOwnerId,
    expectedRevision: game.revision,
    actedAt: 400,
  });
  game = submitReactionJoker({
    game,
    playerId: jokerOwnerId,
    cardInstanceId: supplies.instanceId,
    expectedRevision: game.revision,
    actedAt: 500,
  });
  game = confirmJokerReveal({
    game,
    playerId: jokerOwnerId,
    cardInstanceId: supplies.instanceId,
    expectedRevision: game.revision,
    eligiblePlayerIds: [jokerOwnerId],
    actedAt: 600,
  });
  game = advanceOnlineGame({ game, now: 4_600 });

  assert.equal(game.phase, "battle-result");
  assert.equal(game.players.find((player) => player.id === jokerOwnerId).life, 38);
  assert.deepEqual(game.lastBattle.jokerEvents[0], {
    cardName: "비상 보급",
    kind: "life-recovery",
    playerId: jokerOwnerId,
    amount: 3,
  });
});

test("왕관 저격 피해는 챔피언의 전투 피해와 함께 결과에 반영된다", () => {
  let game = createGameAfterOpening();
  const turnPlayer = game.players.find((entry) => entry.id === game.turnPlayerId);
  const character = turnPlayer.hand.find((card) => card.type === "character");
  game = submitTurnCharacter({
    game,
    playerId: turnPlayer.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  game = submitTurnEffect({
    game,
    playerId: turnPlayer.id,
    expectedRevision: game.revision,
    actedAt: 300,
  });
  const championHealth = game.champion.currentHealth;
  const crownSnipe = {
    ...getDefaultTestCards().find((card) => card.name === "왕관 저격"),
    instanceId: "test:crown-snipe:1",
    templateId: "default-crown-snipe",
    ownerId: "p3",
  };
  game = {
    ...game,
    jokerStack: [{ card: crownSnipe, ownerId: "p3", target: "champion" }],
  };
  game = advanceOnlineGame({ game, now: 4_300 });

  assert.equal(game.phase, "battle-result");
  assert.equal(game.lastBattle.outcome, "challenger-wins");
  assert.equal(game.lastBattle.feedback.championDamage, championHealth);
  assert.deepEqual(game.lastBattle.jokerEvents[0], {
    cardName: "왕관 저격",
    kind: "character-damage",
    role: "champion",
    amount: 3,
  });
});

test("조커 응답은 선착순 한 명이 선택하고 절반 이상 확인할 때까지 공개한다", () => {
  let game = createGameAfterOpening();
  const turnPlayer = game.players.find((entry) => entry.id === game.turnPlayerId);
  const character = turnPlayer.hand.find((card) => card.type === "character");
  game = submitTurnCharacter({
    game,
    playerId: turnPlayer.id,
    cardInstanceId: character.instanceId,
    expectedRevision: game.revision,
    actedAt: 200,
  });
  game = submitTurnEffect({
    game,
    playerId: turnPlayer.id,
    expectedRevision: game.revision,
    actedAt: 300,
  });
  const player = game.players.find((entry) => entry.id === "p3");
  game = claimReactionWindow({
    game,
    playerId: player.id,
    expectedRevision: game.revision,
    actedAt: 400,
  });
  assert.equal(game.phase, "joker-select");
  assert.equal(game.reactionClaimedBy, player.id);
  assert.equal(game.phaseEndsAt, 20_400);

  const joker = game.players
    .find((entry) => entry.id === player.id)
    .hand.find((card) => card.type === "joker");
  game = submitReactionJoker({
    game,
    playerId: player.id,
    cardInstanceId: joker.instanceId,
    expectedRevision: game.revision,
    actedAt: 500,
  });
  assert.equal(game.phase, "joker-reveal");
  assert.equal(game.jokerReveal.card.instanceId, joker.instanceId);
  assert.equal(game.jokerStack.length, 0);
  assert.equal(game.discardPile.length, 0);
  const revealRevision = game.revision;

  game = confirmJokerReveal({
    game,
    playerId: "p1",
    cardInstanceId: joker.instanceId,
    expectedRevision: revealRevision,
    eligiblePlayerIds: ["p1", "p2", "p3"],
    actedAt: 600,
  });
  assert.equal(game.phase, "joker-reveal");
  game = confirmJokerReveal({
    game,
    playerId: "p2",
    cardInstanceId: joker.instanceId,
    expectedRevision: revealRevision,
    eligiblePlayerIds: ["p1", "p2", "p3"],
    actedAt: 700,
  });
  assert.equal(game.phase, "reaction-open");
  assert.equal(game.phaseEndsAt, 4_700);
  assert.equal(game.jokerStack.length, 1);
  assert.equal(game.discardPile.at(-1).instanceId, joker.instanceId);
});

test("조커 선점자가 20초 안에 고르지 않으면 같은 연쇄에서 재선점할 수 없다", () => {
  let game = createGameAfterOpening();
  const player = game.players.find((entry) => entry.id === game.turnPlayerId);
  const character = player.hand.find((card) => card.type === "character");
  game = submitTurnCharacter({ game, playerId: player.id, cardInstanceId: character.instanceId, expectedRevision: game.revision, actedAt: 200 });
  game = submitTurnEffect({ game, playerId: player.id, expectedRevision: game.revision, actedAt: 300 });
  game = claimReactionWindow({ game, playerId: player.id, expectedRevision: game.revision, actedAt: 400 });
  game = advanceOnlineGame({ game, now: 20_400 });

  assert.equal(game.phase, "reaction-open");
  assert.ok(game.reactionBlockedPlayerIds.includes(player.id));
  assert.throws(() => claimReactionWindow({
    game,
    playerId: player.id,
    expectedRevision: game.revision,
    actedAt: 20_500,
  }));
});

test("조커 선점자의 연결이 끊기면 다른 플레이어가 선점할 수 있게 창을 다시 연다", () => {
  let game = createGameAfterOpening();
  const claimant = game.players.find((player) => player.id === game.turnPlayerId);
  const otherPlayerId = "p3";
  const character = claimant.hand.find((card) => card.type === "character");
  const replacementJoker = {
    ...getDefaultTestCards().find((card) => card.name === "비상 보급"),
    instanceId: "test:disconnect-replacement-joker:1",
    ownerId: otherPlayerId,
  };
  game = {
    ...game,
    players: game.players.map((player) =>
      player.id === otherPlayerId
        ? { ...player, hand: [...player.hand, replacementJoker] }
        : player,
    ),
  };
  game = submitTurnCharacter({ game, playerId: claimant.id, cardInstanceId: character.instanceId, expectedRevision: game.revision, actedAt: 200 });
  game = submitTurnEffect({ game, playerId: claimant.id, expectedRevision: game.revision, actedAt: 300 });
  game = claimReactionWindow({ game, playerId: claimant.id, expectedRevision: game.revision, actedAt: 400 });

  game = advanceOnlineGame({
    game,
    now: 500,
    eligiblePlayerIds: ["p1", otherPlayerId],
  });
  assert.equal(game.phase, "reaction-open");
  assert.equal(game.reactionClaimedBy, null);
  assert.equal(game.phaseEndsAt, 500 + REACTION_WINDOW_DURATION_MS);

  game = claimReactionWindow({
    game,
    playerId: otherPlayerId,
    expectedRevision: game.revision,
    actedAt: 600,
  });
  assert.equal(game.phase, "joker-select");
  assert.equal(game.reactionClaimedBy, otherPlayerId);
});
