import { INITIAL_PLAYER_LIFE, calculateEffectiveHealth } from "./core.mjs";
import { getDefaultTestCards } from "./default-deck.mjs";
import {
  applyLifeDamage,
  applyBattleConsequences,
  autoDiscardToHandLimit,
  ascendWithoutBattle,
  buildGamePools,
  calculateFailedChallengePenalty,
  createEffectSlots,
  drawOneCard,
  getNextActivePlayerIndex,
  handHasCharacter,
  initializeHands,
  initializePlayers,
  placeEffectCard,
  playCharacterFromHand,
  resolveFieldBattle,
  searchForChallengeCharacter,
  swapChampion,
  useJokerCard as consumeJokerCard,
} from "./engine.mjs";

export const TURN_DURATION_MS = 30_000;
export const REACTION_WINDOW_DURATION_MS = 4_000;
export const JOKER_SELECTION_DURATION_MS = 20_000;
export const BATTLE_RESULT_DURATION_MS = 2_500;

function readRandom(random) {
  const value = random();
  if (!Number.isFinite(value) || value < 0 || value >= 1) {
    throw new RangeError("게임 시작 난수는 0 이상 1 미만이어야 합니다.");
  }
  return value;
}

function shuffleCards(cards, random) {
  const shuffled = cards.map((card) => ({ ...card }));

  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const targetIndex = Math.floor(readRandom(random) * (index + 1));
    [shuffled[index], shuffled[targetIndex]] = [
      shuffled[targetIndex],
      shuffled[index],
    ];
  }

  return shuffled;
}

function cardForPlayer(card) {
  const visibleCard = {
    instanceId: card.instanceId,
    templateId: card.templateId,
    name: card.name,
    pool: card.pool,
    type: card.type,
    grade: card.grade ?? null,
    description: card.description,
  };

  if (card.type === "character") {
    return {
      ...visibleCard,
      attack: card.attack,
      effectiveMaxHealth: calculateEffectiveHealth(card.health),
    };
  }

  if (card.type === "effect") {
    return {
      ...visibleCard,
      fixedTurns: card.fixedTurns,
    };
  }

  return visibleCard;
}

export function createInitialOnlineGame({
  roomPlayers,
  startedAt,
  random = Math.random,
}) {
  if (!Array.isArray(roomPlayers)) {
    throw new TypeError("방 참가자 목록이 필요합니다.");
  }

  const orderedPlayers = [...roomPlayers].sort(
    (left, right) => left.seat - right.seat,
  );
  const playerIds = orderedPlayers.map((player) => player.id);
  const basePlayers = initializePlayers(playerIds).map((player, index) => ({
    ...player,
    name: orderedPlayers[index].name,
    seat: orderedPlayers[index].seat,
  }));
  const pools = buildGamePools(
    playerIds.map((playerId) => ({
      playerId,
      cards: getDefaultTestCards(),
    })),
  );
  const publicDeck = shuffleCards(pools.publicDeck, random);
  const privateDecks = Object.fromEntries(
    Object.entries(pools.privateDecks).map(([playerId, cards]) => [
      playerId,
      shuffleCards(cards, random),
    ]),
  );
  const randomValues = Array.from(
    { length: Math.max(80, playerIds.length * 12) },
    () => readRandom(random),
  );
  const initialized = initializeHands({
    players: basePlayers,
    publicDeck,
    privateDecks,
    randomValues,
  });
  let openingPlayers = initialized.players;
  let openingPublicDeck = initialized.publicDeck;
  const openingPrivateDecks = initialized.privateDecks;
  let openingPlayerIndex = 0;
  let openingRollsUsed = initialized.rollsUsed;
  const openingLogs = [];

  for (let attempts = 0; attempts < openingPlayers.length; attempts += 1) {
    const openingPlayer = openingPlayers[openingPlayerIndex];
    if (handHasCharacter(openingPlayer.hand)) {
      break;
    }

    const search = searchForChallengeCharacter({
      publicDeck: openingPublicDeck,
      privateDeck: openingPrivateDecks[openingPlayer.id] ?? [],
      hand: openingPlayer.hand,
      playerId: openingPlayer.id,
      playerCount: openingPlayers.length,
      randomValues: randomValues.slice(openingRollsUsed),
    });
    openingRollsUsed += search.rollsUsed;
    openingPublicDeck = search.publicDeck;
    openingPrivateDecks[openingPlayer.id] = search.privateDeck;
    openingPlayers = openingPlayers.map((player, index) =>
      index === openingPlayerIndex ? { ...player, hand: search.hand } : player,
    );
    openingLogs.push(
      `${openingPlayer.name}님이 캐릭터가 없어 카드 2장을 추가로 뽑았습니다.`,
    );

    if (search.canChallenge) {
      break;
    }

    openingPlayers = applyLifeDamage(openingPlayers, [
      { playerId: openingPlayer.id, amount: 2 },
    ]);
    openingLogs.push(
      `${openingPlayer.name}님이 캐릭터를 찾지 못해 생명력 2를 잃었습니다.`,
    );
    openingPlayerIndex =
      getNextActivePlayerIndex(openingPlayers, openingPlayerIndex) ?? 0;
  }

  const firstPlayer = openingPlayers[openingPlayerIndex];

  return {
    revision: 1,
    startedAt,
    phase: "opening",
    turnPlayerId: firstPlayer.id,
    players: openingPlayers,
    publicDeck: openingPublicDeck,
    privateDecks: openingPrivateDecks,
    effectSlots: createEffectSlots(),
    champion: null,
    championWinStreak: 0,
    challenger: null,
    discardPile: [],
    discardRecycleUsed: false,
    jokerStack: [],
    jokerReveal: null,
    jokerConfirmations: [],
    lastBattle: null,
    reactionClaimedBy: null,
    reactionBlockedPlayerIds: [],
    logs: [
      "게임이 시작되었습니다.",
      ...openingLogs,
      `${firstPlayer.name}님이 첫 챔피언으로 등극할 캐릭터를 선택합니다.`,
    ],
  };
}

function recycleDiscardPileOnce(game, random) {
  if (
    getRemainingDrawCardCount(game) > 0 ||
    game.discardRecycleUsed ||
    game.discardPile.length === 0
  ) {
    return game;
  }

  const publicCards = [];
  const privateCards = Object.fromEntries(
    Object.keys(game.privateDecks).map((playerId) => [playerId, []]),
  );

  for (const card of game.discardPile) {
    if (card.pool === "private" && privateCards[card.ownerId]) {
      privateCards[card.ownerId].push(card);
    } else {
      publicCards.push({ ...card, ownerId: null });
    }
  }

  return {
    ...game,
    publicDeck: shuffleCards(publicCards, random),
    privateDecks: Object.fromEntries(
      Object.entries(privateCards).map(([playerId, cards]) => [
        playerId,
        shuffleCards(cards, random),
      ]),
    ),
    discardPile: [],
    discardRecycleUsed: true,
    logs: [
      ...game.logs,
      `첫 뽑기 더미가 소진되어 버린 카드 ${game.discardPile.length}장을 한 번 재순환했습니다.`,
    ],
  };
}

export function submitOpeningChampion({
  game,
  playerId,
  cardInstanceId,
  expectedRevision,
  eligiblePlayerIds,
  actedAt = Date.now(),
  random = Math.random,
}) {
  if (game.phase !== "opening") {
    throw new RangeError("첫 챔피언 등극 단계가 아닙니다.");
  }
  if (game.revision !== expectedRevision) {
    throw new RangeError("게임 상태가 바뀌었습니다. 최신 상태를 다시 확인해 주세요.");
  }
  if (game.turnPlayerId !== playerId) {
    throw new RangeError("현재 차례인 플레이어만 캐릭터를 제출할 수 있습니다.");
  }

  const currentPlayerIndex = game.players.findIndex(
    (player) => player.id === playerId,
  );
  if (currentPlayerIndex < 0) {
    throw new RangeError("게임 참가자를 찾을 수 없습니다.");
  }

  const currentPlayer = game.players[currentPlayerIndex];
  const ascended = ascendWithoutBattle({
    champion: game.champion,
    hand: currentPlayer.hand,
    instanceId: cardInstanceId,
    playerId,
  });
  const players = game.players.map((player, index) =>
    index === currentPlayerIndex
      ? { ...player, hand: ascended.hand }
      : player,
  );
  const nextPlayerIndex = getNextActivePlayerIndex(
    players,
    currentPlayerIndex,
    eligiblePlayerIds,
  );
  const prepared = prepareChallengeTurn(
    {
      ...game,
      players,
      champion: ascended.champion,
      logs: [
        ...game.logs,
        `${currentPlayer.name}님이 ${ascended.champion.card.name}을(를) 첫 챔피언으로 냈습니다.`,
      ],
    },
    nextPlayerIndex === null ? currentPlayerIndex : nextPlayerIndex,
    actedAt,
    random,
    0,
    eligiblePlayerIds,
  );

  return {
    ...game,
    revision: game.revision + 1,
    phase: "character-submit",
    phaseStartedAt: actedAt,
    phaseEndsAt: actedAt + TURN_DURATION_MS,
    turnPlayerId: prepared.turnPlayerId,
    players: prepared.players,
    publicDeck: prepared.publicDeck,
    privateDecks: prepared.privateDecks,
    discardPile: prepared.discardPile,
    discardRecycleUsed: prepared.discardRecycleUsed,
    champion: ascended.champion,
    logs: prepared.logs,
  };
}

function createRandomValues(random, count = 80) {
  return Array.from({ length: count }, () => readRandom(random));
}

function prepareChallengeTurn(
  game,
  playerIndex,
  startedAt,
  random,
  attempts = 0,
  eligiblePlayerIds = null,
) {
  const player = game.players[playerIndex];
  const randomValues = createRandomValues(random);
  const privateDeck = game.privateDecks[player.id] ?? [];
  const canDraw = game.publicDeck.length + privateDeck.length > 0;
  const drawn = canDraw
    ? drawOneCard({
        publicDeck: game.publicDeck,
        privateDeck,
        hand: player.hand,
        playerId: player.id,
        playerCount: game.players.length,
        randomValues,
      })
    : {
        publicDeck: game.publicDeck,
        privateDeck,
        hand: player.hand,
        rollsUsed: 0,
      };
  let preparedPlayer = { ...player, hand: drawn.hand };
  let publicDeck = drawn.publicDeck;
  let privateDecks = {
    ...game.privateDecks,
    [player.id]: drawn.privateDeck,
  };
  let discardPile = game.discardPile;
  let discardRecycleUsed = game.discardRecycleUsed ?? false;
  let logs = [
    ...game.logs,
    canDraw
      ? `${player.name}님의 턴입니다. 카드 1장을 뽑았습니다.`
      : `${player.name}님의 턴이지만 뽑을 수 있는 카드가 없습니다.`,
  ];

  const recycled = recycleDiscardPileOnce(
    {
      ...game,
      publicDeck,
      privateDecks,
      discardPile,
      discardRecycleUsed,
      logs,
    },
    random,
  );
  publicDeck = recycled.publicDeck;
  privateDecks = recycled.privateDecks;
  discardPile = recycled.discardPile;
  discardRecycleUsed = recycled.discardRecycleUsed;
  logs = recycled.logs;

  if (!handHasCharacter(preparedPlayer.hand)) {
    const search = searchForChallengeCharacter({
      publicDeck,
      privateDeck: privateDecks[player.id],
      hand: preparedPlayer.hand,
      playerId: player.id,
      playerCount: game.players.length,
      randomValues: randomValues.slice(drawn.rollsUsed),
    });
    preparedPlayer = { ...preparedPlayer, hand: search.hand };
    publicDeck = search.publicDeck;
    privateDecks[player.id] = search.privateDeck;
    logs.push(`${player.name}님의 핸드에 캐릭터가 없어 카드 ${search.drawnCards.length}장을 추가로 뽑았습니다.`);
  }

  let players = game.players.map((entry, index) =>
    index === playerIndex ? preparedPlayer : entry,
  );

  const remainingDrawCards =
    publicDeck.length +
    Object.values(privateDecks).reduce(
      (total, cards) => total + cards.length,
      0,
    );
  if (remainingDrawCards === 0) {
    return {
      turnPlayerId: player.id,
      players,
      publicDeck,
      privateDecks,
      discardPile,
      discardRecycleUsed,
      logs: [...logs, "마지막 뽑기 카드가 소진되었습니다."],
      startedAt,
    };
  }

  if (!handHasCharacter(preparedPlayer.hand)) {
    const penalty = calculateFailedChallengePenalty(game.champion);
    players = applyLifeDamage(players, [{ playerId: player.id, amount: penalty }]);
    logs.push(
      `${player.name}님이 도전할 캐릭터를 찾지 못해 생명력 ${penalty}를 잃고 턴을 넘겼습니다.`,
    );
    const nextPlayerIndex = getNextActivePlayerIndex(
      players,
      playerIndex,
      eligiblePlayerIds,
    );
    if (nextPlayerIndex === null || attempts + 1 >= players.length) {
      throw new RangeError("도전할 캐릭터를 가진 다음 플레이어를 찾을 수 없습니다.");
    }
    return prepareChallengeTurn(
      {
        ...game,
        players,
        publicDeck,
        privateDecks,
        discardPile,
        discardRecycleUsed,
        logs,
      },
      nextPlayerIndex,
      startedAt,
      random,
      attempts + 1,
      eligiblePlayerIds,
    );
  }

  return {
    turnPlayerId: player.id,
    players,
    publicDeck,
    privateDecks,
    discardPile,
    discardRecycleUsed,
    logs: [...logs, `${player.name}님이 캐릭터 카드를 제출할 차례입니다.`],
    startedAt,
  };
}

function assertGameAction(game, playerId, expectedRevision, phase, actedAt) {
  if (game.phase !== phase) {
    throw new RangeError("현재 진행 단계에서는 이 행동을 할 수 없습니다.");
  }
  if (game.revision !== expectedRevision) {
    throw new RangeError("게임 상태가 바뀌었습니다. 최신 상태를 다시 확인해 주세요.");
  }
  if (
    game.turnPlayerId !== playerId &&
    phase !== "reaction-open" &&
    phase !== "joker-select"
  ) {
    throw new RangeError("현재 행동할 수 있는 플레이어가 아닙니다.");
  }
  if (game.phaseEndsAt != null && actedAt > game.phaseEndsAt) {
    throw new RangeError("행동 제한시간이 지났습니다.");
  }
}

function openReactionWindow(game, openedAt, blockedPlayerIds = []) {
  return {
    ...game,
    phase: "reaction-open",
    phaseStartedAt: openedAt,
    phaseEndsAt: openedAt + REACTION_WINDOW_DURATION_MS,
    reactionClaimedBy: null,
    reactionBlockedPlayerIds: [...blockedPlayerIds],
  };
}

function getActiveFieldBonuses(effectSlots) {
  return effectSlots.reduce(
    (bonuses, slot) => {
      const effect = slot.card?.runtimeEffect;
      if (
        slot.remainingFixedTurns > 0 &&
        effect?.kind === "field-stats"
      ) {
        bonuses.attack += effect.attack ?? 0;
        bonuses.maxHealth += effect.maxHealth ?? 0;
      }
      return bonuses;
    },
    { attack: 0, maxHealth: 0 },
  );
}

function addFieldHealthBonus(character, amount) {
  if (!character || amount === 0) {
    return character;
  }
  return {
    ...character,
    maxHealth: character.maxHealth + amount,
    currentHealth: character.currentHealth + amount,
  };
}

function removeFieldHealthBonus(character, amount) {
  if (!character || amount === 0) {
    return character;
  }
  const baseMaxHealth = calculateEffectiveHealth(character.card.health);
  const maxHealth = Math.max(baseMaxHealth, character.maxHealth - amount);
  return {
    ...character,
    maxHealth,
    currentHealth: Math.min(character.currentHealth, maxHealth),
  };
}

function finishEffectTurns(game) {
  const expiredCards = [];
  let expiredHealthBonus = 0;
  const effectSlots = game.effectSlots.map((slot) => {
    if (!slot.card || slot.remainingFixedTurns <= 0) {
      return { card: null, remainingFixedTurns: 0 };
    }
    const remainingFixedTurns = slot.remainingFixedTurns - 1;
    if (remainingFixedTurns > 0) {
      return { ...slot, remainingFixedTurns };
    }
    expiredCards.push(slot.card);
    if (slot.card.runtimeEffect?.kind === "field-stats") {
      expiredHealthBonus += slot.card.runtimeEffect.maxHealth ?? 0;
    }
    return { card: null, remainingFixedTurns: 0 };
  });

  return {
    ...game,
    effectSlots,
    champion: removeFieldHealthBonus(game.champion, expiredHealthBonus),
    challenger: removeFieldHealthBonus(game.challenger, expiredHealthBonus),
    discardPile: [...game.discardPile, ...expiredCards],
    logs:
      expiredCards.length > 0
        ? [
            ...game.logs,
            `${expiredCards.map((card) => card.name).join(", ")}의 고정턴이 끝나 버린 카드 더미로 이동했습니다.`,
          ]
        : game.logs,
  };
}

function finishHandLimit(game, random) {
  const playerIndex = game.players.findIndex(
    (player) => player.id === game.turnPlayerId,
  );
  if (playerIndex < 0 || game.players[playerIndex].hand.length <= 8) {
    return game;
  }
  const result = autoDiscardToHandLimit({
    hand: game.players[playerIndex].hand,
    discardPile: game.discardPile,
    randomValues: createRandomValues(random),
  });
  return {
    ...game,
    players: game.players.map((player, index) =>
      index === playerIndex ? { ...player, hand: result.hand } : player,
    ),
    discardPile: result.discardPile,
    logs: [
      ...game.logs,
      `${game.players[playerIndex].name}님이 핸드 상한을 초과해 ${result.discardedCards.length}장을 자동으로 버렸습니다.`,
    ],
  };
}

function hasAvailableEffectSlot(effectSlots) {
  return effectSlots.some(
    (slot) => slot.card === null || slot.remainingFixedTurns === 0,
  );
}

export function submitTurnCharacter({
  game,
  playerId,
  cardInstanceId,
  expectedRevision,
  actedAt = Date.now(),
}) {
  assertGameAction(game, playerId, expectedRevision, "character-submit", actedAt);
  const playerIndex = game.players.findIndex((player) => player.id === playerId);
  if (playerIndex < 0) {
    throw new RangeError("게임 참가자를 찾을 수 없습니다.");
  }
  const played = playCharacterFromHand({
    hand: game.players[playerIndex].hand,
    instanceId: cardInstanceId,
    playerId,
  });
  const players = game.players.map((player, index) =>
    index === playerIndex ? { ...player, hand: played.hand } : player,
  );
  const fieldBonuses = getActiveFieldBonuses(game.effectSlots);

  const nextGame = {
    ...game,
    revision: game.revision + 1,
    phase: "effect-submit",
    players,
    challenger: addFieldHealthBonus(
      played.character,
      fieldBonuses.maxHealth,
    ),
    logs: [
      ...game.logs,
      `${game.players[playerIndex].name}님이 ${played.character.card.name}을(를) 도전자로 냈습니다.`,
    ],
  };

  if (!hasAvailableEffectSlot(game.effectSlots)) {
    return openReactionWindow(
      {
        ...nextGame,
        logs: [
          ...nextGame.logs,
          "효과 카드 슬롯이 모두 잠겨 있어 제출 단계를 자동으로 건너뜁니다.",
          "조커 카드 사용 여부를 확인합니다.",
        ],
      },
      actedAt,
    );
  }

  return {
    ...nextGame,
    logs: [
      ...nextGame.logs,
      "효과 카드는 1장까지 제출하거나 건너뛸 수 있습니다.",
    ],
  };
}

export function submitVacantChampion({
  game,
  playerId,
  cardInstanceId,
  expectedRevision,
  actedAt = Date.now(),
}) {
  assertGameAction(game, playerId, expectedRevision, "vacant-submit", actedAt);
  const playerIndex = game.players.findIndex((player) => player.id === playerId);
  if (playerIndex < 0) {
    throw new RangeError("게임 참가자를 찾을 수 없습니다.");
  }
  const ascended = ascendWithoutBattle({
    champion: null,
    hand: game.players[playerIndex].hand,
    instanceId: cardInstanceId,
    playerId,
  });
  const fieldBonuses = getActiveFieldBonuses(game.effectSlots);
  const champion = addFieldHealthBonus(
    ascended.champion,
    fieldBonuses.maxHealth,
  );
  return {
    ...game,
    revision: game.revision + 1,
    phase: "battle-result",
    phaseStartedAt: actedAt,
    phaseEndsAt: actedAt + BATTLE_RESULT_DURATION_MS,
    players: game.players.map((player, index) =>
      index === playerIndex ? { ...player, hand: ascended.hand } : player,
    ),
    champion,
    challenger: null,
    championWinStreak: 0,
    lastBattle: {
      outcome: "unopposed-ascension",
      rounds: 0,
      champion: null,
      challenger: fieldSnapshot(
        champion,
        champion.card.attack + fieldBonuses.attack,
        champion.currentHealth,
      ),
      feedback: {
        championDamage: 0,
        challengerDamage: 0,
        championRecovery: 0,
        challengerRecovery: 0,
      },
      lifeDamage: [],
      jokerEvents: [],
      activeEffectNames: game.effectSlots
        .filter((slot) => slot.card && slot.remainingFixedTurns > 0)
        .map((slot) => slot.card.name),
    },
    logs: [
      ...game.logs,
      `${game.players[playerIndex].name}님이 ${champion.card.name}을(를) 전투 없이 새 챔피언으로 냈습니다.`,
    ],
  };
}

export function endChampionMainTurn({
  game,
  playerId,
  expectedRevision,
  eligiblePlayerIds,
  actedAt = Date.now(),
  random = Math.random,
}) {
  assertGameAction(game, playerId, expectedRevision, "champion-main", actedAt);
  return prepareTurnAfterResult(
    finishHandLimit(finishEffectTurns({
      ...game,
      logs: [...game.logs, `${game.players.find((player) => player.id === playerId)?.name ?? "챔피언"}님이 전투 없이 턴을 종료했습니다.`],
    }), random),
    actedAt,
    random,
    eligiblePlayerIds,
  );
}

export function swapChampionOnTurn({
  game,
  playerId,
  cardInstanceId,
  expectedRevision,
  actedAt = Date.now(),
}) {
  assertGameAction(game, playerId, expectedRevision, "champion-main", actedAt);
  if (game.championSwapUsed) {
    throw new RangeError("캐릭터 교체는 한 턴에 한 번만 가능합니다.");
  }
  const playerIndex = game.players.findIndex((player) => player.id === playerId);
  if (playerIndex < 0) {
    throw new RangeError("게임 참가자를 찾을 수 없습니다.");
  }
  const fieldBonuses = getActiveFieldBonuses(game.effectSlots);
  const swapped = swapChampion({
    champion: removeFieldHealthBonus(game.champion, fieldBonuses.maxHealth),
    hand: game.players[playerIndex].hand,
    replacementInstanceId: cardInstanceId,
    playerId,
    isChampionTurn: true,
  });
  const champion = addFieldHealthBonus(swapped.champion, fieldBonuses.maxHealth);
  return {
    ...game,
    revision: game.revision + 1,
    champion,
    championWinStreak: swapped.championWinStreak,
    championSwapUsed: true,
    players: game.players.map((player, index) =>
      index === playerIndex ? { ...player, hand: swapped.hand } : player,
    ),
    logs: [
      ...game.logs,
      `${game.players[playerIndex].name}님이 챔피언을 ${champion.card.name}(으)로 교체했습니다.`,
    ],
  };
}

export function submitTurnEffect({
  game,
  playerId,
  cardInstanceId = null,
  expectedRevision,
  actedAt = Date.now(),
}) {
  assertGameAction(game, playerId, expectedRevision, "effect-submit", actedAt);
  const playerIndex = game.players.findIndex((player) => player.id === playerId);
  if (playerIndex < 0) {
    throw new RangeError("게임 참가자를 찾을 수 없습니다.");
  }

  if (!hasAvailableEffectSlot(game.effectSlots)) {
    return openReactionWindow(
      {
        ...game,
        revision: game.revision + 1,
        logs: [
          ...game.logs,
          "효과 카드 슬롯이 모두 잠겨 있어 제출 단계를 자동으로 건너뜁니다.",
          "조커 카드 사용 여부를 확인합니다.",
        ],
      },
      actedAt,
    );
  }

  let players = game.players;
  let effectSlots = game.effectSlots;
  let discardPile = game.discardPile;
  let champion = game.champion;
  let challenger = game.challenger;
  let actionLog = `${game.players[playerIndex].name}님이 효과 카드 제출을 건너뛰었습니다.`;

  if (cardInstanceId) {
    const cardIndex = game.players[playerIndex].hand.findIndex(
      (card) => card.instanceId === cardInstanceId,
    );
    const card = game.players[playerIndex].hand[cardIndex];
    if (!card) {
      throw new RangeError("핸드에서 제출할 효과 카드를 찾을 수 없습니다.");
    }
    if (card.type !== "effect") {
      throw new TypeError("효과 카드만 효과 슬롯에 제출할 수 있습니다.");
    }
    const slotIndex = effectSlots.findIndex(
      (slot) => slot.card === null || slot.remainingFixedTurns === 0,
    );
    if (slotIndex < 0) {
      throw new RangeError("현재 교체할 수 있는 효과 카드 슬롯이 없습니다.");
    }
    const placed = placeEffectCard({ slots: effectSlots, slotIndex, card });
    effectSlots = placed.slots;
    const healthBonus =
      card.runtimeEffect?.kind === "field-stats"
        ? (card.runtimeEffect.maxHealth ?? 0)
        : 0;
    champion = addFieldHealthBonus(champion, healthBonus);
    challenger = addFieldHealthBonus(challenger, healthBonus);
    if (placed.displacedCard) {
      discardPile = [...discardPile, placed.displacedCard];
    }
    players = game.players.map((player, index) =>
      index === playerIndex
        ? {
            ...player,
            hand: player.hand.filter((_, handIndex) => handIndex !== cardIndex),
          }
        : player,
    );
    actionLog = `${game.players[playerIndex].name}님이 효과 카드 ${card.name}을(를) 제출했습니다.`;
  }

  return openReactionWindow(
    {
      ...game,
      revision: game.revision + 1,
      players,
      effectSlots,
      discardPile,
      champion,
      challenger,
      logs: [...game.logs, actionLog, "조커 카드 사용 여부를 확인합니다."],
    },
    actedAt,
  );
}

export function claimReactionWindow({
  game,
  playerId,
  expectedRevision,
  actedAt = Date.now(),
}) {
  assertGameAction(game, playerId, expectedRevision, "reaction-open", actedAt);
  const player = game.players.find((entry) => entry.id === playerId);
  if (!player || player.eliminated) {
    throw new RangeError("조커를 사용할 수 있는 참가자가 아닙니다.");
  }
  if (game.reactionBlockedPlayerIds?.includes(playerId)) {
    throw new RangeError("이번 응답 단계에서는 다시 선점할 수 없습니다.");
  }
  if (!player.hand.some((card) => card.type === "joker")) {
    throw new RangeError("핸드에 사용할 조커 카드가 없습니다.");
  }

  return {
    ...game,
    revision: game.revision + 1,
    phase: "joker-select",
    phaseStartedAt: actedAt,
    phaseEndsAt: actedAt + JOKER_SELECTION_DURATION_MS,
    reactionClaimedBy: playerId,
    logs: [...game.logs, `${player.name}님이 조커 사용 기회를 선점했습니다.`],
  };
}

function getQueuedJokerTarget(card) {
  return card.name === "비상 보급" ? "selfLife" : "champion";
}

export function submitReactionJoker({
  game,
  playerId,
  cardInstanceId,
  expectedRevision,
  actedAt = Date.now(),
}) {
  assertGameAction(game, playerId, expectedRevision, "joker-select", actedAt);
  if (game.reactionClaimedBy !== playerId) {
    throw new RangeError("조커 사용 기회를 선점한 플레이어만 카드를 고를 수 있습니다.");
  }
  const playerIndex = game.players.findIndex((player) => player.id === playerId);
  if (playerIndex < 0) {
    throw new RangeError("게임 참가자를 찾을 수 없습니다.");
  }
  const selectedCard = game.players[playerIndex].hand.find(
    (card) => card.instanceId === cardInstanceId,
  );
  const used = consumeJokerCard({
    hand: game.players[playerIndex].hand,
    discardPile: game.discardPile,
    instanceId: cardInstanceId,
    target: getQueuedJokerTarget(selectedCard ?? {}),
  });
  const players = game.players.map((player, index) =>
    index === playerIndex ? { ...player, hand: used.hand } : player,
  );
  return {
    ...game,
    revision: game.revision + 1,
    phase: "joker-reveal",
    phaseStartedAt: actedAt,
    phaseEndsAt: null,
    players,
    jokerReveal: {
      card: used.usedCard,
      ownerId: playerId,
      target: used.target,
    },
    jokerConfirmations: [],
    logs: [
      ...game.logs,
      `${game.players[playerIndex].name}님이 조커 카드 ${used.usedCard.name}을(를) 공개했습니다.`,
      "플레이어 절반 이상이 능력을 확인할 때까지 조커를 공개합니다.",
    ],
  };
}

function completeJokerReveal(game, completedAt, additionalLogs = []) {
  const reveal = game.jokerReveal;
  if (!reveal) {
    return game;
  }
  return openReactionWindow(
    {
      ...game,
      revision: game.revision + 1,
      discardPile: [...game.discardPile, reveal.card],
      jokerStack: [
        ...(game.jokerStack ?? []),
        { card: reveal.card, ownerId: reveal.ownerId, target: reveal.target },
      ],
      jokerReveal: null,
      jokerConfirmations: [],
      logs: [
        ...game.logs,
        ...additionalLogs,
        `${reveal.card.name} 확인이 끝나 버린 카드 더미로 이동했습니다.`,
        "이 조커에 대응할 조커 카드가 있는지 다시 확인합니다.",
      ],
    },
    completedAt,
  );
}

function applyQueuedDefaultJokers(game) {
  let players = game.players;
  let champion = game.champion;
  let discardPile = game.discardPile;
  const events = [];
  const logs = [];
  let destroyedChampion = null;

  for (const entry of game.jokerStack ?? []) {
    const effect = entry.card.runtimeEffect;
    const owner = players.find((player) => player.id === entry.ownerId);
    if (effect?.kind === "heal-life") {
      const beforeLife = owner?.life ?? 0;
      const healedLife = Math.min(
        INITIAL_PLAYER_LIFE,
        beforeLife + effect.amount,
      );
      const recovered = Math.max(0, healedLife - beforeLife);
      players = players.map((player) =>
        player.id === entry.ownerId ? { ...player, life: healedLife } : player,
      );
      events.push({
        cardName: entry.card.name,
        kind: "life-recovery",
        playerId: entry.ownerId,
        amount: recovered,
      });
      logs.push(`${owner?.name ?? "플레이어"}님의 생명력이 ${recovered} 회복되었습니다.`);
      continue;
    }

    if (
      effect?.kind === "damage-character" &&
      effect.role === "champion"
    ) {
      const damage = champion
        ? Math.min(champion.currentHealth, effect.amount)
        : 0;
      if (champion) {
        const nextHealth = champion.currentHealth - damage;
        if (nextHealth <= 0) {
          destroyedChampion = champion;
          discardPile = [...discardPile, champion.card];
          champion = null;
        } else {
          champion = { ...champion, currentHealth: nextHealth };
        }
      }
      events.push({
        cardName: entry.card.name,
        kind: "character-damage",
        role: "champion",
        amount: damage,
      });
      logs.push(
        damage > 0
          ? `${entry.card.name} 효과로 챔피언이 피해 ${damage}를 받았습니다.`
          : `${entry.card.name} 효과는 적용할 챔피언이 없어 소멸했습니다.`,
      );
      continue;
    }

    logs.push(`${entry.card.name}은(는) 아직 실행 형식이 없어 효과 계산에서 제외했습니다.`);
  }

  return { players, champion, discardPile, events, logs, destroyedChampion };
}

function fieldSnapshot(character, appliedAttack, currentHealth) {
  if (!character) {
    return null;
  }
  return {
    ...character,
    currentHealth,
    appliedAttack,
  };
}

function resolveOnlineBattle(game, resolvedAt) {
  const jokerResult = applyQueuedDefaultJokers(game);
  const fieldBonuses = getActiveFieldBonuses(game.effectSlots);
  const activeEffectNames = game.effectSlots
    .filter((slot) => slot.card && slot.remainingFixedTurns > 0)
    .map((slot) => slot.card.name);
  const championBeforeJokers = game.champion;
  const challengerBefore = game.challenger;

  if (!jokerResult.champion && challengerBefore) {
    const jokerDamage = jokerResult.events
      .filter((event) => event.kind === "character-damage")
      .reduce((total, event) => total + event.amount, 0);
    return {
      ...game,
      revision: game.revision + 1,
      phase: "battle-result",
      phaseStartedAt: resolvedAt,
      phaseEndsAt: resolvedAt + BATTLE_RESULT_DURATION_MS,
      players: jokerResult.players,
      champion: challengerBefore,
      challenger: null,
      championWinStreak: 0,
      discardPile: jokerResult.discardPile,
      jokerStack: [],
      lastBattle: {
        outcome: "joker-destroyed-champion",
        rounds: 0,
        champion: fieldSnapshot(
          jokerResult.destroyedChampion ?? championBeforeJokers,
          (championBeforeJokers?.card.attack ?? 0) + fieldBonuses.attack,
          0,
        ),
        challenger: fieldSnapshot(
          challengerBefore,
          challengerBefore.card.attack + fieldBonuses.attack,
          challengerBefore.currentHealth,
        ),
        feedback: {
          championDamage: jokerDamage,
          challengerDamage: 0,
          championRecovery: 0,
          challengerRecovery: 0,
        },
        lifeDamage: [],
        jokerEvents: jokerResult.events,
        activeEffectNames,
      },
      logs: [
        ...game.logs,
        ...jokerResult.logs,
        "조커 효과로 기존 챔피언이 파괴되어 도전자가 전투 없이 새 챔피언이 되었습니다.",
      ],
    };
  }

  if (!jokerResult.champion || !challengerBefore) {
    return {
      ...game,
      revision: game.revision + 1,
      phase: "battle-result",
      phaseStartedAt: resolvedAt,
      phaseEndsAt: resolvedAt + BATTLE_RESULT_DURATION_MS,
      players: jokerResult.players,
      champion: jokerResult.champion,
      challenger: null,
      discardPile: jokerResult.discardPile,
      jokerStack: [],
      lastBattle: null,
      logs: [...game.logs, ...jokerResult.logs, "전투에 필요한 캐릭터가 없어 계산을 건너뛰었습니다."],
    };
  }

  const championAttack =
    jokerResult.champion.card.attack + fieldBonuses.attack;
  const challengerAttack = challengerBefore.card.attack + fieldBonuses.attack;
  const championBefore = jokerResult.champion;
  const jokerChampionDamage = jokerResult.events
    .filter(
      (event) =>
        event.kind === "character-damage" && event.role === "champion",
    )
    .reduce((total, event) => total + event.amount, 0);
  const fieldResult = resolveFieldBattle({
    champion: championBefore,
    challenger: challengerBefore,
    discardPile: jokerResult.discardPile,
    championAttack,
    challengerAttack,
  });
  const consequences = applyBattleConsequences({
    players: jokerResult.players,
    battle: fieldResult.battle,
    championWinStreak: game.championWinStreak,
  });
  const championDamage =
    jokerChampionDamage +
    Math.min(
      championBefore.currentHealth,
      challengerAttack * fieldResult.battle.rounds,
    );
  const challengerDamage = Math.min(
    challengerBefore.currentHealth,
    championAttack * fieldResult.battle.rounds,
  );
  const outcomeText = {
    "champion-wins": "챔피언이 승리해 자리를 지켰습니다.",
    "challenger-wins": "도전자가 승리해 새 챔피언이 되었습니다.",
    "double-ko": "두 캐릭터가 동시에 파괴되어 챔피언 자리가 비었습니다.",
  }[fieldResult.battle.outcome];
  const lifeDamageLogs = fieldResult.battle.lifeDamage.map((entry) => {
    const player = consequences.players.find((item) => item.id === entry.playerId);
    return `${player?.name ?? "플레이어"}님의 생명력이 ${entry.amount} 감소했습니다.`;
  });
  const splashLogs = consequences.splashDamage.map((entry) => {
    const player = consequences.players.find((item) => item.id === entry.playerId);
    return `왕관의 무게로 ${player?.name ?? "플레이어"}님의 생명력이 ${entry.amount} 감소했습니다.`;
  });

  return {
    ...game,
    revision: game.revision + 1,
    phase: "battle-result",
    phaseStartedAt: resolvedAt,
    phaseEndsAt: resolvedAt + BATTLE_RESULT_DURATION_MS,
    players: consequences.players,
    champion: fieldResult.champion,
    challenger: null,
    championWinStreak: consequences.championWinStreak,
    discardPile: fieldResult.discardPile,
    jokerStack: [],
    lastBattle: {
      outcome: fieldResult.battle.outcome,
      rounds: fieldResult.battle.rounds,
      champion: fieldSnapshot(
        championBefore,
        championAttack,
        fieldResult.battle.champion.finalHealth,
      ),
      challenger: fieldSnapshot(
        challengerBefore,
        challengerAttack,
        fieldResult.battle.challenger.finalHealth,
      ),
      feedback: {
        championDamage,
        challengerDamage,
        championRecovery: fieldResult.battle.champion.recoveredHealth,
        challengerRecovery: fieldResult.battle.challenger.recoveredHealth,
      },
      lifeDamage: [
        ...fieldResult.battle.lifeDamage,
        ...consequences.splashDamage,
      ],
      jokerEvents: jokerResult.events,
      activeEffectNames,
    },
    logs: [
      ...game.logs,
      ...jokerResult.logs,
      ...(activeEffectNames.length > 0
        ? [`필드 효과 적용: ${activeEffectNames.join(", ")}`]
        : []),
      `${fieldResult.battle.rounds}라운드 전투 결과: ${outcomeText}`,
      ...lifeDamageLogs,
      ...splashLogs,
    ],
  };
}

function getRemainingDrawCardCount(game) {
  return (
    game.publicDeck.length +
    Object.values(game.privateDecks).reduce(
      (total, cards) => total + cards.length,
      0,
    )
  );
}

function finishGameByLife(game, finishedAt, reason) {
  const candidates = game.players.filter((player) => !player.eliminated);
  const highestLife = Math.max(0, ...candidates.map((player) => player.life));
  const winnerPlayerIds = candidates
    .filter((player) => player.life === highestLife)
    .map((player) => player.id);
  const winnerNames = candidates
    .filter((player) => winnerPlayerIds.includes(player.id))
    .map((player) => player.name);

  return {
    ...game,
    revision: game.revision + 1,
    phase: "game-over",
    phaseStartedAt: finishedAt,
    phaseEndsAt: null,
    winnerPlayerId: winnerPlayerIds.length === 1 ? winnerPlayerIds[0] : null,
    winnerPlayerIds,
    lastBattle: null,
    logs: [
      ...game.logs,
      `${reason} ${winnerNames.join(", ")}님이 생명력 ${highestLife}로${winnerNames.length > 1 ? " 공동" : ""} 승리했습니다.`,
    ],
  };
}

function finishGameForLastConnectedPlayer(game, finishedAt, player) {
  return {
    ...game,
    revision: game.revision + 1,
    phase: "game-over",
    phaseStartedAt: finishedAt,
    phaseEndsAt: null,
    winnerPlayerId: player.id,
    winnerPlayerIds: [player.id],
    lastBattle: null,
    logs: [
      ...game.logs,
      `접속 중인 생존자가 ${player.name}님만 남아 승리했습니다.`,
    ],
  };
}

function prepareTurnAfterResult(
  game,
  startedAt,
  random,
  eligiblePlayerIds = null,
) {
  const survivingPlayers = game.players.filter((player) => !player.eliminated);
  if (survivingPlayers.length <= 1) {
    return finishGameByLife(game, startedAt, "마지막 생존자 판정으로");
  }
  game = recycleDiscardPileOnce(game, random);
  if (getRemainingDrawCardCount(game) === 0) {
    return finishGameByLife(game, startedAt, "남은 뽑기 카드가 없어");
  }
  const currentIndex = game.players.findIndex(
    (player) => player.id === game.turnPlayerId,
  );
  const nextPlayerIndex = getNextActivePlayerIndex(
    game.players,
    currentIndex < 0 ? 0 : currentIndex,
    eligiblePlayerIds,
  );
  if (nextPlayerIndex === null) {
    return {
      ...game,
      revision: game.revision + 1,
      phase: "game-over",
      phaseStartedAt: startedAt,
      phaseEndsAt: null,
      logs: [...game.logs, "생존한 다음 플레이어가 없어 게임을 종료합니다."],
    };
  }

  const nextPlayer = game.players[nextPlayerIndex];
  if (game.champion?.ownerId === nextPlayer.id) {
    const randomValues = createRandomValues(random);
    const playerPrivateDeck = game.privateDecks[nextPlayer.id] ?? [];
    const canDraw = game.publicDeck.length + playerPrivateDeck.length > 0;
    const drawn = canDraw ? drawOneCard({
      publicDeck: game.publicDeck,
      privateDeck: playerPrivateDeck,
      hand: nextPlayer.hand,
      playerId: nextPlayer.id,
      playerCount: game.players.length,
      randomValues,
    }) : {
      publicDeck: game.publicDeck,
      privateDeck: playerPrivateDeck,
      hand: nextPlayer.hand,
    };
    let nextGame = {
      ...game,
      revision: game.revision + 1,
      phase: "champion-main",
      phaseStartedAt: startedAt,
      phaseEndsAt: startedAt + TURN_DURATION_MS,
      turnPlayerId: nextPlayer.id,
      championSwapUsed: false,
      players: game.players.map((player, index) =>
        index === nextPlayerIndex ? { ...player, hand: drawn.hand } : player,
      ),
      publicDeck: drawn.publicDeck,
      privateDecks: {
        ...game.privateDecks,
        [nextPlayer.id]: drawn.privateDeck,
      },
      lastBattle: null,
      logs: [
        ...game.logs,
        canDraw
          ? `${nextPlayer.name}님의 챔피언 턴입니다. 카드 1장을 뽑았습니다.`
          : `${nextPlayer.name}님의 챔피언 턴이지만 뽑을 수 있는 카드가 없습니다.`,
      ],
    };
    nextGame = recycleDiscardPileOnce(nextGame, random);
    return getRemainingDrawCardCount(nextGame) === 0
      ? finishGameByLife(nextGame, startedAt, "마지막 뽑기 카드가 소진되어")
      : nextGame;
  }

  const prepared = prepareChallengeTurn(
    { ...game, lastBattle: null },
    nextPlayerIndex,
    startedAt,
    random,
    0,
    eligiblePlayerIds,
  );
  const nextGame = {
    ...game,
    revision: game.revision + 1,
    phase: game.champion ? "character-submit" : "vacant-submit",
    phaseStartedAt: startedAt,
    phaseEndsAt: startedAt + TURN_DURATION_MS,
    turnPlayerId: prepared.turnPlayerId,
    players: prepared.players,
    publicDeck: prepared.publicDeck,
    privateDecks: prepared.privateDecks,
    discardPile: prepared.discardPile,
    discardRecycleUsed: prepared.discardRecycleUsed,
    lastBattle: null,
    logs: prepared.logs,
  };
  const recycledNextGame = recycleDiscardPileOnce(nextGame, random);
  return getRemainingDrawCardCount(recycledNextGame) === 0
    ? finishGameByLife(recycledNextGame, startedAt, "마지막 뽑기 카드가 소진되어")
    : recycledNextGame;
}

export function confirmJokerReveal({
  game,
  playerId,
  cardInstanceId,
  expectedRevision,
  eligiblePlayerIds,
  actedAt = Date.now(),
}) {
  if (game.phase !== "joker-reveal" || !game.jokerReveal) {
    throw new RangeError("현재 확인할 조커 카드가 없습니다.");
  }
  if (game.jokerReveal.card.instanceId !== cardInstanceId) {
    throw new RangeError("공개 중인 조커 카드가 바뀌었습니다.");
  }
  if (!Number.isInteger(expectedRevision) || expectedRevision > game.revision) {
    throw new RangeError("게임 상태가 바뀌었습니다. 최신 상태를 다시 확인해 주세요.");
  }

  const eligibleSet = new Set(eligiblePlayerIds ?? []);
  const eligiblePlayers = game.players.filter(
    (player) => !player.eliminated && eligibleSet.has(player.id),
  );
  if (!eligiblePlayers.some((player) => player.id === playerId)) {
    throw new RangeError("현재 접속 중인 생존 플레이어만 확인할 수 있습니다.");
  }
  if (game.jokerConfirmations?.includes(playerId)) {
    throw new RangeError("이미 이 조커 카드를 확인했습니다.");
  }

  const player = game.players.find((entry) => entry.id === playerId);
  const confirmations = [...(game.jokerConfirmations ?? []), playerId];
  const requiredConfirmations = Math.max(1, Math.round(eligiblePlayers.length / 2));
  const confirmationLog = `${player?.name ?? "플레이어"}님이 조커 능력을 확인했습니다. (${confirmations.length}/${requiredConfirmations})`;

  if (confirmations.length < requiredConfirmations) {
    return {
      ...game,
      revision: game.revision + 1,
      jokerConfirmations: confirmations,
      logs: [...game.logs, confirmationLog],
    };
  }

  return completeJokerReveal(
    {
      ...game,
      jokerConfirmations: confirmations,
    },
    actedAt,
    [confirmationLog],
  );
}

export function advanceOnlineGame({
  game,
  now = Date.now(),
  eligiblePlayerIds,
  random = Math.random,
}) {
  if (!game || game.phase === "game-over") {
    return game;
  }

  const connectedPlayerIds =
    eligiblePlayerIds ?? game.players.map((player) => player.id);
  const connectedSet = new Set(connectedPlayerIds);
  const survivingPlayers = game.players.filter((player) => !player.eliminated);
  if (survivingPlayers.length <= 1 && game.phase !== "battle-result") {
    return finishGameByLife(game, now, "마지막 생존자 판정으로");
  }

  const connectedSurvivors = survivingPlayers.filter((player) =>
    connectedSet.has(player.id),
  );
  if (connectedSurvivors.length === 1 && game.phase !== "battle-result") {
    return finishGameForLastConnectedPlayer(game, now, connectedSurvivors[0]);
  }

  game = recycleDiscardPileOnce(game, random);
  if (getRemainingDrawCardCount(game) === 0 && game.phase !== "battle-result") {
    return finishGameByLife(game, now, "남은 뽑기 카드가 없어");
  }

  if (game?.phase === "joker-reveal" && game.jokerReveal) {
    const eligiblePlayers = game.players.filter(
      (player) => !player.eliminated && connectedSet.has(player.id),
    );
    const requiredConfirmations = Math.max(
      1,
      Math.round(eligiblePlayers.length / 2),
    );
    const confirmationCount = (game.jokerConfirmations ?? []).filter((playerId) =>
      connectedSet.has(playerId),
    ).length;
    if (eligiblePlayers.length > 0 && confirmationCount >= requiredConfirmations) {
      return completeJokerReveal(game, now, [
        "접속 인원 변경으로 조커 확인 기준을 충족했습니다.",
      ]);
    }
    return game;
  }

  if (
    game?.phase === "joker-select" &&
    !connectedSet.has(game.reactionClaimedBy)
  ) {
    return openReactionWindow(
      {
        ...game,
        revision: game.revision + 1,
        logs: [...game.logs, "조커 선점자의 연결이 끊겨 응답 창을 다시 엽니다."],
      },
      now,
      game.reactionBlockedPlayerIds,
    );
  }

  if (
    ["opening", "character-submit", "vacant-submit", "champion-main"].includes(
      game?.phase,
    ) &&
    !connectedSet.has(game.turnPlayerId)
  ) {
    return prepareTurnAfterResult(
      {
        ...game,
        logs: [...game.logs, "연결이 끊긴 플레이어의 턴을 건너뜁니다."],
      },
      now,
      random,
      connectedPlayerIds,
    );
  }

  if (
    game?.phase === "effect-submit" &&
    !connectedSet.has(game.turnPlayerId)
  ) {
    return submitTurnEffect({
      game,
      playerId: game.turnPlayerId,
      expectedRevision: game.revision,
      actedAt: now,
    });
  }

  if (!game?.phaseEndsAt || now < game.phaseEndsAt) {
    return game;
  }

  if (game.phase === "character-submit") {
    const player = game.players.find((entry) => entry.id === game.turnPlayerId);
    const character = player?.hand.find((card) => card.type === "character");
    if (!player || !character) {
      return game;
    }
    return submitTurnCharacter({
      game,
      playerId: player.id,
      cardInstanceId: character.instanceId,
      expectedRevision: game.revision,
      actedAt: game.phaseEndsAt,
    });
  }

  if (game.phase === "vacant-submit") {
    const player = game.players.find((entry) => entry.id === game.turnPlayerId);
    const character = player?.hand.find((card) => card.type === "character");
    if (!player || !character) {
      return game;
    }
    return submitVacantChampion({
      game,
      playerId: player.id,
      cardInstanceId: character.instanceId,
      expectedRevision: game.revision,
      actedAt: game.phaseEndsAt,
    });
  }

  if (game.phase === "effect-submit") {
    return submitTurnEffect({
      game,
      playerId: game.turnPlayerId,
      expectedRevision: game.revision,
      actedAt: game.phaseEndsAt,
    });
  }

  if (game.phase === "reaction-open") {
    return resolveOnlineBattle(game, now);
  }

  if (game.phase === "battle-result") {
    return prepareTurnAfterResult(
      finishHandLimit(finishEffectTurns(game), random),
      now,
      random,
      connectedPlayerIds,
    );
  }

  if (game.phase === "champion-main") {
    return endChampionMainTurn({
      game,
      playerId: game.turnPlayerId,
      expectedRevision: game.revision,
      actedAt: game.phaseEndsAt,
      random,
      eligiblePlayerIds: connectedPlayerIds,
    });
  }

  if (game.phase === "joker-select") {
    const claimantId = game.reactionClaimedBy;
    const claimant = game.players.find((player) => player.id === claimantId);
    return openReactionWindow(
      {
        ...game,
        revision: game.revision + 1,
        logs: [
          ...game.logs,
          `${claimant?.name ?? "선점자"}님이 제한시간 안에 조커를 고르지 않아 이번 연쇄에서 패스했습니다.`,
        ],
      },
      now,
      [...new Set([...(game.reactionBlockedPlayerIds ?? []), claimantId].filter(Boolean))],
    );
  }

  return game;
}

export function createOnlineGameView(game, viewerId, connectedPlayerIds) {
  if (!game || typeof game !== "object") {
    return null;
  }

  const viewer = game.players.find((player) => player.id === viewerId);
  const privateDeck = game.privateDecks[viewerId] ?? [];
  const connectedPlayers = new Set(
    connectedPlayerIds ?? game.players.map((player) => player.id),
  );
  const fieldBonuses = getActiveFieldBonuses(game.effectSlots);
  const fieldCharacterForPlayer = (character) => {
    if (!character) {
      return null;
    }

    return {
      card: {
        ...cardForPlayer(character.card),
        attack: character.card.attack + fieldBonuses.attack,
      },
      ownerId: character.ownerId,
      maxHealth: character.maxHealth,
      currentHealth: character.currentHealth,
    };
  };
  const battleCharacterForPlayer = (character) => {
    if (!character) {
      return null;
    }
    return {
      card: {
        ...cardForPlayer(character.card),
        attack: character.appliedAttack,
      },
      ownerId: character.ownerId,
      maxHealth: character.maxHealth,
      currentHealth: character.currentHealth,
    };
  };

  return {
    revision: game.revision,
    startedAt: game.startedAt,
    phase: game.phase,
    phaseStartedAt: game.phaseStartedAt ?? null,
    phaseEndsAt: game.phaseEndsAt ?? null,
    timing: {
      turnDurationMs: TURN_DURATION_MS,
      reactionWindowDurationMs: REACTION_WINDOW_DURATION_MS,
      jokerSelectionDurationMs: JOKER_SELECTION_DURATION_MS,
      battleResultDurationMs: BATTLE_RESULT_DURATION_MS,
    },
    turnPlayerId: game.turnPlayerId,
    players: game.players.map((player) => ({
      id: player.id,
      name: player.name,
      seat: player.seat,
      turnOrder: player.turnOrder,
      life: player.life,
      eliminated: player.eliminated,
      handCount: player.hand.length,
      connected: connectedPlayers.has(player.id),
    })),
    yourHand: (viewer?.hand ?? []).map(cardForPlayer),
    drawPileCount: game.publicDeck.length + privateDeck.length,
    discardPileCount: game.discardPile.length,
    discardRecycleUsed: game.discardRecycleUsed ?? false,
    effectSlots: game.effectSlots.map((slot) => ({
      card: slot.card ? cardForPlayer(slot.card) : null,
      remainingFixedTurns: slot.remainingFixedTurns,
    })),
    champion: fieldCharacterForPlayer(game.champion),
    championWinStreak: game.championWinStreak,
    championSwapUsed: Boolean(game.championSwapUsed),
    challenger: fieldCharacterForPlayer(game.challenger),
    reactionClaimedBy: game.reactionClaimedBy ?? null,
    reactionBlockedPlayerIds: [...(game.reactionBlockedPlayerIds ?? [])],
    jokerStack: (game.jokerStack ?? []).map((entry) => ({
      card: cardForPlayer(entry.card),
      ownerId: entry.ownerId,
    })),
    jokerReveal: game.jokerReveal
      ? {
          card: cardForPlayer(game.jokerReveal.card),
          ownerId: game.jokerReveal.ownerId,
        }
      : null,
    jokerConfirmations: [...(game.jokerConfirmations ?? [])],
    jokerConfirmationRequired: Math.max(
      1,
      Math.round(
        game.players.filter(
          (player) => !player.eliminated && connectedPlayers.has(player.id),
        ).length / 2,
      ),
    ),
    lastBattle: game.lastBattle
      ? {
          ...game.lastBattle,
          champion: battleCharacterForPlayer(game.lastBattle.champion),
          challenger: battleCharacterForPlayer(game.lastBattle.challenger),
          jokerEvents: [...game.lastBattle.jokerEvents],
          activeEffectNames: [...game.lastBattle.activeEffectNames],
          lifeDamage: [...game.lastBattle.lifeDamage],
        }
      : null,
    winnerPlayerId: game.winnerPlayerId ?? null,
    winnerPlayerIds: [...(game.winnerPlayerIds ?? [])],
    logs: [...game.logs],
  };
}
