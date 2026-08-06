import {
  INITIAL_PLAYER_LIFE,
  calculateCrownWeightSplash,
  calculateEffectiveHealth,
  calculatePrivateDrawProbability,
  resolveBattle,
} from "./core.mjs";

export const INITIAL_HAND_SIZE = 4;
export const HAND_LIMIT = 8;
export const EFFECT_SLOT_COUNT = 2;

function assertArray(value, name) {
  if (!Array.isArray(value)) {
    throw new TypeError(`${name}은(는) 배열이어야 합니다.`);
  }
}

function assertCardId(card) {
  if (!card || typeof card !== "object" || typeof card.id !== "string") {
    throw new TypeError("모든 설계 카드에는 문자열 id가 필요합니다.");
  }
}

function countCards(cards, predicate) {
  return cards.filter(predicate).length;
}

function isPoolCard(card, pool, type, grade) {
  return (
    card.pool === pool &&
    card.type === type &&
    (grade === undefined || card.grade === grade)
  );
}

export function validateDesignedDeck(cards) {
  assertArray(cards, "설계 카드 목록");
  const reasons = [];

  for (const card of cards) {
    assertCardId(card);
  }

  if (new Set(cards.map((card) => card.id)).size !== cards.length) {
    reasons.push("설계 카드 id는 서로 달라야 합니다.");
  }
  if (cards.length !== 7) {
    reasons.push("한 덱에는 설계 카드가 정확히 7장 있어야 합니다.");
  }

  const requirements = [
    ["공용 3성 캐릭터", (card) => isPoolCard(card, "public", "character", 3)],
    ["공용 4성 캐릭터", (card) => isPoolCard(card, "public", "character", 4)],
    ["공용 3성 효과", (card) => isPoolCard(card, "public", "effect", 3)],
    ["공용 조커", (card) => isPoolCard(card, "public", "joker")],
    ["개인 6성", (card) => card.pool === "private" && card.grade === 6],
    ["개인 5성", (card) => card.pool === "private" && card.grade === 5],
    ["개인 조커", (card) => isPoolCard(card, "private", "joker")],
  ];

  for (const [label, predicate] of requirements) {
    if (countCards(cards, predicate) !== 1) {
      reasons.push(`${label} 설계 카드는 정확히 1장이어야 합니다.`);
    }
  }

  const privateSixStar = cards.find(
    (card) => card.pool === "private" && card.grade === 6,
  );
  const privateFiveStar = cards.find(
    (card) => card.pool === "private" && card.grade === 5,
  );
  const highGradeTypes = [privateSixStar?.type, privateFiveStar?.type];
  if (
    !highGradeTypes.every((type) => ["character", "effect"].includes(type)) ||
    new Set(highGradeTypes).size !== 2
  ) {
    reasons.push("개인 5성과 6성은 캐릭터·효과를 서로 반대 종류로 골라야 합니다.");
  }

  return {
    valid: reasons.length === 0,
    reasons,
  };
}

function getCopyCount(card) {
  if (card.pool === "public") {
    if (card.type === "character" && card.grade === 4) {
      return 1;
    }
    return 2;
  }

  if (card.grade === 6) {
    return 1;
  }
  return 2;
}

export function expandDesignedDeck({ playerId, cards }) {
  if (typeof playerId !== "string" || playerId.length === 0) {
    throw new TypeError("플레이어 ID가 필요합니다.");
  }

  const validation = validateDesignedDeck(cards);
  if (!validation.valid) {
    throw new RangeError(validation.reasons.join(" "));
  }

  const instances = cards.flatMap((card) =>
    Array.from({ length: getCopyCount(card) }, (_, index) => ({
      ...card,
      instanceId: `${playerId}:${card.id}:${index + 1}`,
      templateId: card.id,
      designedBy: playerId,
      ownerId: card.pool === "private" ? playerId : null,
    })),
  );

  return {
    publicCards: instances.filter((card) => card.pool === "public"),
    privateCards: instances.filter((card) => card.pool === "private"),
  };
}

export function buildGamePools(playerDecks) {
  assertArray(playerDecks, "플레이어 덱 목록");
  const publicDeck = [];
  const privateDecks = {};

  for (const playerDeck of playerDecks) {
    const expanded = expandDesignedDeck(playerDeck);
    publicDeck.push(...expanded.publicCards);
    privateDecks[playerDeck.playerId] = expanded.privateCards;
  }

  return { publicDeck, privateDecks };
}

export function consumeDesignatedEvolutionTarget({
  publicDeck,
  privateDecks,
  targetInstanceId,
}) {
  assertArray(publicDeck, "공용 더미");
  if (!privateDecks || typeof privateDecks !== "object" || Array.isArray(privateDecks)) {
    throw new TypeError("개인 더미 목록은 플레이어별 객체여야 합니다.");
  }
  if (typeof targetInstanceId !== "string" || targetInstanceId.length === 0) {
    throw new TypeError("지정 진화 대상 카드 ID가 필요합니다.");
  }

  const publicIndex = publicDeck.findIndex(
    (card) => card.instanceId === targetInstanceId,
  );
  if (publicIndex >= 0) {
    return {
      publicDeck: publicDeck.filter((_, index) => index !== publicIndex),
      privateDecks: Object.fromEntries(
        Object.entries(privateDecks).map(([playerId, cards]) => {
          assertArray(cards, `${playerId} 개인 더미`);
          return [playerId, [...cards]];
        }),
      ),
      consumedCard: publicDeck[publicIndex],
      sourcePool: "public",
      sourcePlayerId: null,
    };
  }

  for (const [playerId, cards] of Object.entries(privateDecks)) {
    assertArray(cards, `${playerId} 개인 더미`);
    const privateIndex = cards.findIndex(
      (card) => card.instanceId === targetInstanceId,
    );
    if (privateIndex >= 0) {
      return {
        publicDeck: [...publicDeck],
        privateDecks: Object.fromEntries(
          Object.entries(privateDecks).map(([entryPlayerId, entryCards]) => {
            assertArray(entryCards, `${entryPlayerId} 개인 더미`);
            return [
              entryPlayerId,
              entryPlayerId === playerId
                ? entryCards.filter((_, index) => index !== privateIndex)
                : [...entryCards],
            ];
          }),
        ),
        consumedCard: cards[privateIndex],
        sourcePool: "private",
        sourcePlayerId: playerId,
      };
    }
  }

  throw new RangeError("지정 진화 대상 카드를 뽑기 더미에서 찾을 수 없습니다.");
}

function readRandomValue(randomValues, index) {
  const value = randomValues[index];
  if (!Number.isFinite(value) || value < 0 || value >= 1) {
    throw new RangeError(
      "드로우 선택값은 매 시도마다 0 이상 1 미만의 숫자로 제공해야 합니다.",
    );
  }
  return value;
}

function handHasSixStar(hand) {
  return hand.some((card) => card.grade === 6);
}

function canEnterHand(card, hand) {
  return card.grade !== 6 || !handHasSixStar(hand);
}

export function drawOneCard({
  publicDeck,
  privateDeck,
  hand,
  playerId,
  playerCount,
  randomValues,
}) {
  assertArray(publicDeck, "공용 더미");
  assertArray(privateDeck, "개인 더미");
  assertArray(hand, "핸드");
  assertArray(randomValues, "드로우 선택값");

  const nextPublicDeck = [...publicDeck];
  const nextPrivateDeck = [...privateDeck];
  const nextHand = [...hand];
  let rollsUsed = 0;
  let returnedSixStarCount = 0;

  while (nextPublicDeck.length > 0 || nextPrivateDeck.length > 0) {
    let sourcePool;
    if (nextPrivateDeck.length === 0) {
      sourcePool = "public";
    } else if (nextPublicDeck.length === 0) {
      sourcePool = "private";
    } else {
      const privateProbability =
        calculatePrivateDrawProbability({
          remainingPrivateCards: nextPrivateDeck.length,
          remainingPublicCards: nextPublicDeck.length,
          playerCount,
        }) / 100;
      const roll = readRandomValue(randomValues, rollsUsed);
      rollsUsed += 1;
      sourcePool = roll < privateProbability ? "private" : "public";
    }

    const sourceDeck =
      sourcePool === "private" ? nextPrivateDeck : nextPublicDeck;
    const drawnCard = sourceDeck.shift();

    if (!canEnterHand(drawnCard, nextHand)) {
      sourceDeck.push(drawnCard);
      returnedSixStarCount += 1;

      const hasEligibleCard = [...nextPublicDeck, ...nextPrivateDeck].some(
        (card) => canEnterHand(card, nextHand),
      );
      if (!hasEligibleCard) {
        throw new RangeError(
          "6성 핸드 제한을 피해서 다시 뽑을 카드가 없습니다.",
        );
      }
      continue;
    }

    const ownedCard = {
      ...drawnCard,
      ownerId:
        sourcePool === "public"
          ? playerId
          : (drawnCard.ownerId ?? playerId),
    };
    nextHand.push(ownedCard);

    return {
      publicDeck: nextPublicDeck,
      privateDeck: nextPrivateDeck,
      hand: nextHand,
      drawnCard: ownedCard,
      sourcePool,
      rollsUsed,
      returnedSixStarCount,
    };
  }

  throw new RangeError("남은 카드가 없어 드로우할 수 없습니다.");
}

export function drawCards({ count, randomValues, ...state }) {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError("드로우 장수는 0 이상의 정수여야 합니다.");
  }
  assertArray(randomValues, "드로우 선택값");

  let nextState = { ...state };
  let rollsUsed = 0;
  const drawnCards = [];

  for (let index = 0; index < count; index += 1) {
    const result = drawOneCard({
      ...nextState,
      randomValues: randomValues.slice(rollsUsed),
    });
    rollsUsed += result.rollsUsed;
    drawnCards.push(result.drawnCard);
    nextState = {
      publicDeck: result.publicDeck,
      privateDeck: result.privateDeck,
      hand: result.hand,
      playerId: state.playerId,
      playerCount: state.playerCount,
    };
  }

  return {
    ...nextState,
    drawnCards,
    rollsUsed,
  };
}

export function initializePlayers(playerIds) {
  assertArray(playerIds, "플레이어 ID 목록");
  if (playerIds.length < 3 || playerIds.length > 10) {
    throw new RangeError("게임 참가자는 3~10명이어야 합니다.");
  }
  if (
    playerIds.some((id) => typeof id !== "string" || id.length === 0) ||
    new Set(playerIds).size !== playerIds.length
  ) {
    throw new TypeError("플레이어 ID는 비어 있지 않고 서로 달라야 합니다.");
  }

  return playerIds.map((id, turnOrder) => ({
    id,
    turnOrder,
    life: INITIAL_PLAYER_LIFE,
    eliminated: false,
    hand: [],
    discardPile: [],
  }));
}

export function initializeHands({
  players,
  publicDeck,
  privateDecks,
  randomValues,
}) {
  assertArray(players, "플레이어 목록");
  assertArray(publicDeck, "공용 더미");
  assertArray(randomValues, "드로우 선택값");

  let nextPublicDeck = [...publicDeck];
  let rollsUsed = 0;
  const nextPrivateDecks = Object.fromEntries(
    Object.entries(privateDecks).map(([id, cards]) => [id, [...cards]]),
  );
  const nextPlayers = [];

  for (const player of players) {
    const result = drawCards({
      count: INITIAL_HAND_SIZE,
      publicDeck: nextPublicDeck,
      privateDeck: nextPrivateDecks[player.id] ?? [],
      hand: player.hand,
      playerId: player.id,
      playerCount: players.length,
      randomValues: randomValues.slice(rollsUsed),
    });
    rollsUsed += result.rollsUsed;
    nextPublicDeck = result.publicDeck;
    nextPrivateDecks[player.id] = result.privateDeck;
    nextPlayers.push({ ...player, hand: result.hand });
  }

  return {
    players: nextPlayers,
    publicDeck: nextPublicDeck,
    privateDecks: nextPrivateDecks,
    rollsUsed,
  };
}

export function getTurnSequence({ currentPlayerId, championOwnerId }) {
  if (typeof currentPlayerId !== "string" || currentPlayerId.length === 0) {
    throw new TypeError("현재 플레이어 ID가 필요합니다.");
  }

  const actionPhase =
    championOwnerId === null
      ? "unopposed-ascension"
      : championOwnerId === currentPlayerId
        ? null
        : "challenge";

  return ["draw", "main", ...(actionPhase ? [actionPhase] : []), "end"];
}

export function searchForChallengeCharacter({ randomValues, ...state }) {
  if (handHasCharacter(state.hand)) {
    return {
      ...state,
      drawnCards: [],
      rollsUsed: 0,
      searchPerformed: false,
      canChallenge: true,
    };
  }

  const result = drawCards({
    ...state,
    count: Math.min(2, state.publicDeck.length + state.privateDeck.length),
    randomValues,
  });

  return {
    ...result,
    searchPerformed: true,
    canChallenge: handHasCharacter(result.hand),
  };
}

export function getRequiredDiscardCount(hand) {
  assertArray(hand, "핸드");
  return Math.max(0, hand.length - HAND_LIMIT);
}

export function discardToHandLimit({ hand, discardPile, cardIds }) {
  assertArray(hand, "핸드");
  assertArray(discardPile, "버린 카드 더미");
  assertArray(cardIds, "버릴 카드 ID 목록");

  const requiredCount = getRequiredDiscardCount(hand);
  if (cardIds.length !== requiredCount || new Set(cardIds).size !== cardIds.length) {
    throw new RangeError(`핸드에서 정확히 ${requiredCount}장을 버려야 합니다.`);
  }

  const discardSet = new Set(cardIds);
  const discardedCards = hand.filter((card) => discardSet.has(card.instanceId));
  if (discardedCards.length !== requiredCount) {
    throw new RangeError("핸드에 없는 카드는 버릴 수 없습니다.");
  }

  return {
    hand: hand.filter((card) => !discardSet.has(card.instanceId)),
    discardPile: [...discardPile, ...discardedCards],
    discardedCards,
  };
}

export function autoDiscardToHandLimit({ hand, discardPile, randomValues }) {
  assertArray(hand, "핸드");
  assertArray(discardPile, "버린 카드 더미");
  assertArray(randomValues, "자동 버리기 난수 목록");

  const nextHand = [...hand];
  const discardedCards = [];
  let rollsUsed = 0;

  while (nextHand.length > HAND_LIMIT) {
    const jokerRoll = readRandomValue(randomValues, rollsUsed);
    rollsUsed += 1;
    const jokers = nextHand.filter((card) => card.type === "joker");
    const nonJokers = nextHand.filter((card) => card.type !== "joker");
    let candidates;

    if (jokerRoll < 0.2 && jokers.length > 0) {
      candidates = jokers;
    } else if (nonJokers.length > 0) {
      const lowestGrade = Math.min(...nonJokers.map((card) => card.grade));
      candidates = nonJokers.filter((card) => card.grade === lowestGrade);
    } else {
      candidates = jokers;
    }

    const selectionRoll = readRandomValue(randomValues, rollsUsed);
    rollsUsed += 1;
    const selected = candidates[Math.floor(selectionRoll * candidates.length)];
    const selectedIndex = nextHand.findIndex(
      (card) => card.instanceId === selected.instanceId,
    );
    discardedCards.push(...nextHand.splice(selectedIndex, 1));
  }

  return {
    hand: nextHand,
    discardPile: [...discardPile, ...discardedCards],
    discardedCards,
    rollsUsed,
  };
}

export function createEffectSlots() {
  return Array.from({ length: EFFECT_SLOT_COUNT }, () => ({
    card: null,
    remainingFixedTurns: 0,
  }));
}

export function createEmptyField() {
  return {
    champion: null,
    challenger: null,
    effectSlots: createEffectSlots(),
  };
}

export function canReplaceEffectSlot(slot) {
  return slot.card === null || slot.remainingFixedTurns === 0;
}

export function placeEffectCard({ slots, slotIndex, card }) {
  assertArray(slots, "효과 카드 슬롯");
  if (slots.length !== EFFECT_SLOT_COUNT) {
    throw new RangeError(`효과 카드 슬롯은 정확히 ${EFFECT_SLOT_COUNT}개여야 합니다.`);
  }
  if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= slots.length) {
    throw new RangeError("효과 카드 슬롯 번호가 올바르지 않습니다.");
  }
  if (card?.type !== "effect") {
    throw new TypeError("효과 카드만 효과 슬롯에 놓을 수 있습니다.");
  }
  if (!Number.isInteger(card.fixedTurns) || card.fixedTurns < 0) {
    throw new RangeError("효과 카드에는 0 이상의 고정턴이 필요합니다.");
  }
  if (!canReplaceEffectSlot(slots[slotIndex])) {
    throw new RangeError("고정턴이 남은 효과 카드 슬롯은 교체할 수 없습니다.");
  }

  const nextSlots = slots.map((slot) => ({ ...slot }));
  const displacedCard = nextSlots[slotIndex].card;
  nextSlots[slotIndex] = {
    card,
    remainingFixedTurns: card.fixedTurns,
  };

  return { slots: nextSlots, displacedCard };
}

export function decrementEffectFixedTurns(slots) {
  assertArray(slots, "효과 카드 슬롯");
  return slots.map((slot) => ({
    ...slot,
    remainingFixedTurns: Math.max(0, slot.remainingFixedTurns - 1),
  }));
}

function findHandCard(hand, instanceId) {
  const cardIndex = hand.findIndex((card) => card.instanceId === instanceId);
  if (cardIndex < 0) {
    throw new RangeError("핸드에 없는 카드입니다.");
  }
  return { card: hand[cardIndex], cardIndex };
}

export function playCharacterFromHand({ hand, instanceId, playerId }) {
  assertArray(hand, "핸드");
  const { card, cardIndex } = findHandCard(hand, instanceId);
  if (card.type !== "character") {
    throw new TypeError("캐릭터 카드만 캐릭터 슬롯에 놓을 수 있습니다.");
  }
  if (card.ownerId !== playerId) {
    throw new RangeError("현재 플레이어가 소유한 카드만 낼 수 있습니다.");
  }

  const maxHealth =
    card.effectiveMaxHealth ?? calculateEffectiveHealth(card.health);
  const currentHealth = card.currentHealth ?? maxHealth;
  if (!Number.isInteger(currentHealth) || currentHealth < 1 || currentHealth > maxHealth) {
    throw new RangeError("캐릭터 카드의 현재 체력이 올바르지 않습니다.");
  }

  return {
    hand: hand.filter((_, index) => index !== cardIndex),
    character: {
      card: { ...card },
      ownerId: playerId,
      maxHealth,
      currentHealth,
    },
  };
}

export function ascendWithoutBattle(args) {
  const played = playCharacterFromHand(args);
  return {
    hand: played.hand,
    champion: played.character,
    combatSkipped: true,
  };
}

export function withdrawChampion({ champion, hand, isAfterBattle }) {
  if (!champion) {
    throw new RangeError("물러날 챔피언이 없습니다.");
  }
  if (!isAfterBattle) {
    throw new RangeError("자진하차는 전투 직후에만 가능합니다.");
  }
  assertArray(hand, "핸드");

  return {
    champion: null,
    hand: [
      ...hand,
      {
        ...champion.card,
        currentHealth: champion.currentHealth,
      },
    ],
    championWinStreak: 0,
  };
}

export function swapChampion({
  champion,
  hand,
  replacementInstanceId,
  playerId,
  isChampionTurn,
}) {
  if (!isChampionTurn) {
    throw new RangeError("캐릭터 교체는 챔피언 자신의 턴에만 가능합니다.");
  }
  if (!champion || champion.ownerId !== playerId) {
    throw new RangeError("현재 플레이어가 챔피언일 때만 교체할 수 있습니다.");
  }

  const replacement = playCharacterFromHand({
    hand,
    instanceId: replacementInstanceId,
    playerId,
  });

  return {
    champion: replacement.character,
    hand: [
      ...replacement.hand,
      {
        ...champion.card,
        currentHealth: champion.currentHealth,
      },
    ],
    championWinStreak: 0,
    combatSkipped: true,
  };
}

export function handHasCharacter(hand) {
  assertArray(hand, "핸드");
  return hand.some((card) => card.type === "character");
}

export function calculateFailedChallengePenalty(champion) {
  return champion ? champion.card.attack : 2;
}

export function resolveFieldBattle({
  champion,
  challenger,
  discardPile,
  championAttack = champion?.card.attack,
  challengerAttack = challenger?.card.attack,
}) {
  if (!champion || !challenger) {
    throw new RangeError("챔피언과 도전자가 모두 있어야 전투할 수 있습니다.");
  }
  assertArray(discardPile, "버린 카드 더미");

  const battle = resolveBattle({
    champion: {
      ownerId: champion.ownerId,
      attack: championAttack,
      printedHealth: champion.card.health,
      maxHealth: champion.maxHealth,
      currentHealth: champion.currentHealth,
    },
    challenger: {
      ownerId: challenger.ownerId,
      attack: challengerAttack,
      printedHealth: challenger.card.health,
      maxHealth: challenger.maxHealth,
      currentHealth: challenger.currentHealth,
    },
  });

  if (battle.outcome === "champion-wins") {
    return {
      battle,
      champion: {
        ...champion,
        currentHealth: battle.champion.finalHealth,
      },
      challenger: null,
      discardPile: [...discardPile, challenger.card],
    };
  }

  if (battle.outcome === "challenger-wins") {
    return {
      battle,
      champion: {
        ...challenger,
        currentHealth: battle.challenger.finalHealth,
      },
      challenger: null,
      discardPile: [...discardPile, champion.card],
    };
  }

  return {
    battle,
    champion: null,
    challenger: null,
    discardPile: [...discardPile, champion.card, challenger.card],
  };
}

export function applyBattleConsequences({
  players,
  battle,
  championWinStreak,
}) {
  let nextPlayers = applyLifeDamage(players, battle.lifeDamage);
  const nextChampionWinStreak =
    battle.outcome === "champion-wins"
      ? championWinStreak + 1
      : battle.outcome === "challenger-wins"
        ? 1
        : 0;
  const splashDamage =
    battle.outcome === "champion-wins"
      ? calculateCrownWeightSplash({
          championWinStreak: nextChampionWinStreak,
          championOwnerId: battle.champion.ownerId,
          challengerOwnerId: battle.challenger.ownerId,
          players: nextPlayers,
        })
      : [];

  if (splashDamage.length > 0) {
    nextPlayers = applyLifeDamage(nextPlayers, splashDamage);
  }

  return {
    players: nextPlayers,
    championWinStreak: nextChampionWinStreak,
    splashDamage,
  };
}

const ALLOWED_JOKER_TARGETS = new Set([
  "selfLife",
  "champion",
  "challenger",
  "field",
]);

export function useJokerCard({ hand, discardPile, instanceId, target }) {
  assertArray(hand, "핸드");
  assertArray(discardPile, "버린 카드 더미");
  const { card, cardIndex } = findHandCard(hand, instanceId);
  if (card.type !== "joker") {
    throw new TypeError("조커 카드만 조커 행동으로 사용할 수 있습니다.");
  }
  if (!ALLOWED_JOKER_TARGETS.has(target)) {
    throw new RangeError(
      "조커 대상은 자신의 생명력, 챔피언, 도전자, 필드 전체 중 하나여야 합니다.",
    );
  }

  return {
    hand: hand.filter((_, index) => index !== cardIndex),
    discardPile: [...discardPile, card],
    usedCard: card,
    target,
  };
}

export function applyLifeDamage(players, damageEntries) {
  assertArray(players, "플레이어 목록");
  assertArray(damageEntries, "생명력 피해 목록");

  const damageByPlayer = new Map();
  for (const entry of damageEntries) {
    if (!Number.isInteger(entry.amount) || entry.amount < 0) {
      throw new RangeError("생명력 피해는 0 이상의 정수여야 합니다.");
    }
    damageByPlayer.set(
      entry.playerId,
      (damageByPlayer.get(entry.playerId) ?? 0) + entry.amount,
    );
  }

  return players.map((player) => {
    const nextLife = Math.max(
      0,
      player.life - (damageByPlayer.get(player.id) ?? 0),
    );
    return {
      ...player,
      life: nextLife,
      eliminated: nextLife === 0,
    };
  });
}

export function getNextActivePlayerIndex(
  players,
  currentIndex,
  eligiblePlayerIds = null,
) {
  assertArray(players, "플레이어 목록");
  if (
    !Number.isInteger(currentIndex) ||
    currentIndex < 0 ||
    currentIndex >= players.length
  ) {
    throw new RangeError("현재 턴 인덱스가 올바르지 않습니다.");
  }

  const eligibleSet = eligiblePlayerIds
    ? new Set(eligiblePlayerIds)
    : null;
  for (let offset = 1; offset <= players.length; offset += 1) {
    const candidateIndex = (currentIndex + offset) % players.length;
    if (
      !players[candidateIndex].eliminated &&
      (!eligibleSet || eligibleSet.has(players[candidateIndex].id))
    ) {
      return candidateIndex;
    }
  }

  return null;
}
