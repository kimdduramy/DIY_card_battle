import assert from "node:assert/strict";
import test from "node:test";

import {
  applyBattleConsequences,
  applyLifeDamage,
  ascendWithoutBattle,
  autoDiscardToHandLimit,
  buildGamePools,
  calculateFailedChallengePenalty,
  consumeDesignatedEvolutionTarget,
  createEffectSlots,
  decrementEffectFixedTurns,
  discardToHandLimit,
  drawOneCard,
  expandDesignedDeck,
  getNextActivePlayerIndex,
  getTurnSequence,
  initializeHands,
  initializePlayers,
  placeEffectCard,
  resolveFieldBattle,
  searchForChallengeCharacter,
  swapChampion,
  useJokerCard,
  validateDesignedDeck,
  withdrawChampion,
} from "../lib/game/engine.mjs";

function makeDesignedDeck(prefix = "p1") {
  return [
    { id: `${prefix}-c3`, pool: "public", type: "character", grade: 3 },
    { id: `${prefix}-c4`, pool: "public", type: "character", grade: 4 },
    { id: `${prefix}-e3`, pool: "public", type: "effect", grade: 3 },
    { id: `${prefix}-jp`, pool: "public", type: "joker" },
    { id: `${prefix}-c6`, pool: "private", type: "character", grade: 6 },
    { id: `${prefix}-e5`, pool: "private", type: "effect", grade: 5 },
    { id: `${prefix}-js`, pool: "private", type: "joker" },
  ];
}

test("고정 슬롯 7장 설계와 5·6성 반대 종류를 검증한다", () => {
  assert.equal(validateDesignedDeck(makeDesignedDeck()).valid, true);

  const invalidDeck = makeDesignedDeck();
  invalidDeck[5] = {
    id: "p1-c5",
    pool: "private",
    type: "character",
    grade: 5,
  };
  assert.equal(validateDesignedDeck(invalidDeck).valid, false);
});

test("한 플레이어 설계 덱을 공용 7장과 개인 5장으로 복제한다", () => {
  const pools = expandDesignedDeck({
    playerId: "p1",
    cards: makeDesignedDeck(),
  });

  assert.equal(pools.publicCards.length, 7);
  assert.equal(pools.privateCards.length, 5);
  assert.ok(pools.publicCards.every((card) => card.ownerId === null));
  assert.ok(pools.privateCards.every((card) => card.ownerId === "p1"));
});

test("여러 플레이어의 공용 더미와 개인별 더미를 분리한다", () => {
  const pools = buildGamePools([
    { playerId: "p1", cards: makeDesignedDeck("p1") },
    { playerId: "p2", cards: makeDesignedDeck("p2") },
    { playerId: "p3", cards: makeDesignedDeck("p3") },
  ]);

  assert.equal(pools.publicDeck.length, 21);
  assert.equal(pools.privateDecks.p1.length, 5);
  assert.equal(pools.privateDecks.p2.length, 5);
  assert.equal(pools.privateDecks.p3.length, 5);
});

test("지정 진화 대상 카드는 해당 뽑기 더미에서 소모한다", () => {
  const publicCard = { instanceId: "public-target" };
  const privateCard = { instanceId: "private-target" };
  const state = {
    publicDeck: [publicCard, { instanceId: "public-remains" }],
    privateDecks: {
      p1: [privateCard],
      p2: [{ instanceId: "private-remains" }],
    },
  };

  const publicResult = consumeDesignatedEvolutionTarget({
    ...state,
    targetInstanceId: publicCard.instanceId,
  });
  assert.deepEqual(publicResult.publicDeck.map((card) => card.instanceId), ["public-remains"]);
  assert.equal(publicResult.sourcePool, "public");

  const privateResult = consumeDesignatedEvolutionTarget({
    ...state,
    targetInstanceId: privateCard.instanceId,
  });
  assert.deepEqual(privateResult.privateDecks.p1, []);
  assert.equal(privateResult.sourcePool, "private");
  assert.equal(privateResult.sourcePlayerId, "p1");
  assert.equal(state.privateDecks.p1.length, 1);
});

test("공용 카드는 핸드에 들어오는 순간 뽑은 플레이어 소유가 된다", () => {
  const result = drawOneCard({
    publicDeck: [
      { instanceId: "public-1", pool: "public", type: "joker", ownerId: null },
    ],
    privateDeck: [],
    hand: [],
    playerId: "p2",
    playerCount: 3,
    randomValues: [],
  });

  assert.equal(result.drawnCard.ownerId, "p2");
  assert.equal(result.sourcePool, "public");
});

test("이미 6성이 핸드에 있으면 새 6성을 맨 아래로 보내고 다시 뽑는다", () => {
  const heldSixStar = {
    instanceId: "six-held",
    pool: "private",
    type: "character",
    grade: 6,
    ownerId: "p1",
  };
  const blockedSixStar = {
    instanceId: "six-next",
    pool: "private",
    type: "effect",
    grade: 6,
    ownerId: "p1",
  };
  const joker = {
    instanceId: "joker-next",
    pool: "private",
    type: "joker",
    ownerId: "p1",
  };

  const result = drawOneCard({
    publicDeck: [],
    privateDeck: [blockedSixStar, joker],
    hand: [heldSixStar],
    playerId: "p1",
    playerCount: 3,
    randomValues: [],
  });

  assert.equal(result.drawnCard.instanceId, "joker-next");
  assert.equal(result.returnedSixStarCount, 1);
  assert.equal(result.privateDeck[0].instanceId, "six-next");
});

test("플레이어는 생명력 40과 빈 핸드로 시작한다", () => {
  const players = initializePlayers(["p1", "p2", "p3"]);
  assert.deepEqual(
    players.map(({ life, hand, eliminated }) => ({ life, hand, eliminated })),
    [
      { life: 40, hand: [], eliminated: false },
      { life: 40, hand: [], eliminated: false },
      { life: 40, hand: [], eliminated: false },
    ],
  );
});

test("모든 플레이어는 통합 드로우 방식으로 시작 핸드 4장을 받는다", () => {
  const players = initializePlayers(["p1", "p2", "p3"]);
  const pools = buildGamePools([
    { playerId: "p1", cards: makeDesignedDeck("p1") },
    { playerId: "p2", cards: makeDesignedDeck("p2") },
    { playerId: "p3", cards: makeDesignedDeck("p3") },
  ]);
  const result = initializeHands({
    players,
    ...pools,
    randomValues: Array.from({ length: 12 }, () => 0),
  });

  assert.ok(result.players.every((player) => player.hand.length === 4));
  assert.equal(
    result.players.flatMap((player) => player.hand).length,
    12,
  );
});

test("턴 단계는 챔피언 여부와 챔피언 공석 여부에 따라 달라진다", () => {
  assert.deepEqual(
    getTurnSequence({ currentPlayerId: "p1", championOwnerId: "p1" }),
    ["draw", "main", "end"],
  );
  assert.deepEqual(
    getTurnSequence({ currentPlayerId: "p2", championOwnerId: "p1" }),
    ["draw", "main", "challenge", "end"],
  );
  assert.deepEqual(
    getTurnSequence({ currentPlayerId: "p2", championOwnerId: null }),
    ["draw", "main", "unopposed-ascension", "end"],
  );
});

test("핸드 상한 8장을 넘긴 만큼만 선택해서 버린다", () => {
  const hand = Array.from({ length: 10 }, (_, index) => ({
    instanceId: `card-${index + 1}`,
  }));
  const result = discardToHandLimit({
    hand,
    discardPile: [],
    cardIds: ["card-2", "card-9"],
  });

  assert.equal(result.hand.length, 8);
  assert.deepEqual(
    result.discardedCards.map((card) => card.instanceId),
    ["card-2", "card-9"],
  );
});

test("자동 버리기는 20% 조커, 그 외에는 최저 등급부터 고른다", () => {
  const baseCards = Array.from({ length: 7 }, (_, index) => ({
    instanceId: `grade-4-${index}`,
    type: "character",
    grade: 4,
  }));
  const hand = [
    ...baseCards,
    { instanceId: "grade-3", type: "effect", grade: 3 },
    { instanceId: "joker", type: "joker" },
  ];
  const jokerResult = autoDiscardToHandLimit({
    hand,
    discardPile: [],
    randomValues: [0.1, 0],
  });
  const gradeResult = autoDiscardToHandLimit({
    hand,
    discardPile: [],
    randomValues: [0.5, 0],
  });

  assert.equal(jokerResult.discardedCards[0].instanceId, "joker");
  assert.equal(gradeResult.discardedCards[0].instanceId, "grade-3");
});

test("효과 슬롯 두 개는 각자의 고정턴이 끝난 뒤에만 교체된다", () => {
  const firstCard = { type: "effect", fixedTurns: 2, instanceId: "effect-1" };
  const secondCard = { type: "effect", fixedTurns: 1, instanceId: "effect-2" };
  const placed = placeEffectCard({
    slots: createEffectSlots(),
    slotIndex: 0,
    card: firstCard,
  });

  assert.throws(
    () =>
      placeEffectCard({ slots: placed.slots, slotIndex: 0, card: secondCard }),
    /교체할 수 없습니다/,
  );

  const expired = decrementEffectFixedTurns(
    decrementEffectFixedTurns(placed.slots),
  );
  const replaced = placeEffectCard({
    slots: expired,
    slotIndex: 0,
    card: secondCard,
  });
  assert.equal(replaced.displacedCard.instanceId, "effect-1");
  assert.equal(replaced.slots[0].card.instanceId, "effect-2");
});

test("첫 플레이어는 전투 없이 캐릭터를 챔피언으로 올린다", () => {
  const card = {
    instanceId: "character-1",
    type: "character",
    attack: 3,
    health: 3,
    ownerId: "p1",
  };
  const result = ascendWithoutBattle({
    hand: [card],
    instanceId: card.instanceId,
    playerId: "p1",
  });

  assert.equal(result.champion.currentHealth, 5);
  assert.equal(result.hand.length, 0);
  assert.equal(result.combatSkipped, true);
});

test("자진하차는 현재 체력을 유지해 핸드로 돌리고 연승을 초기화한다", () => {
  const champion = {
    card: {
      instanceId: "character-1",
      type: "character",
      attack: 3,
      health: 3,
      ownerId: "p1",
    },
    ownerId: "p1",
    maxHealth: 5,
    currentHealth: 2,
  };
  const result = withdrawChampion({
    champion,
    hand: [],
    isAfterBattle: true,
  });

  assert.equal(result.champion, null);
  assert.equal(result.hand[0].currentHealth, 2);
  assert.equal(result.championWinStreak, 0);
  assert.throws(
    () => withdrawChampion({ champion, hand: [], isAfterBattle: false }),
    /전투 직후/,
  );
});

test("챔피언 자신의 턴에는 다른 캐릭터로 교체하고 전투를 생략한다", () => {
  const champion = {
    card: {
      instanceId: "old",
      type: "character",
      attack: 3,
      health: 3,
      ownerId: "p1",
    },
    ownerId: "p1",
    maxHealth: 5,
    currentHealth: 2,
  };
  const replacement = {
    instanceId: "new",
    type: "character",
    attack: 4,
    health: 4,
    ownerId: "p1",
  };
  const result = swapChampion({
    champion,
    hand: [replacement],
    replacementInstanceId: "new",
    playerId: "p1",
    isChampionTurn: true,
  });

  assert.equal(result.champion.card.instanceId, "new");
  assert.equal(result.hand[0].instanceId, "old");
  assert.equal(result.hand[0].currentHealth, 2);
  assert.equal(result.combatSkipped, true);
});

test("도전할 캐릭터가 없으면 챔피언 공격력만큼, 공석이면 2 피해다", () => {
  assert.equal(
    calculateFailedChallengePenalty({ card: { attack: 5 } }),
    5,
  );
  assert.equal(calculateFailedChallengePenalty(null), 2);
});

test("도전할 캐릭터가 없을 때만 2장을 더 뽑아 다시 확인한다", () => {
  const result = searchForChallengeCharacter({
    publicDeck: [
      { instanceId: "effect-1", pool: "public", type: "effect" },
      {
        instanceId: "character-1",
        pool: "public",
        type: "character",
        attack: 2,
        health: 2,
      },
    ],
    privateDeck: [],
    hand: [{ instanceId: "joker-1", type: "joker", ownerId: "p1" }],
    playerId: "p1",
    playerCount: 3,
    randomValues: [],
  });

  assert.equal(result.searchPerformed, true);
  assert.equal(result.drawnCards.length, 2);
  assert.equal(result.canChallenge, true);
});

test("전투 승패를 챔피언 슬롯과 버린 카드 더미에 반영한다", () => {
  const champion = {
    card: {
      instanceId: "champion",
      type: "character",
      attack: 3,
      health: 3,
      ownerId: "p1",
    },
    ownerId: "p1",
    currentHealth: 5,
  };
  const challenger = {
    card: {
      instanceId: "challenger",
      type: "character",
      attack: 2,
      health: 4,
      ownerId: "p2",
    },
    ownerId: "p2",
    currentHealth: 6,
  };
  const result = resolveFieldBattle({ champion, challenger, discardPile: [] });

  assert.equal(result.battle.outcome, "champion-wins");
  assert.equal(result.champion.currentHealth, 3);
  assert.equal(result.challenger, null);
  assert.equal(result.discardPile[0].instanceId, "challenger");
});

test("도전자가 승리해 새 챔피언이 되면 방금 승리를 연승 1회로 기록한다", () => {
  const players = initializePlayers(["p1", "p2", "p3"]);
  const fieldBattle = resolveFieldBattle({
    champion: {
      card: { type: "character", attack: 2, health: 3 },
      ownerId: "p1",
      currentHealth: 5,
    },
    challenger: {
      card: { type: "character", attack: 5, health: 4 },
      ownerId: "p2",
      currentHealth: 6,
    },
    discardPile: [],
  });
  const result = applyBattleConsequences({
    players,
    battle: fieldBattle.battle,
    championWinStreak: 4,
  });

  assert.equal(fieldBattle.battle.outcome, "challenger-wins");
  assert.equal(result.championWinStreak, 1);
  assert.deepEqual(result.splashDamage, []);
});

test("챔피언 3연승째부터 전투 피해 뒤 생존한 관전자에게 스플래시를 준다", () => {
  const players = initializePlayers(["p1", "p2", "p3"]);
  const fieldBattle = resolveFieldBattle({
    champion: {
      card: { type: "character", attack: 3, health: 3 },
      ownerId: "p1",
      currentHealth: 5,
    },
    challenger: {
      card: { type: "character", attack: 2, health: 4 },
      ownerId: "p2",
      currentHealth: 6,
    },
    discardPile: [],
  });
  const result = applyBattleConsequences({
    players,
    battle: fieldBattle.battle,
    championWinStreak: 2,
  });

  assert.equal(result.championWinStreak, 3);
  assert.equal(result.players[1].life, 37);
  assert.equal(result.players[2].life, 38);
  assert.deepEqual(result.splashDamage, [{ playerId: "p3", amount: 2 }]);
});

test("조커는 허용된 대상에 사용한 직후 버린 카드 더미로 간다", () => {
  const joker = { instanceId: "joker-1", type: "joker" };
  const result = useJokerCard({
    hand: [joker],
    discardPile: [],
    instanceId: "joker-1",
    target: "champion",
  });

  assert.equal(result.hand.length, 0);
  assert.equal(result.discardPile[0].instanceId, "joker-1");
  assert.throws(
    () =>
      useJokerCard({
        hand: [joker],
        discardPile: [],
        instanceId: "joker-1",
        target: "opponentCharacter",
      }),
    /조커 대상/,
  );
});

test("생명력 피해는 0 아래로 내려가지 않고 0이면 탈락 처리한다", () => {
  const players = initializePlayers(["p1", "p2", "p3"]);
  const result = applyLifeDamage(players, [
    { playerId: "p1", amount: 50 },
    { playerId: "p2", amount: 3 },
  ]);

  assert.equal(result[0].life, 0);
  assert.equal(result[0].eliminated, true);
  assert.equal(result[1].life, 37);
  assert.equal(result[1].eliminated, false);
});

test("턴 순서는 탈락자를 건너뛰고 다음 생존자로 이동한다", () => {
  const players = [
    { id: "p1", eliminated: false },
    { id: "p2", eliminated: true },
    { id: "p3", eliminated: false },
  ];
  assert.equal(getNextActivePlayerIndex(players, 0), 2);
  assert.equal(getNextActivePlayerIndex(players, 2), 0);
});
