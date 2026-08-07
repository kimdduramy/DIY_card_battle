import {
  advanceOnlineGame,
  claimReactionWindow,
  confirmJokerReveal,
  createInitialOnlineGame,
  createOnlineGameView,
  endChampionMainTurn,
  submitReactionJoker,
  submitOpeningChampion,
  submitTurnCharacter,
  submitChampionTurnEffect,
  submitTurnEffect,
  submitVacantChampion,
  swapChampionOnTurn,
  withdrawChampionAfterBattle,
} from "../game/session.mjs";
import { validatePlayableDeck } from "../game/card-creation.mjs";

const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ROOM_CODE_LENGTH = 6;
const DEFAULT_ROOM_TTL_MS = 2 * 60 * 60 * 1000;
const DEFAULT_PLAYER_TIMEOUT_MS = 30 * 1000;

export class RoomError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = "RoomError";
    this.code = code;
    this.status = status;
  }
}

export function normalizeRoomCode(value) {
  return String(value ?? "").trim().toUpperCase();
}

export function generateRoomCode(random = Math.random) {
  let code = "";

  for (let index = 0; index < ROOM_CODE_LENGTH; index += 1) {
    code += ROOM_CODE_ALPHABET[Math.floor(random() * ROOM_CODE_ALPHABET.length)];
  }

  return code;
}

function copyRoom(room, viewerId) {
  return {
    code: room.code,
    capacity: room.capacity,
    status: room.status,
    revision: room.revision,
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
    game: createOnlineGameView(
      room.game,
      viewerId,
      room.players.map((player) => player.id),
    ),
    players: room.players.map(({ id, name, seat, isHost, ready }) => ({
      id,
      name,
      seat,
      isHost,
      ready,
    })),
  };
}

function assertCapacity(capacity) {
  if (!Number.isInteger(capacity) || capacity < 3 || capacity > 10) {
    throw new RoomError(
      "INVALID_CAPACITY",
      "참가 인원은 3명부터 10명 사이여야 합니다.",
      400,
    );
  }
}

export function createRoomStore({
  now = () => Date.now(),
  codeFactory = () => generateRoomCode(),
  idFactory = () => crypto.randomUUID(),
  roomTtlMs = DEFAULT_ROOM_TTL_MS,
  playerTimeoutMs = DEFAULT_PLAYER_TIMEOUT_MS,
  random = Math.random,
} = {}) {
  const rooms = new Map();

  const purgeExpiredRooms = () => {
    const currentTime = now();

    for (const [code, room] of rooms) {
      if (room.expiresAt <= currentTime) {
        rooms.delete(code);
      }
    }
  };

  const requireRoom = (code) => {
    purgeExpiredRooms();
    const normalizedCode = normalizeRoomCode(code);
    const room = rooms.get(normalizedCode);

    if (!room) {
      throw new RoomError(
        "ROOM_NOT_FOUND",
        "방을 찾을 수 없거나 이미 만료되었습니다.",
        404,
      );
    }

    room.expiresAt = now() + roomTtlMs;
    return room;
  };

  const removeInactivePlayers = (room, currentTime) => {
    const previousLength = room.players.length;
    room.players = room.players.filter(
      (player) => currentTime - player.lastSeenAt <= playerTimeoutMs,
    );

    if (room.players.length === previousLength) {
      return;
    }

    if (room.players.length === 0) {
      rooms.delete(room.code);
      return;
    }

    if (!room.players.some((player) => player.isHost)) {
      const nextHost = [...room.players].sort(
        (left, right) => left.seat - right.seat,
      )[0];
      nextHost.isHost = true;
    }

    room.revision += 1;
    room.updatedAt = currentTime;
    room.expiresAt = currentTime + roomTtlMs;
  };

  const advanceRoomGame = (room, currentTime) => {
    if (!room.game) {
      return;
    }
    const nextGame = advanceOnlineGame({
      game: room.game,
      now: currentTime,
      eligiblePlayerIds: room.players.map((player) => player.id),
      random,
    });
    if (nextGame === room.game) {
      return;
    }
    room.game = nextGame;
    room.revision += 1;
    room.updatedAt = currentTime;
  };

  const createRoom = ({ capacity }) => {
    assertCapacity(capacity);
    purgeExpiredRooms();

    let code = "";
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const candidate = normalizeRoomCode(codeFactory());
      if (candidate.length === ROOM_CODE_LENGTH && !rooms.has(candidate)) {
        code = candidate;
        break;
      }
    }

    if (!code) {
      throw new RoomError(
        "ROOM_CODE_UNAVAILABLE",
        "새 방 코드를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.",
        503,
      );
    }

    const timestamp = now();
    const host = {
      id: idFactory(),
      name: "플레이어 1",
      seat: 1,
      isHost: true,
      ready: false,
      lastSeenAt: timestamp,
    };
    const room = {
      code,
      capacity,
      status: "waiting",
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      expiresAt: timestamp + roomTtlMs,
      game: null,
      players: [host],
    };

    rooms.set(code, room);
    return { room: copyRoom(room, host.id), playerId: host.id };
  };

  const getRoom = (code, playerId) => {
    const room = requireRoom(code);
    const currentTime = now();

    if (playerId) {
      const player = room.players.find((entry) => entry.id === playerId);
      if (!player) {
        throw new RoomError("PLAYER_NOT_FOUND", "이 방의 참가자가 아닙니다.", 404);
      }
      player.lastSeenAt = currentTime;
    }

    removeInactivePlayers(room, currentTime);
    if (!rooms.has(room.code)) {
      throw new RoomError(
        "ROOM_NOT_FOUND",
        "방을 찾을 수 없거나 이미 만료되었습니다.",
        404,
      );
    }
    advanceRoomGame(room, currentTime);
    return copyRoom(room, playerId);
  };

  const joinRoom = (code) => {
    const room = requireRoom(code);
    const currentTime = now();
    removeInactivePlayers(room, currentTime);

    if (!rooms.has(room.code)) {
      throw new RoomError(
        "ROOM_NOT_FOUND",
        "방을 찾을 수 없거나 이미 만료되었습니다.",
        404,
      );
    }

    if (room.status !== "waiting") {
      throw new RoomError("ROOM_ALREADY_STARTED", "이미 시작한 방입니다.", 409);
    }

    if (room.players.length >= room.capacity) {
      throw new RoomError("ROOM_FULL", "참가 인원이 가득 찼습니다.", 409);
    }

    const occupiedSeats = new Set(room.players.map((player) => player.seat));
    let seat = 1;
    while (occupiedSeats.has(seat)) {
      seat += 1;
    }

    const player = {
      id: idFactory(),
      name: `플레이어 ${seat}`,
      seat,
      isHost: false,
      ready: false,
      lastSeenAt: currentTime,
    };

    room.players.push(player);
    room.revision += 1;
    room.updatedAt = currentTime;
    room.expiresAt = room.updatedAt + roomTtlMs;

    return { room: copyRoom(room, player.id), playerId: player.id };
  };

  const setPlayerReady = (code, playerId, ready, deckCards) => {
    const room = requireRoom(code);
    const currentTime = now();
    const player = room.players.find((entry) => entry.id === playerId);

    if (!player) {
      throw new RoomError("PLAYER_NOT_FOUND", "이 방의 참가자가 아닙니다.", 404);
    }

    if (typeof ready !== "boolean") {
      throw new RoomError("INVALID_READY", "준비 상태가 올바르지 않습니다.", 400);
    }

    if (room.status !== "waiting") {
      throw new RoomError(
        "ROOM_ALREADY_STARTED",
        "이미 시작한 방에서는 준비 상태를 바꿀 수 없습니다.",
        409,
      );
    }

    player.lastSeenAt = currentTime;
    removeInactivePlayers(room, currentTime);
    if (ready && deckCards !== undefined) {
      if (!Array.isArray(deckCards)) {
        throw new RoomError("INVALID_PLAYER_DECK", "선택한 덱 카드 목록이 올바르지 않습니다.", 422);
      }
      let validation;
      try {
        validation = validatePlayableDeck(deckCards);
      } catch (error) {
        throw new RoomError("INVALID_PLAYER_DECK", error instanceof Error ? error.message : "선택한 덱을 검증하지 못했습니다.", 422);
      }
      if (!validation.valid) {
        throw new RoomError("INVALID_PLAYER_DECK", validation.reasons.join(" "), 422);
      }
      player.selectedDeckCards = deckCards.map((card) => ({ ...card }));
    } else if (ready) {
      player.selectedDeckCards = null;
    }
    player.ready = ready;
    room.revision += 1;
    room.updatedAt = currentTime;
    room.expiresAt = room.updatedAt + roomTtlMs;
    return copyRoom(room, playerId);
  };

  const startGame = (code, playerId) => {
    const room = requireRoom(code);
    const currentTime = now();
    const player = room.players.find((entry) => entry.id === playerId);

    if (!player) {
      throw new RoomError("PLAYER_NOT_FOUND", "이 방의 참가자가 아닙니다.", 404);
    }
    if (room.status !== "waiting") {
      throw new RoomError("ROOM_ALREADY_STARTED", "이미 시작한 방입니다.", 409);
    }
    if (!player.isHost) {
      throw new RoomError("HOST_ONLY", "방장만 게임을 시작할 수 있습니다.", 403);
    }

    player.lastSeenAt = currentTime;
    removeInactivePlayers(room, currentTime);

    if (room.players.length !== room.capacity) {
      throw new RoomError(
        "ROOM_NOT_FULL",
        "설정한 참가 인원이 모두 들어와야 시작할 수 있습니다.",
        409,
      );
    }
    if (!room.players.every((entry) => entry.ready)) {
      throw new RoomError(
        "PLAYERS_NOT_READY",
        "모든 참가자가 덱 선택을 완료해야 합니다.",
        409,
      );
    }

    room.game = createInitialOnlineGame({
      roomPlayers: room.players,
      startedAt: currentTime,
      random,
      playerDecks: Object.fromEntries(room.players.filter((entry) => entry.selectedDeckCards).map((entry) => [entry.id, entry.selectedDeckCards])),
    });
    room.status = "playing";
    room.revision += 1;
    room.updatedAt = currentTime;
    room.expiresAt = currentTime + roomTtlMs;
    return copyRoom(room, playerId);
  };

  const submitOpeningCharacter = (
    code,
    playerId,
    cardInstanceId,
    expectedRevision,
  ) => performGameAction(code, playerId, (game, currentTime, connectedPlayerIds) =>
    submitOpeningChampion({
      game,
      playerId,
      cardInstanceId,
      expectedRevision,
      eligiblePlayerIds: connectedPlayerIds,
      actedAt: currentTime,
      random,
    }),
  );

  const performGameAction = (code, playerId, reducer) => {
    const room = requireRoom(code);
    const currentTime = now();
    const player = room.players.find((entry) => entry.id === playerId);

    if (!player) {
      throw new RoomError("PLAYER_NOT_FOUND", "이 방의 참가자가 아닙니다.", 404);
    }
    if (room.status !== "playing" || !room.game) {
      throw new RoomError("GAME_NOT_STARTED", "아직 게임이 시작되지 않았습니다.", 409);
    }

    player.lastSeenAt = currentTime;
    removeInactivePlayers(room, currentTime);
    advanceRoomGame(room, currentTime);

    try {
      room.game = reducer(
        room.game,
        currentTime,
        room.players.map((entry) => entry.id),
      );
    } catch (error) {
      if (error instanceof RangeError || error instanceof TypeError) {
        throw new RoomError("INVALID_GAME_ACTION", error.message, 409);
      }
      throw error;
    }

    room.revision += 1;
    room.updatedAt = currentTime;
    room.expiresAt = currentTime + roomTtlMs;
    return copyRoom(room, playerId);
  };

  const submitTurnCharacterCard = (
    code,
    playerId,
    cardInstanceId,
    expectedRevision,
  ) => performGameAction(code, playerId, (game, currentTime) =>
    submitTurnCharacter({
      game,
      playerId,
      cardInstanceId,
      expectedRevision,
      actedAt: currentTime,
    }),
  );

  const submitVacantChampionCard = (
    code,
    playerId,
    cardInstanceId,
    expectedRevision,
  ) => performGameAction(code, playerId, (game, currentTime) =>
    submitVacantChampion({
      game,
      playerId,
      cardInstanceId,
      expectedRevision,
      actedAt: currentTime,
    }),
  );

  const finishChampionMainTurn = (code, playerId, expectedRevision) =>
    performGameAction(code, playerId, (game, currentTime, connectedPlayerIds) =>
      endChampionMainTurn({
        game,
        playerId,
        expectedRevision,
        eligiblePlayerIds: connectedPlayerIds,
        actedAt: currentTime,
        random,
      }),
    );

  const swapChampionCard = (code, playerId, cardInstanceId, expectedRevision) =>
    performGameAction(code, playerId, (game, currentTime) =>
      swapChampionOnTurn({
        game,
        playerId,
        cardInstanceId,
        expectedRevision,
        actedAt: currentTime,
      }),
    );

  const withdrawChampionCard = (code, playerId, expectedRevision) =>
    performGameAction(code, playerId, (game, currentTime) =>
      withdrawChampionAfterBattle({
        game,
        playerId,
        expectedRevision,
        actedAt: currentTime,
      }),
    );

  const submitTurnEffectCard = (
    code,
    playerId,
    cardInstanceId,
    expectedRevision,
    abilitySelection,
  ) => performGameAction(code, playerId, (game, currentTime) =>
    submitTurnEffect({
      game,
      playerId,
      cardInstanceId,
      expectedRevision,
      actedAt: currentTime,
      abilitySelection,
    }),
  );

  const submitChampionEffectCard = (
    code,
    playerId,
    cardInstanceId,
    expectedRevision,
    abilitySelection,
  ) => performGameAction(code, playerId, (game, currentTime) =>
    submitChampionTurnEffect({
      game,
      playerId,
      cardInstanceId,
      expectedRevision,
      abilitySelection,
      actedAt: currentTime,
    }),
  );

  const claimReaction = (code, playerId, expectedRevision) =>
    performGameAction(code, playerId, (game, currentTime) =>
      claimReactionWindow({
        game,
        playerId,
        expectedRevision,
        actedAt: currentTime,
      }),
    );

  const submitJokerCard = (
    code,
    playerId,
    cardInstanceId,
    expectedRevision,
    abilitySelection,
  ) => performGameAction(code, playerId, (game, currentTime) =>
    submitReactionJoker({
      game,
      playerId,
      cardInstanceId,
      expectedRevision,
      actedAt: currentTime,
      abilitySelection,
    }),
  );

  const confirmJokerCard = (
    code,
    playerId,
    cardInstanceId,
    expectedRevision,
  ) =>
    performGameAction(code, playerId, (game, currentTime, connectedPlayerIds) =>
      confirmJokerReveal({
        game,
        playerId,
        cardInstanceId,
        expectedRevision,
        eligiblePlayerIds: connectedPlayerIds,
        actedAt: currentTime,
      }),
    );

  const leaveRoom = (code, playerId) => {
    const room = requireRoom(code);
    const playerIndex = room.players.findIndex((entry) => entry.id === playerId);

    if (playerIndex < 0) {
      throw new RoomError("PLAYER_NOT_FOUND", "이 방의 참가자가 아닙니다.", 404);
    }

    room.players.splice(playerIndex, 1);
    if (room.players.length === 0) {
      rooms.delete(room.code);
      return null;
    }

    if (!room.players.some((player) => player.isHost)) {
      const nextHost = [...room.players].sort((left, right) => left.seat - right.seat)[0];
      nextHost.isHost = true;
    }

    const currentTime = now();
    room.revision += 1;
    room.updatedAt = currentTime;
    room.expiresAt = currentTime + roomTtlMs;
    advanceRoomGame(room, currentTime);
    return copyRoom(room, playerId);
  };

  return {
    createRoom,
    getRoom,
    joinRoom,
    setPlayerReady,
    startGame,
    submitOpeningCharacter,
    submitTurnCharacterCard,
    submitVacantChampionCard,
    finishChampionMainTurn,
    swapChampionCard,
    withdrawChampionCard,
    submitTurnEffectCard,
    submitChampionEffectCard,
    claimReaction,
    submitJokerCard,
    confirmJokerCard,
    leaveRoom,
    purgeExpiredRooms,
  };
}

export const roomStore = createRoomStore();
