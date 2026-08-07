export type RoomPlayer = {
  id: string;
  name: string;
  seat: number;
  isHost: boolean;
  ready: boolean;
};

export type RoomSnapshot = {
  code: string;
  capacity: number;
  status: "waiting" | "playing";
  revision: number;
  createdAt: number;
  updatedAt: number;
  players: RoomPlayer[];
  game: RoomGameSnapshot | null;
};

export type RoomGameCard = {
  instanceId: string;
  templateId: string;
  name: string;
  pool: "public" | "private";
  type: "character" | "effect" | "joker";
  grade: number | null;
  description: string;
  imageUrl?: string;
  attack?: number;
  effectiveMaxHealth?: number;
  currentHealth?: number;
  fixedTurns?: number;
  selectionHints: Array<{
    programId: string;
    kind: "reduce-fixed-turns" | "destroy-effect" | "force-discard" | "force-replace";
    target?: "champion" | "challenger" | "owner";
    amount?: number;
    replacementRule?: "lowest-grade" | "highest-grade" | "random" | "random-grade-at-most" | "random-grade-at-least";
    gradeLimit?: number;
  }>;
};

export type AbilitySelectionValue = {
  cardInstanceIds?: string[];
  replacementInstanceId?: string;
  slotIndex?: number;
};

export type AbilitySelection = AbilitySelectionValue & {
  byProgramId?: Record<string, AbilitySelectionValue>;
};

export type RoomGamePlayer = {
  id: string;
  name: string;
  seat: number;
  turnOrder: number;
  life: number;
  eliminated: boolean;
  handCount: number;
  connected: boolean;
};

export type RoomGameSnapshot = {
  revision: number;
  startedAt: number;
  phase:
    | "opening"
    | "character-submit"
    | "effect-submit"
    | "reaction-open"
    | "joker-select"
    | "joker-reveal"
    | "battle-result"
    | "champion-main"
    | "vacant-submit"
    | "game-over";
  phaseStartedAt: number | null;
  phaseEndsAt: number | null;
  timing: {
    turnDurationMs: number;
    reactionWindowDurationMs: number;
    jokerSelectionDurationMs: number;
    battleResultDurationMs: number;
  };
  turnPlayerId: string;
  players: RoomGamePlayer[];
  yourHand: RoomGameCard[];
  drawPileCount: number;
  discardPileCount: number;
  discardRecycleUsed: boolean;
  effectSlots: Array<{
    card: RoomGameCard | null;
    remainingFixedTurns: number;
  }>;
  champion: RoomGameFieldCharacter | null;
  championWinStreak: number;
  championSwapUsed: boolean;
  challenger: RoomGameFieldCharacter | null;
  reactionClaimedBy: string | null;
  reactionBlockedPlayerIds: string[];
  jokerStack: Array<{
    card: RoomGameCard;
    ownerId: string;
  }>;
  jokerReveal: {
    card: RoomGameCard;
    ownerId: string;
  } | null;
  jokerConfirmations: string[];
  jokerConfirmationRequired: number;
  lastBattle: RoomGameBattleResult | null;
  winnerPlayerId?: string | null;
  winnerPlayerIds?: string[];
  logs: string[];
};

export type RoomGameBattleResult = {
  outcome:
    | "champion-wins"
    | "challenger-wins"
    | "double-ko"
    | "mutual-attack-disabled"
    | "joker-destroyed-champion"
    | "ability-destroyed-champion"
    | "unopposed-ascension";
  rounds: number;
  champion: RoomGameFieldCharacter | null;
  challenger: RoomGameFieldCharacter | null;
  feedback: {
    championDamage: number;
    challengerDamage: number;
    championRecovery: number;
    challengerRecovery: number;
  };
  lifeDamage: Array<{ playerId: string; amount: number }>;
  jokerEvents: Array<{
    cardName: string;
    kind: string;
    playerId?: string;
    role?: string;
    amount: number;
  }>;
  activeEffectNames: string[];
};

export type RoomGameFieldCharacter = {
  card: RoomGameCard & {
    type: "character";
    attack: number;
    effectiveMaxHealth: number;
  };
  ownerId: string;
  maxHealth: number;
  currentHealth: number;
};

export type RoomSession = {
  room: RoomSnapshot;
  playerId: string;
};

type RoomResponse = {
  room: RoomSnapshot | null;
};

async function readResponse<T>(response: Response): Promise<T> {
  const data = (await response.json()) as T & {
    error?: { message?: string };
  };

  if (!response.ok) {
    throw new Error(data.error?.message ?? "방 요청을 처리하지 못했습니다.");
  }

  return data;
}

export async function createOnlineRoom(capacity: number) {
  const response = await fetch("/api/rooms", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ capacity }),
  });
  return readResponse<RoomSession>(response);
}

export async function joinOnlineRoom(code: string) {
  const normalizedCode = code.trim().toUpperCase();
  const response = await fetch(`/api/rooms/${encodeURIComponent(normalizedCode)}`, {
    method: "POST",
  });
  return readResponse<RoomSession>(response);
}

export async function getOnlineRoom(code: string, playerId: string) {
  const query = new URLSearchParams({ playerId });
  const response = await fetch(
    `/api/rooms/${encodeURIComponent(code)}?${query.toString()}`,
    { cache: "no-store" },
  );
  const data = await readResponse<RoomResponse>(response);
  if (!data.room) {
    throw new Error("방이 종료되었습니다.");
  }
  return data.room;
}

export async function setOnlinePlayerReady(
  code: string,
  playerId: string,
  ready: boolean,
  deckCards?: unknown[],
) {
  const response = await fetch(`/api/rooms/${encodeURIComponent(code)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "ready", playerId, ready, deckCards }),
  });
  const data = await readResponse<RoomResponse>(response);
  if (!data.room) {
    throw new Error("방이 종료되었습니다.");
  }
  return data.room;
}

export async function startOnlineGame(code: string, playerId: string) {
  const response = await fetch(`/api/rooms/${encodeURIComponent(code)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "start", playerId }),
  });
  const data = await readResponse<RoomResponse>(response);
  if (!data.room) {
    throw new Error("게임을 시작하지 못했습니다.");
  }
  return data.room;
}

export async function submitOnlineOpeningCharacter(
  code: string,
  playerId: string,
  cardInstanceId: string,
  expectedRevision: number,
) {
  const response = await fetch(`/api/rooms/${encodeURIComponent(code)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "opening-character",
      playerId,
      cardInstanceId,
      expectedRevision,
    }),
  });
  const data = await readResponse<RoomResponse>(response);
  if (!data.room) {
    throw new Error("첫 챔피언을 제출하지 못했습니다.");
  }
  return data.room;
}

async function submitOnlineGameAction(
  code: string,
  body: Record<string, unknown>,
  fallbackMessage: string,
) {
  const response = await fetch(`/api/rooms/${encodeURIComponent(code)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await readResponse<RoomResponse>(response);
  if (!data.room) {
    throw new Error(fallbackMessage);
  }
  return data.room;
}

export function submitOnlineTurnCharacter(
  code: string,
  playerId: string,
  cardInstanceId: string,
  expectedRevision: number,
) {
  return submitOnlineGameAction(
    code,
    { action: "turn-character", playerId, cardInstanceId, expectedRevision },
    "도전자 카드를 제출하지 못했습니다.",
  );
}

export function submitOnlineVacantCharacter(
  code: string,
  playerId: string,
  cardInstanceId: string,
  expectedRevision: number,
) {
  return submitOnlineGameAction(
    code,
    { action: "vacant-character", playerId, cardInstanceId, expectedRevision },
    "공석 챔피언 카드를 제출하지 못했습니다.",
  );
}

export function finishOnlineChampionTurn(
  code: string,
  playerId: string,
  expectedRevision: number,
) {
  return submitOnlineGameAction(
    code,
    { action: "champion-turn-end", playerId, expectedRevision },
    "챔피언 턴을 종료하지 못했습니다.",
  );
}

export function swapOnlineChampion(
  code: string,
  playerId: string,
  cardInstanceId: string,
  expectedRevision: number,
) {
  return submitOnlineGameAction(
    code,
    { action: "champion-swap", playerId, cardInstanceId, expectedRevision },
    "챔피언 교체를 처리하지 못했습니다.",
  );
}

export function withdrawOnlineChampion(
  code: string,
  playerId: string,
  expectedRevision: number,
) {
  return submitOnlineGameAction(
    code,
    { action: "champion-withdraw", playerId, expectedRevision },
    "챔피언 자진하차를 처리하지 못했습니다.",
  );
}

export function submitOnlineTurnEffect(
  code: string,
  playerId: string,
  cardInstanceId: string | null,
  expectedRevision: number,
  abilitySelection?: AbilitySelection,
) {
  return submitOnlineGameAction(
    code,
    { action: "turn-effect", playerId, cardInstanceId, expectedRevision, abilitySelection },
    "효과 카드 선택을 처리하지 못했습니다.",
  );
}

export function submitOnlineChampionEffect(
  code: string,
  playerId: string,
  cardInstanceId: string,
  expectedRevision: number,
  abilitySelection?: AbilitySelection,
) {
  return submitOnlineGameAction(
    code,
    { action: "champion-effect", playerId, cardInstanceId, expectedRevision, abilitySelection },
    "챔피언 효과 카드를 제출하지 못했습니다.",
  );
}

export function claimOnlineReaction(
  code: string,
  playerId: string,
  expectedRevision: number,
) {
  return submitOnlineGameAction(
    code,
    { action: "reaction-claim", playerId, expectedRevision },
    "조커 사용 기회를 선점하지 못했습니다.",
  );
}

export function submitOnlineReactionJoker(
  code: string,
  playerId: string,
  cardInstanceId: string,
  expectedRevision: number,
  abilitySelection?: AbilitySelection,
) {
  return submitOnlineGameAction(
    code,
    { action: "reaction-joker", playerId, cardInstanceId, expectedRevision, abilitySelection },
    "조커 카드를 제출하지 못했습니다.",
  );
}

export function confirmOnlineJokerReveal(
  code: string,
  playerId: string,
  cardInstanceId: string,
  expectedRevision: number,
) {
  return submitOnlineGameAction(
    code,
    { action: "joker-confirm", playerId, cardInstanceId, expectedRevision },
    "조커 카드 확인을 처리하지 못했습니다.",
  );
}

export async function leaveOnlineRoom(
  code: string,
  playerId: string,
  keepalive = false,
) {
  const response = await fetch(`/api/rooms/${encodeURIComponent(code)}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ playerId }),
    keepalive,
  });
  await readResponse<RoomResponse>(response);
}
