import assert from "node:assert/strict";
import test from "node:test";

import { RoomError, createRoomStore } from "../lib/room/store.mjs";

function createTestStore(codes = ["ABC234"]) {
  let id = 0;
  let time = 1_000;
  let codeIndex = 0;

  return createRoomStore({
    now: () => time++,
    codeFactory: () => codes[codeIndex++] ?? "ZZZ999",
    idFactory: () => `player-${++id}`,
    random: () => 0.5,
  });
}

test("방을 만들면 6자리 코드와 방장 참가자가 생성된다", () => {
  const store = createTestStore();
  const session = store.createRoom({ capacity: 4 });

  assert.equal(session.room.code, "ABC234");
  assert.equal(session.room.capacity, 4);
  assert.equal(session.playerId, "player-1");
  assert.deepEqual(session.room.players, [
    {
      id: "player-1",
      name: "플레이어 1",
      seat: 1,
      isHost: true,
      ready: false,
    },
  ]);
});

test("방 코드로 참가하면 빈 좌석과 플레이어 이름을 순서대로 받는다", () => {
  const store = createTestStore();
  store.createRoom({ capacity: 3 });
  const joined = store.joinRoom("abc234");

  assert.equal(joined.playerId, "player-2");
  assert.equal(joined.room.players[1].seat, 2);
  assert.equal(joined.room.players[1].name, "플레이어 2");
});

test("가득 찬 방에는 추가로 참가할 수 없다", () => {
  const store = createTestStore();
  store.createRoom({ capacity: 3 });
  store.joinRoom("ABC234");
  store.joinRoom("ABC234");

  assert.throws(
    () => store.joinRoom("ABC234"),
    (error) => error instanceof RoomError && error.code === "ROOM_FULL",
  );
});

test("덱 준비 상태는 같은 방을 조회하는 모든 참가자에게 반영된다", () => {
  const store = createTestStore();
  const host = store.createRoom({ capacity: 3 });
  const joined = store.joinRoom(host.room.code);
  store.setPlayerReady(host.room.code, joined.playerId, true);
  const room = store.getRoom(host.room.code);

  assert.equal(room.players[1].ready, true);
  assert.equal(room.revision, 3);
});

test("서버 검증을 통과하지 못한 사용자 덱으로는 준비할 수 없다", () => {
  const store = createRoomStore({ codeFactory: () => "BADDEK", idFactory: (() => { let index = 0; return () => `bad-deck-${++index}`; })() });
  const host = store.createRoom({ capacity: 3 });
  assert.throws(
    () => store.setPlayerReady(host.room.code, host.playerId, true, [{ id: "tampered" }]),
    (error) => error.code === "INVALID_PLAYER_DECK",
  );
  assert.equal(store.getRoom(host.room.code, host.playerId).players[0].ready, false);
});

test("방장은 설정 인원이 모두 참가하고 준비했을 때 게임을 시작한다", () => {
  const store = createTestStore();
  const host = store.createRoom({ capacity: 3 });
  const second = store.joinRoom(host.room.code);
  const third = store.joinRoom(host.room.code);
  store.setPlayerReady(host.room.code, host.playerId, true);
  store.setPlayerReady(host.room.code, second.playerId, true);
  store.setPlayerReady(host.room.code, third.playerId, true);

  const hostRoom = store.startGame(host.room.code, host.playerId);
  const secondRoom = store.getRoom(host.room.code, second.playerId);

  assert.equal(hostRoom.status, "playing");
  assert.equal(hostRoom.game.players.length, 3);
  assert.equal(hostRoom.game.yourHand.length, 4);
  assert.equal(secondRoom.game.yourHand.length, 4);
  assert.equal(hostRoom.game.startedAt, secondRoom.game.startedAt);
  assert.equal(hostRoom.game.turnPlayerId, secondRoom.game.turnPlayerId);
});

test("인원이 덜 찼거나 준비하지 않은 참가자가 있으면 시작할 수 없다", () => {
  const store = createTestStore();
  const host = store.createRoom({ capacity: 3 });
  const second = store.joinRoom(host.room.code);
  store.setPlayerReady(host.room.code, host.playerId, true);
  store.setPlayerReady(host.room.code, second.playerId, true);

  assert.throws(
    () => store.startGame(host.room.code, host.playerId),
    (error) => error instanceof RoomError && error.code === "ROOM_NOT_FULL",
  );

  const third = store.joinRoom(host.room.code);
  assert.throws(
    () => store.startGame(host.room.code, host.playerId),
    (error) =>
      error instanceof RoomError && error.code === "PLAYERS_NOT_READY",
  );

  store.setPlayerReady(host.room.code, third.playerId, true);
  assert.equal(store.startGame(host.room.code, host.playerId).status, "playing");
});

test("방장이 아닌 참가자는 준비가 끝나도 게임을 시작할 수 없다", () => {
  const store = createTestStore();
  const host = store.createRoom({ capacity: 3 });
  const second = store.joinRoom(host.room.code);
  const third = store.joinRoom(host.room.code);
  store.setPlayerReady(host.room.code, host.playerId, true);
  store.setPlayerReady(host.room.code, second.playerId, true);
  store.setPlayerReady(host.room.code, third.playerId, true);

  assert.throws(
    () => store.startGame(host.room.code, second.playerId),
    (error) => error instanceof RoomError && error.code === "HOST_ONLY",
  );
});

test("시작한 방에는 새 참가자가 들어올 수 없다", () => {
  const store = createTestStore();
  const host = store.createRoom({ capacity: 3 });
  const second = store.joinRoom(host.room.code);
  const third = store.joinRoom(host.room.code);
  for (const playerId of [host.playerId, second.playerId, third.playerId]) {
    store.setPlayerReady(host.room.code, playerId, true);
  }
  store.startGame(host.room.code, host.playerId);

  assert.throws(
    () => store.joinRoom(host.room.code),
    (error) =>
      error instanceof RoomError && error.code === "ROOM_ALREADY_STARTED",
  );
});

test("방장이 나가면 다음 좌석 참가자에게 방장 역할을 넘긴다", () => {
  const store = createTestStore();
  const host = store.createRoom({ capacity: 3 });
  const joined = store.joinRoom(host.room.code);
  const room = store.leaveRoom(host.room.code, host.playerId);

  assert.equal(room.players[0].id, joined.playerId);
  assert.equal(room.players[0].isHost, true);
});

test("일반 참가자가 나가면 명단에서 즉시 제거하고 방장은 유지한다", () => {
  const store = createTestStore();
  const host = store.createRoom({ capacity: 3 });
  const second = store.joinRoom(host.room.code);
  const third = store.joinRoom(host.room.code);

  const room = store.leaveRoom(host.room.code, second.playerId);

  assert.deepEqual(room.players.map((player) => player.id), [host.playerId, third.playerId]);
  assert.equal(room.players[0].isHost, true);
});

test("마지막 참가자가 나가면 방을 삭제한다", () => {
  const store = createTestStore();
  const host = store.createRoom({ capacity: 3 });

  assert.equal(store.leaveRoom(host.room.code, host.playerId), null);
  assert.throws(
    () => store.getRoom(host.room.code, host.playerId),
    (error) => error instanceof RoomError && error.code === "ROOM_NOT_FOUND",
  );
});

test("게임 중 퇴장으로 한 명만 연결되면 퇴장 요청에서 즉시 승리 처리한다", () => {
  const store = createTestStore();
  const host = store.createRoom({ capacity: 3 });
  const second = store.joinRoom(host.room.code);
  const third = store.joinRoom(host.room.code);
  for (const playerId of [host.playerId, second.playerId, third.playerId]) {
    store.setPlayerReady(host.room.code, playerId, true);
  }
  store.startGame(host.room.code, host.playerId);

  store.leaveRoom(host.room.code, second.playerId);
  const room = store.leaveRoom(host.room.code, third.playerId);

  assert.equal(room.game.phase, "game-over");
  assert.equal(room.game.winnerPlayerId, host.playerId);
});

test("게임 중 조커 선점자가 나가면 남은 참가자에게 리액션 창을 다시 연다", () => {
  const store = createTestStore();
  const host = store.createRoom({ capacity: 3 });
  const second = store.joinRoom(host.room.code);
  const third = store.joinRoom(host.room.code);
  for (const playerId of [host.playerId, second.playerId, third.playerId]) {
    store.setPlayerReady(host.room.code, playerId, true);
  }
  const started = store.startGame(host.room.code, host.playerId);
  const openingCharacter = started.game.yourHand.find((card) => card.type === "character");
  store.submitOpeningCharacter(host.room.code, host.playerId, openingCharacter.instanceId, started.game.revision);

  let secondView = store.getRoom(host.room.code, second.playerId);
  const challenger = secondView.game.yourHand.find((card) => card.type === "character");
  store.submitTurnCharacterCard(host.room.code, second.playerId, challenger.instanceId, secondView.game.revision);
  secondView = store.getRoom(host.room.code, second.playerId);
  store.submitTurnEffectCard(host.room.code, second.playerId, null, secondView.game.revision);
  secondView = store.getRoom(host.room.code, second.playerId);
  store.claimReaction(host.room.code, second.playerId, secondView.game.revision);

  const room = store.leaveRoom(host.room.code, second.playerId);

  assert.equal(room.game.phase, "reaction-open");
  assert.equal(room.game.reactionClaimedBy, null);
  assert.deepEqual(room.players.map((player) => player.id), [host.playerId, third.playerId]);
});

test("30초 동안 폴링하지 않은 참가자는 명단에서 제거하고 방장을 승계한다", () => {
  let currentTime = 1_000;
  let id = 0;
  const store = createRoomStore({
    now: () => currentTime,
    codeFactory: () => "ABC234",
    idFactory: () => `player-${++id}`,
    playerTimeoutMs: 30_000,
  });
  const host = store.createRoom({ capacity: 3 });
  const joined = store.joinRoom(host.room.code);

  currentTime += 30_001;
  const room = store.getRoom(host.room.code, joined.playerId);

  assert.equal(room.players.length, 1);
  assert.equal(room.players[0].id, joined.playerId);
  assert.equal(room.players[0].isHost, true);
});

test("게임 시작 후 폴링이 끊긴 참가자는 30초 뒤 연결 끊김으로 표시한다", () => {
  let currentTime = 1_000;
  let id = 0;
  const store = createRoomStore({
    now: () => currentTime,
    codeFactory: () => "ABC234",
    idFactory: () => `player-${++id}`,
    playerTimeoutMs: 30_000,
    random: () => 0.5,
  });
  const host = store.createRoom({ capacity: 3 });
  const second = store.joinRoom(host.room.code);
  const third = store.joinRoom(host.room.code);
  for (const playerId of [host.playerId, second.playerId, third.playerId]) {
    store.setPlayerReady(host.room.code, playerId, true);
  }
  store.startGame(host.room.code, host.playerId);

  currentTime += 30_001;
  const room = store.getRoom(host.room.code, host.playerId);

  assert.deepEqual(
    room.game.players.map((player) => player.connected),
    [true, false, false],
  );
  assert.deepEqual(
    room.players.map((player) => player.id),
    [host.playerId],
  );
  assert.equal(room.game.phase, "game-over");
  assert.equal(room.game.winnerPlayerId, host.playerId);
});

test("게임 중 연결이 끊긴 현재 플레이어는 턴 순서에서 제외한다", () => {
  let currentTime = 1_000;
  let id = 0;
  const store = createRoomStore({
    now: () => currentTime,
    codeFactory: () => "ABC234",
    idFactory: () => `player-${++id}`,
    playerTimeoutMs: 30_000,
    random: () => 0.5,
  });
  const host = store.createRoom({ capacity: 3 });
  const second = store.joinRoom(host.room.code);
  const third = store.joinRoom(host.room.code);
  for (const playerId of [host.playerId, second.playerId, third.playerId]) {
    store.setPlayerReady(host.room.code, playerId, true);
  }
  const started = store.startGame(host.room.code, host.playerId);
  const character = started.game.yourHand.find((card) => card.type === "character");
  store.submitOpeningCharacter(
    host.room.code,
    host.playerId,
    character.instanceId,
    started.game.revision,
  );

  currentTime = 20_000;
  store.getRoom(host.room.code, host.playerId);
  store.getRoom(host.room.code, third.playerId);
  currentTime = 31_001;
  const room = store.getRoom(host.room.code, host.playerId);

  assert.equal(room.game.players.find((player) => player.id === second.playerId).connected, false);
  assert.equal(room.game.turnPlayerId, third.playerId);
});

test("첫 챔피언 제출 결과를 모든 참가자의 게임 화면에 공유한다", () => {
  const store = createTestStore();
  const host = store.createRoom({ capacity: 3 });
  const second = store.joinRoom(host.room.code);
  const third = store.joinRoom(host.room.code);
  for (const playerId of [host.playerId, second.playerId, third.playerId]) {
    store.setPlayerReady(host.room.code, playerId, true);
  }
  const started = store.startGame(host.room.code, host.playerId);
  const character = started.game.yourHand.find(
    (card) => card.type === "character",
  );

  store.submitOpeningCharacter(
    host.room.code,
    host.playerId,
    character.instanceId,
    started.game.revision,
  );
  const secondView = store.getRoom(host.room.code, second.playerId);

  assert.equal(secondView.game.phase, "character-submit");
  assert.equal(secondView.game.turnPlayerId, second.playerId);
  assert.equal(secondView.game.champion.ownerId, host.playerId);
  assert.equal(secondView.game.champion.card.name, character.name);
});
