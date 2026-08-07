"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { calculateEffectiveHealth } from "@/lib/game/core.mjs";
import {
  applyBattleConsequences,
  initializePlayers,
  resolveFieldBattle,
} from "@/lib/game/engine.mjs";
import {
  claimOnlineReaction,
  confirmOnlineJokerReveal,
  finishOnlineChampionTurn,
  getOnlineRoom,
  leaveOnlineRoom,
  submitOnlineReactionJoker,
  submitOnlineChampionEffect,
  submitOnlineOpeningCharacter,
  submitOnlineTurnCharacter,
  submitOnlineTurnEffect,
  submitOnlineVacantCharacter,
  swapOnlineChampion,
  withdrawOnlineChampion,
  type RoomGameCard,
  type AbilitySelection,
  type RoomGameFieldCharacter,
  type RoomSession,
  type RoomSnapshot,
} from "./room-client";

type DemoCard = {
  instanceId: string;
  name: string;
  type: "character";
  grade: number;
  attack: number;
  health: number;
  ownerId: string;
  note: string;
};

type DemoCharacter = {
  card: DemoCard;
  ownerId: string;
  maxHealth: number;
  currentHealth: number;
};

type DemoPlayer = {
  id: string;
  name: string;
  turnOrder: number;
  life: number;
  eliminated: boolean;
  hand: DemoCard[];
  discardPile: DemoCard[];
};

type DemoState = {
  players: DemoPlayer[];
  champion: DemoCharacter | null;
  challenger: DemoCharacter | null;
  hand: DemoCard[];
  discardPile: DemoCard[];
  selectedCardId: string | null;
  championWinStreak: number;
  phase: "choose" | "ready" | "resolving" | "result";
  logs: string[];
};

type BattleFeedback = {
  championDamage: number;
  challengerDamage: number;
  championRecovery: number;
  challengerRecovery: number;
};

const demoHand: DemoCard[] = [
  {
    instanceId: "demo-charge",
    name: "돌격 검사",
    type: "character",
    grade: 4,
    attack: 5,
    health: 3,
    ownerId: "p2",
    note: "공격 중심 검증 카드",
  },
  {
    instanceId: "demo-draw",
    name: "결사의 전사",
    type: "character",
    grade: 3,
    attack: 5,
    health: 1,
    ownerId: "p2",
    note: "더블 킬 검증 카드",
  },
  {
    instanceId: "demo-guard",
    name: "견습 방패병",
    type: "character",
    grade: 3,
    attack: 2,
    health: 3,
    ownerId: "p2",
    note: "방어 중심 검증 카드",
  },
];

function createDemoState(): DemoState {
  const players = initializePlayers(["p1", "p2", "p3"]).map(
    (player: Omit<DemoPlayer, "name">, index: number) => ({
      ...player,
      name: `플레이어 ${index + 1}`,
    }),
  ) as DemoPlayer[];
  const championCard: DemoCard = {
    instanceId: "demo-champion",
    name: "철벽 기사",
    type: "character",
    grade: 3,
    attack: 3,
    health: 3,
    ownerId: "p1",
    note: "현재 챔피언",
  };
  const maxHealth = calculateEffectiveHealth(championCard.health);

  return {
    players,
    champion: {
      card: championCard,
      ownerId: "p1",
      maxHealth,
      currentHealth: maxHealth,
    },
    challenger: null,
    hand: demoHand.map((card) => ({ ...card })),
    discardPile: [],
    selectedCardId: null,
    championWinStreak: 0,
    phase: "choose",
    logs: ["손패에서 도전자 카드 1장을 선택하세요."],
  };
}

function BattleNumber({ damage, recovery }: { damage: number; recovery: number }) {
  if (damage === 0 && recovery === 0) {
    return null;
  }

  return (
    <div className="battle-number" aria-live="assertive">
      {damage > 0 ? <strong className="is-damage">−{damage}</strong> : null}
      {recovery > 0 ? <strong className="is-recovery">+{recovery}</strong> : null}
    </div>
  );
}

function FieldCard({
  character,
  role,
  winStreak,
  damage = 0,
  recovery = 0,
}: {
  character: DemoCharacter;
  role: "챔피언" | "도전자";
  winStreak?: number;
  damage?: number;
  recovery?: number;
}) {
  return (
    <div className="battle-character-stack">
      <BattleNumber damage={damage} recovery={recovery} />
      <article className="battle-card battle-field-card">
        <header>
          <span>{character.card.grade}성</span>
          <strong>{role}</strong>
        </header>
        <div className="battle-card-body">
          {character.card.imageUrl ? <img className="battle-card-image" src={character.card.imageUrl} alt="" /> : null}
          <span aria-hidden="true" className="battle-card-symbol">
            {role === "챔피언" ? "♛" : "⚔"}
          </span>
          <h3>{character.card.name}</h3>
          <p>{character.card.note}</p>
          {role === "챔피언" ? (
            <div className="battle-streak">
              <span>연승</span>
              <b>{winStreak ?? 0}</b>
            </div>
          ) : null}
        </div>
        <div
          className="battle-card-stat is-attack"
          aria-label={`공격력 ${character.card.attack}`}
          title={`공격력 ${character.card.attack}`}
        >
          <b>{character.card.attack}</b>
        </div>
        <div
          className="battle-card-stat is-health"
          aria-label={`현재 체력 ${character.currentHealth}, 최대 체력 ${character.maxHealth}`}
          title={`체력 ${character.currentHealth}/${character.maxHealth}`}
        >
          <b>{character.currentHealth}</b>
        </div>
      </article>
    </div>
  );
}

function EmptyFieldCard({ label }: { label: string }) {
  return (
    <div className="battle-card battle-empty-card">
      <strong>{label}</strong>
      <span>카드가 놓이는 자리</span>
    </div>
  );
}

function OnlineFieldCard({
  character,
  role,
  winStreak = 0,
  onInspect,
  damage = 0,
  recovery = 0,
}: {
  character: RoomGameFieldCharacter;
  role: "챔피언" | "도전자";
  winStreak?: number;
  onInspect: () => void;
  damage?: number;
  recovery?: number;
}) {
  return (
    <div
      className="battle-character-stack battle-card-inspect-button"
      role="button"
      tabIndex={0}
      onClick={onInspect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onInspect();
        }
      }}
      aria-label={`${role} ${character.card.name} 상세 보기`}
    >
      <BattleNumber damage={damage} recovery={recovery} />
      <article className="battle-card battle-field-card">
        <header>
          <span>{character.card.grade}성</span>
          <strong>{role}</strong>
        </header>
        <div className="battle-card-body">
          {character.card.imageUrl ? <img className="battle-card-image" src={character.card.imageUrl} alt="" /> : null}
          <span aria-hidden="true" className="battle-card-symbol">
            ♛
          </span>
          <h3>{character.card.name}</h3>
          <p>{character.card.description}</p>
          {role === "챔피언" ? (
            <div className="battle-streak">
              <span>연승</span>
              <b>{winStreak}</b>
            </div>
          ) : null}
        </div>
        <div
          className="battle-card-stat is-attack"
          aria-label={`공격력 ${character.card.attack}`}
        >
          <b>{character.card.attack}</b>
        </div>
        <div
          className="battle-card-stat is-health"
          aria-label={`현재 체력 ${character.currentHealth}, 최대 체력 ${character.maxHealth}`}
        >
          <b>{character.currentHealth}</b>
        </div>
      </article>
    </div>
  );
}

function getOnlineCardType(card: RoomGameCard) {
  if (card.type === "joker") {
    return card.pool === "public" ? "공용 조커" : "개인 조커";
  }

  return `${card.grade}성 ${card.type === "character" ? "캐릭터" : "효과"}`;
}

function getOnlineCardAbilityText(card: RoomGameCard) {
  const abilities = card.runtimeAbilities ?? [];
  const lines = abilities.map((ability) => ability.sourceText?.trim()).filter(Boolean);
  return lines.length > 0 ? lines.join("\n") : "능력 없음";
}

type InspectedOnlineCard = {
  card: RoomGameCard;
  label: string;
  currentHealth?: number;
  maxHealth?: number;
};

type RecentBattleNotice = {
  id: string;
  message: string;
  seenAt: number;
};

type AbilityChoice = {
  title: string;
  instruction: string;
  candidates: Array<{ id: string; label: string; detail: string }>;
  requiredCount: number;
  field: "cardInstanceIds" | "replacementInstanceId" | "slotIndex";
  submit: (selection: AbilitySelection) => void;
};

function OnlineGameplayScreen({
  roomSession,
  onBack,
}: {
  roomSession: RoomSession;
  onBack: () => void;
}) {
  const [room, setRoom] = useState<RoomSnapshot>(roomSession.room);
  const [connectionError, setConnectionError] = useState("");
  const [logOpen, setLogOpen] = useState(false);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [selectedCardPopout, setSelectedCardPopout] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const [inspectedCard, setInspectedCard] = useState<InspectedOnlineCard | null>(null);
  const [recentNotices, setRecentNotices] = useState<RecentBattleNotice[]>([]);
  const [abilityChoice, setAbilityChoice] = useState<AbilityChoice | null>(null);
  const [abilityChoiceIds, setAbilityChoiceIds] = useState<string[]>([]);
  const seenLogCountRef = useRef(
    Math.max(0, (roomSession.room.game?.logs.length ?? 0) - 1),
  );

  useEffect(() => {
    let cancelled = false;

    const refreshGame = async () => {
      try {
        const nextRoom = await getOnlineRoom(
          roomSession.room.code,
          roomSession.playerId,
        );
        if (!cancelled) {
          setRoom(nextRoom);
          setConnectionError("");
        }
      } catch (error) {
        if (!cancelled) {
          setConnectionError(
            error instanceof Error
              ? error.message
              : "게임 상태를 다시 확인하고 있습니다.",
          );
        }
      }
    };

    const pollingTimer = window.setInterval(() => {
      void refreshGame();
    }, 1000);
    void refreshGame();

    return () => {
      cancelled = true;
      window.clearInterval(pollingTimer);
    };
  }, [roomSession.playerId, roomSession.room.code]);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const leaveOnPageHide = () => {
      void leaveOnlineRoom(
        roomSession.room.code,
        roomSession.playerId,
        true,
      ).catch(() => undefined);
    };
    window.addEventListener("pagehide", leaveOnPageHide);
    return () => window.removeEventListener("pagehide", leaveOnPageHide);
  }, [roomSession.playerId, roomSession.room.code]);

  useEffect(() => {
    if (!inspectedCard) {
      return;
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setInspectedCard(null);
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [inspectedCard]);

  const game = room.game;

  useEffect(() => {
    if (!game) {
      return;
    }
    if (game.logs.length < seenLogCountRef.current) {
      seenLogCountRef.current = 0;
    }
    const newLogs = game.logs.slice(seenLogCountRef.current);
    seenLogCountRef.current = game.logs.length;
    if (newLogs.length === 0) {
      return;
    }
    const seenAt = Date.now();
    setRecentNotices((current) => [
      ...current.filter((notice) => seenAt - notice.seenAt < 10_000),
      ...newLogs.map((message, index) => ({
        id: `${game.revision}-${index}-${message}`,
        message,
        seenAt,
      })),
    ]);
  }, [game]);

  const currentPlayer = game?.players.find(
    (player) => player.id === game.turnPlayerId,
  );
  const selfPlayer = game?.players.find(
    (player) => player.id === roomSession.playerId,
  );
  const canChooseOpeningCharacter = Boolean(
    game?.phase === "opening" &&
      game.turnPlayerId === roomSession.playerId &&
      selfPlayer?.connected,
  );
  const isMyTurn = Boolean(
    game?.turnPlayerId === roomSession.playerId && selfPlayer?.connected,
  );
  const isReactionClaimant =
    game?.reactionClaimedBy === roomSession.playerId;
  const selectableTypes: RoomGameCard["type"][] =
    game?.phase === "opening" ||
    game?.phase === "character-submit" ||
    game?.phase === "vacant-submit"
      ? ["character"]
      : game?.phase === "effect-submit"
        ? ["effect"]
        : game?.phase === "champion-main"
          ? ["character", "effect"]
        : game?.phase === "joker-select" && isReactionClaimant
          ? ["joker"]
          : [];
  const selectedCard = game?.yourHand.find(
    (card) => card.instanceId === selectedCardId,
  );
  useEffect(() => {
    if (!selectedCard) setSelectedCardPopout(null);
  }, [selectedCard]);
  const visibleRecentNotices = recentNotices.filter(
    (notice) => clock - notice.seenAt < 10_000,
  );
  const remainingMs = Math.max(0, (game?.phaseEndsAt ?? clock) - clock);
  const phaseDuration =
    game?.phase === "reaction-open"
      ? game.timing.reactionWindowDurationMs
      : game?.phase === "joker-select"
        ? game.timing.jokerSelectionDurationMs
        : game?.phase === "character-submit" ||
            game?.phase === "effect-submit" ||
            game?.phase === "vacant-submit" ||
            game?.phase === "champion-main"
          ? game.timing.turnDurationMs
          : game?.phase === "battle-result"
            ? game.timing.battleResultDurationMs
          : 1;
  const remainingPercent = Math.max(
    0,
    Math.min(100, (remainingMs / phaseDuration) * 100),
  );

  const runAction = async (
    action: () => Promise<RoomSnapshot>,
    fallbackMessage: string,
  ) => {
    setActionBusy(true);
    setConnectionError("");
    try {
      const nextRoom = await action();
      setRoom(nextRoom);
      setSelectedCardId(null);
      setInspectedCard(null);
    } catch (error) {
      setConnectionError(error instanceof Error ? error.message : fallbackMessage);
    } finally {
      setActionBusy(false);
    }
  };

  const requestAbilityChoice = (
    card: RoomGameCard,
    submit: (selection?: AbilitySelection) => void,
  ) => {
    if (!game) return;
    const hints = card.selectionHints ?? [];
    const processHint = (index: number, accumulated: AbilitySelection) => {
    const hint = hints[index];
    if (!hint) {
      submit(Object.keys(accumulated).length > 0 ? accumulated : undefined);
      return;
    }
    const continueWith = (selection?: AbilitySelection) => processHint(index + 1, selection ? {
      ...accumulated,
      byProgramId: { ...(accumulated.byProgramId ?? {}), [hint.programId]: selection },
    } : accumulated);
    if (hint.kind === "reduce-fixed-turns" || hint.kind === "destroy-effect") {
      const candidates = game.effectSlots
        .map((slot, index) => ({ slot, index }))
        .filter(({ slot }) => slot.card)
        .map(({ slot, index }) => ({
          id: String(index),
          label: `효과 슬롯 ${index + 1}`,
          detail: `${slot.card!.name} · 남은 고정턴 ${slot.remainingFixedTurns}`,
        }));
      if (candidates.length <= 1) {
        continueWith(candidates[0] ? { slotIndex: Number(candidates[0].id) } : undefined);
        return;
      }
      setAbilityChoice({ title: "효과 슬롯 선택", instruction: "능력을 적용할 효과 카드를 선택하세요.", candidates, requiredCount: 1, field: "slotIndex", submit: continueWith });
      setAbilityChoiceIds([]);
      return;
    }
    const targetCharacter = hint.target === "champion" ? game.champion : hint.target === "challenger" ? game.challenger : null;
    const targetsSelf = hint.target === "owner" || targetCharacter?.ownerId === roomSession.playerId;
    if (!targetsSelf) {
      continueWith();
      return;
    }
    const handCandidates = game.yourHand.filter((entry) => entry.instanceId !== card.instanceId);
    if (hint.kind === "force-replace") {
      continueWith();
      return;
    }
    const requiredCount = Math.min(hint.amount ?? 1, handCandidates.length);
    const candidates = handCandidates.map((entry) => ({ id: entry.instanceId, label: entry.name, detail: getOnlineCardType(entry) }));
    if (requiredCount === 0) {
      continueWith();
      return;
    }
    setAbilityChoice({ title: "버릴 카드 선택", instruction: `${requiredCount}장을 선택하세요.`, candidates, requiredCount, field: "cardInstanceIds", submit: continueWith });
    setAbilityChoiceIds([]);
    };
    processHint(0, {});
  };

  const confirmAbilityChoice = () => {
    if (!abilityChoice || abilityChoiceIds.length !== abilityChoice.requiredCount) return;
    const selectedId = abilityChoiceIds[0];
    const selection: AbilitySelection = abilityChoice.field === "cardInstanceIds"
      ? { cardInstanceIds: abilityChoiceIds }
      : abilityChoice.field === "replacementInstanceId"
        ? { replacementInstanceId: selectedId }
        : { slotIndex: Number(selectedId) };
    const submit = abilityChoice.submit;
    setAbilityChoice(null);
    setAbilityChoiceIds([]);
    submit(selection);
  };

  const submitSelectedCharacter = async () => {
    if (
      !game ||
      !selectedCard ||
      selectedCard.type !== "character" ||
      !(
        canChooseOpeningCharacter ||
        ((game.phase === "character-submit" || game.phase === "vacant-submit") &&
          isMyTurn)
      )
    ) {
      return;
    }
    await runAction(
      () =>
        game.phase === "opening"
          ? submitOnlineOpeningCharacter(
              room.code,
              roomSession.playerId,
              selectedCard.instanceId,
              game.revision,
            )
          : game.phase === "vacant-submit"
            ? submitOnlineVacantCharacter(
                room.code,
                roomSession.playerId,
                selectedCard.instanceId,
                game.revision,
              )
            : submitOnlineTurnCharacter(
              room.code,
              roomSession.playerId,
              selectedCard.instanceId,
              game.revision,
            ),
      "캐릭터 카드를 제출하지 못했습니다.",
    );
  };

  const submitEffectRequest = (cardInstanceId: string | null, abilitySelection?: AbilitySelection) => {
    if (!game || game.phase !== "effect-submit" || !isMyTurn) {
      return;
    }
    void runAction(
      () =>
        submitOnlineTurnEffect(
          room.code,
          roomSession.playerId,
          cardInstanceId,
          game.revision,
          abilitySelection,
        ),
      "효과 카드 선택을 처리하지 못했습니다.",
    );
  };

  const submitEffect = (cardInstanceId: string | null) => {
    const card = game?.yourHand.find((entry) => entry.instanceId === cardInstanceId);
    if (card) requestAbilityChoice(card, (selection) => submitEffectRequest(cardInstanceId, selection));
    else submitEffectRequest(cardInstanceId);
  };

  const claimReaction = () => {
    if (!game || game.phase !== "reaction-open") {
      return;
    }
    void runAction(
      () => claimOnlineReaction(room.code, roomSession.playerId, game.revision),
      "조커 사용 기회를 선점하지 못했습니다.",
    );
  };

  const submitJokerRequest = (abilitySelection?: AbilitySelection) => {
    if (
      !game ||
      game.phase !== "joker-select" ||
      !isReactionClaimant ||
      selectedCard?.type !== "joker"
    ) {
      return;
    }
    void runAction(
      () =>
        submitOnlineReactionJoker(
          room.code,
          roomSession.playerId,
          selectedCard.instanceId,
          game.revision,
          abilitySelection,
        ),
      "조커 카드를 제출하지 못했습니다.",
    );
  };

  const submitJoker = () => {
    if (selectedCard?.type === "joker") requestAbilityChoice(selectedCard, submitJokerRequest);
  };

  const confirmJoker = () => {
    if (!game || game.phase !== "joker-reveal") {
      return;
    }
    void runAction(
      () =>
        confirmOnlineJokerReveal(
          room.code,
          roomSession.playerId,
          game.jokerReveal!.card.instanceId,
          game.revision,
        ),
      "조커 능력 확인을 처리하지 못했습니다.",
    );
  };

  const finishChampionTurn = () => {
    if (!game || game.phase !== "champion-main" || !isMyTurn) {
      return;
    }
    void runAction(
      () =>
        finishOnlineChampionTurn(
          room.code,
          roomSession.playerId,
          game.revision,
        ),
      "챔피언 턴을 종료하지 못했습니다.",
    );
  };

  const swapChampionCard = () => {
    if (
      !game ||
      game.phase !== "champion-main" ||
      !isMyTurn ||
      game.championSwapUsed ||
      selectedCard?.type !== "character"
    ) {
      return;
    }
    void runAction(
      () => swapOnlineChampion(
        room.code,
        roomSession.playerId,
        selectedCard.instanceId,
        game.revision,
      ),
      "챔피언을 교체하지 못했습니다.",
    );
  };

  const submitChampionEffectRequest = (abilitySelection?: AbilitySelection) => {
    if (
      !game ||
      game.phase !== "champion-main" ||
      !isMyTurn ||
      selectedCard?.type !== "effect"
    ) {
      return;
    }
    void runAction(
      () =>
        submitOnlineChampionEffect(
          room.code,
          roomSession.playerId,
          selectedCard.instanceId,
          game.revision,
          abilitySelection,
        ),
      "챔피언 효과 카드를 제출하지 못했습니다.",
    );
  };

  const submitChampionEffect = () => {
    if (selectedCard?.type === "effect") requestAbilityChoice(selectedCard, submitChampionEffectRequest);
  };

  const withdrawChampionCard = () => {
    if (
      !game ||
      game.phase !== "battle-result" ||
      game.champion?.ownerId !== roomSession.playerId
    ) {
      return;
    }
    void runAction(
      () =>
        withdrawOnlineChampion(
          room.code,
          roomSession.playerId,
          game.revision,
        ),
      "챔피언 자진하차를 처리하지 못했습니다.",
    );
  };

  const phaseLabel =
    game?.phase === "opening"
      ? "첫 챔피언 등극"
      : game?.phase === "character-submit"
        ? "캐릭터 제출"
        : game?.phase === "vacant-submit"
          ? "새 챔피언 등극"
          : game?.phase === "champion-main"
            ? "챔피언 메인 페이즈"
        : game?.phase === "effect-submit"
          ? "효과 카드 제출"
          : game?.phase === "reaction-open"
            ? "조커 응답"
            : game?.phase === "joker-select"
              ? "조커 선택"
              : game?.phase === "joker-reveal"
                ? "조커 공개 확인"
                : game?.phase === "battle-result"
                  ? "전투 결과"
                  : game?.phase === "game-over"
                    ? "게임 종료"
                    : "전투 계산 준비";
  const revealOwner = game?.players.find(
    (player) => player.id === game.jokerReveal?.ownerId,
  );
  const hasConfirmedReveal = Boolean(
    game?.jokerConfirmations.includes(roomSession.playerId),
  );
  const battleDisplay = game?.phase === "battle-result" ? game.lastBattle : null;
  const displayChampion =
    battleDisplay && battleDisplay.outcome !== "unopposed-ascension"
      ? battleDisplay.champion
      : game?.champion;
  const displayChallenger =
    battleDisplay && battleDisplay.outcome !== "unopposed-ascension"
      ? battleDisplay.challenger
      : game?.challenger;

  return (
    <main className="battle-shell">
      <div className="battle-orientation-notice" role="status">
        <strong>가로 화면으로 돌려주세요</strong>
        <span>전투 화면은 휴대전화 가로 방향에 맞춰져 있습니다.</span>
      </div>
      <header className="battle-header">
        <div className="battle-brand">
          <span aria-hidden="true">DC</span>
          <strong>DIY CARD BATTLE</strong>
        </div>
        <div className="battle-turn-label">
          <span>현재 턴</span>
          <strong>{currentPlayer?.name ?? "게임 준비 중"}</strong>
        </div>
        <button type="button" onClick={onBack}>
          방 나가기
        </button>
      </header>

      <section className="battle-field" aria-label="온라인 전투 필드">
        <aside className="battle-player-rail" aria-label="플레이어 목록">
          <h2>플레이어</h2>
          <div>
            {(game?.players ?? []).map((player) => {
              const isCurrent = player.id === game?.turnPlayerId;
              const isSelf = player.id === roomSession.playerId;
              const isChampion = player.id === game?.champion?.ownerId;

              return (
                <article
                  className={`battle-player ${isCurrent ? "is-current" : ""} ${
                    player.connected ? "" : "is-disconnected"
                  }`}
                  key={player.id}
                >
                  <span aria-hidden="true">P{player.turnOrder + 1}</span>
                  <div>
                    <strong>{player.name}</strong>
                    <small>
                      {!player.connected
                        ? "연결 끊김"
                        : player.eliminated
                        ? "탈락"
                        : isChampion
                          ? `챔피언${isSelf ? " · 나" : ""}`
                        : isCurrent
                          ? `${
                              game?.phase === "opening"
                                ? "첫 챔피언 선택"
                                : game?.phase === "vacant-submit"
                                  ? "새 챔피언 선택"
                                  : game?.phase === "champion-main"
                                    ? "챔피언 메인"
                                    : "도전자 차례"
                            }${isSelf ? " · 나" : ""}`
                          : `대기${isSelf ? " · 나" : ""}`}
                    </small>
                  </div>
                  <b>{player.life}</b>
                </article>
              );
            })}
          </div>
        </aside>

        <div className="battle-effect-row" aria-label="효과 카드 슬롯">
          {(game?.effectSlots ?? []).map((slot, index) => (
            <button
              className="battle-zone-card"
              key={index}
              type="button"
              disabled={!slot.card}
              onClick={() =>
                slot.card &&
                setInspectedCard({ card: slot.card, label: `효과 슬롯 ${index + 1}` })
              }
            >
              <span>효과 카드</span>
              <strong>{slot.card?.name ?? `슬롯 ${index + 1}`}</strong>
              <small>
                {slot.card ? `고정턴 ${slot.remainingFixedTurns}` : "비어 있음"}
              </small>
            </button>
          ))}
        </div>

        <div className="battle-pile-area" aria-label="카드 더미">
          <article className="battle-pile-card is-draw">
            <span>뽑기 더미</span>
            <strong>{game?.drawPileCount ?? 0}</strong>
            <small>
              {game
                ? game.discardRecycleUsed
                  ? "장 · 재순환 사용됨"
                  : "장 · 재순환 1회 남음"
                : "장"}
            </small>
          </article>
          <article className="battle-pile-card is-discard">
            <span>버린 더미</span>
            <strong>{game?.discardPileCount ?? 0}</strong>
            <small>장</small>
          </article>
        </div>

        <div className="battle-duel">
          <div className="battle-duel-slot">
            {displayChallenger ? (
              <OnlineFieldCard
                character={displayChallenger}
                role="도전자"
                damage={battleDisplay?.feedback.challengerDamage ?? 0}
                recovery={battleDisplay?.feedback.challengerRecovery ?? 0}
                onInspect={() =>
                  setInspectedCard({
                    card: displayChallenger.card,
                    label: "도전자",
                    currentHealth: displayChallenger.currentHealth,
                    maxHealth: displayChallenger.maxHealth,
                  })
                }
              />
            ) : (
              <EmptyFieldCard label="도전자 슬롯" />
            )}
          </div>
          <strong className="battle-versus">VS</strong>
          <div className="battle-duel-slot">
            {displayChampion ? (
              <OnlineFieldCard
                character={displayChampion}
                role="챔피언"
                winStreak={
                  battleDisplay && battleDisplay.outcome !== "champion-wins"
                    ? 0
                    : game.championWinStreak
                }
                damage={battleDisplay?.feedback.championDamage ?? 0}
                recovery={battleDisplay?.feedback.championRecovery ?? 0}
                onInspect={() =>
                  setInspectedCard({
                    card: displayChampion.card,
                    label: "챔피언",
                    currentHealth: displayChampion.currentHealth,
                    maxHealth: displayChampion.maxHealth,
                  })
                }
              />
            ) : (
              <EmptyFieldCard label="챔피언 공석" />
            )}
          </div>
        </div>

        <section
          className="battle-hand"
          aria-label={`${selfPlayer?.name ?? "내"} 손패`}
        >
          <header>
            <h2>손패</h2>
            <strong>{game?.yourHand.length ?? 0}/8</strong>
            {(game?.yourHand.length ?? 0) > 8 ? (
              <small>턴 종료 시 자동 정리</small>
            ) : null}
          </header>
          <div>
            {(game?.yourHand ?? []).map((card) => {
              const canSelect = Boolean(
                !actionBusy &&
                  selectableTypes.includes(card.type) &&
                  (!(
                    game?.phase === "opening" ||
                    game?.phase === "character-submit" ||
                    game?.phase === "vacant-submit" ||
                    game?.phase === "effect-submit"
                  ) || isMyTurn),
              );
              return (
                <button
                  className={`battle-hand-card ${
                    selectedCardId === card.instanceId ? "is-selected is-popout-source" : ""
                  } ${canSelect ? "" : "is-inspect-only"}`}
                  key={card.instanceId}
                  type="button"
                  aria-disabled={!canSelect}
                  onClick={(event) => {
                    setInspectedCard({
                      card,
                      label: "내 손패",
                      currentHealth: card.currentHealth,
                      maxHealth: card.effectiveMaxHealth,
                    });
                    if (canSelect) {
                      const rect = event.currentTarget.getBoundingClientRect();
                      setSelectedCardPopout({ left: rect.left, top: Math.max(4, rect.top - Math.min(34, rect.height * 0.35)), width: rect.width, height: rect.height });
                      setSelectedCardId(card.instanceId);
                    }
                  }}
                >
                  <span>{getOnlineCardType(card)}</span>
                  <strong>{card.name}</strong>
                  <small>{card.description}</small>
                  <b>
                    {card.type === "character"
                      ? `공 ${card.attack} · 체 ${card.currentHealth ?? card.effectiveMaxHealth}${card.currentHealth !== undefined ? `/${card.effectiveMaxHealth}` : ""}`
                      : card.type === "effect"
                        ? `지속 ${card.fixedTurns}턴`
                        : "조커 · 즉시"}
                  </b>
                </button>
              );
            })}
          </div>
        </section>

        {selectedCard && selectedCardPopout && typeof document !== "undefined" ? createPortal(<article className="battle-hand-card battle-hand-card-popout" aria-hidden="true" style={selectedCardPopout}>
          <span>{getOnlineCardType(selectedCard)}</span>
          <strong>{selectedCard.name}</strong>
          <b>{selectedCard.type === "character" ? `공 ${selectedCard.attack} · 체 ${selectedCard.currentHealth ?? selectedCard.effectiveMaxHealth}${selectedCard.currentHealth !== undefined ? `/${selectedCard.effectiveMaxHealth}` : ""}` : selectedCard.type === "effect" ? `지속 ${selectedCard.fixedTurns}턴` : "조커 · 즉시"}</b>
        </article>, document.body) : null}

        <aside className="battle-controls" aria-label="온라인 게임 상태">
          <span>현재 단계</span>
          <strong>
            {phaseLabel}
          </strong>
          {game?.phase === "opening" ||
          game?.phase === "character-submit" ||
          game?.phase === "vacant-submit" ? (
            <button
              className="battle-primary-action"
              type="button"
              disabled={
                actionBusy ||
                !isMyTurn ||
                selectedCard?.type !== "character"
              }
              onClick={() => void submitSelectedCharacter()}
            >
              {actionBusy
                ? "제출 중"
                : !isMyTurn
                  ? "현재 플레이어 대기"
                  : selectedCard?.type === "character"
                    ? game.phase === "opening"
                      ? "챔피언으로 제출"
                      : game.phase === "vacant-submit"
                        ? "새 챔피언으로 제출"
                      : "도전자로 제출"
                    : "캐릭터 선택"}
            </button>
          ) : null}
          {game?.phase === "effect-submit" ? (
            <>
              <button
                className="battle-primary-action"
                type="button"
                disabled={actionBusy || !isMyTurn || selectedCard?.type !== "effect"}
                onClick={() => submitEffect(selectedCard?.instanceId ?? null)}
              >
                {selectedCard?.type === "effect" ? "효과 카드 제출" : "효과 카드 선택"}
              </button>
              <button
                className="battle-reset-action"
                type="button"
                disabled={actionBusy || !isMyTurn}
                onClick={() => submitEffect(null)}
              >
                효과 없이 진행
              </button>
            </>
          ) : null}
          {game?.phase === "reaction-open" || game?.phase === "joker-select" ? (
            <small>하단 조커 응답 창을 확인하세요.</small>
          ) : null}
          {game?.phase === "joker-reveal" ? (
            <small>공개된 조커 능력을 읽고 확인을 누르세요.</small>
          ) : null}
          {game?.phase === "battle-result" ? (
            <>
              <small>
                {game.lastBattle?.outcome === "champion-wins"
                  ? "챔피언 승리"
                  : game.lastBattle?.outcome === "challenger-wins"
                    ? "도전자 승리"
                    : game.lastBattle?.outcome === "double-ko"
                      ? "동시 파괴"
                      : game.lastBattle?.outcome === "mutual-attack-disabled"
                        ? "양쪽 공격 불가"
                      : game.lastBattle?.outcome === "joker-destroyed-champion"
                        ? "조커로 챔피언 파괴"
                        : game.lastBattle?.outcome === "ability-destroyed-champion"
                          ? "필드 조작으로 챔피언 파괴"
                        : "무혈 등극"}
              </small>
              {game.champion?.ownerId === roomSession.playerId &&
              (game.lastBattle?.outcome === "champion-wins" ||
                game.lastBattle?.outcome === "challenger-wins") ? (
                <button
                  className="battle-reset-action"
                  type="button"
                  disabled={actionBusy}
                  onClick={withdrawChampionCard}
                >
                  챔피언 자진하차
                </button>
              ) : null}
            </>
          ) : null}
          {game?.phase === "champion-main" ? (
            <>
              <button
                className="battle-primary-action"
                type="button"
                disabled={actionBusy || !isMyTurn || game.championSwapUsed || selectedCard?.type !== "character"}
                onClick={swapChampionCard}
              >
                {game.championSwapUsed ? "이번 턴 교체 완료" : selectedCard?.type === "character" ? "챔피언 교체" : "교체할 캐릭터 선택"}
              </button>
              <button
                className="battle-primary-action"
                type="button"
                disabled={actionBusy || !isMyTurn || selectedCard?.type !== "effect"}
                onClick={submitChampionEffect}
              >
                {selectedCard?.type === "effect" ? "효과 카드 제출" : "사용할 효과 선택"}
              </button>
              <button
                className="battle-reset-action"
                type="button"
                disabled={actionBusy || !isMyTurn}
                onClick={finishChampionTurn}
              >
                {isMyTurn ? "효과 없이 조커 확인" : "챔피언 행동 대기"}
              </button>
            </>
          ) : null}
          {game?.phase === "game-over" ? (
            <small>
              {game.players
                .filter((player) =>
                  (game.winnerPlayerIds ?? []).includes(player.id),
                )
                .map((player) => player.name)
                .join(", ") || "승자 없음"}
              {(game.winnerPlayerIds?.length ?? 0) > 1 ? " 공동 승리" : " 승리"}
            </small>
          ) : null}
          {game?.phaseEndsAt ? (
            <div className="battle-turn-progress" aria-label={`남은 시간 ${Math.ceil(remainingMs / 1000)}초`}>
              <i style={{ width: `${remainingPercent}%` }} />
            </div>
          ) : null}
          <small className="battle-connection-state">
            {connectionError || `방 ${room.code} · 1초마다 동기화`}
          </small>
        </aside>

        {game?.phase === "reaction-open" || game?.phase === "joker-select" ? (
          <aside className="battle-reaction-window" aria-live="polite">
            <div>
              <strong>
                {game.phase === "reaction-open"
                  ? "조커 카드를 내시겠습니까?"
                  : isReactionClaimant
                    ? "낼 조커 카드를 고르세요."
                    : `${game.players.find((player) => player.id === game.reactionClaimedBy)?.name ?? "다른 플레이어"} 선택 중`}
              </strong>
              <small>{Math.ceil(remainingMs / 1000)}초</small>
            </div>
            {game.phase === "reaction-open" ? (
              <button
                type="button"
                disabled={
                  actionBusy ||
                  !selfPlayer?.connected ||
                  !game.yourHand.some((card) => card.type === "joker") ||
                  game.reactionBlockedPlayerIds.includes(roomSession.playerId)
                }
                onClick={claimReaction}
              >
                조커 사용
              </button>
            ) : isReactionClaimant ? (
              <button
                type="button"
                disabled={actionBusy || selectedCard?.type !== "joker"}
                onClick={submitJoker}
              >
                {selectedCard?.type === "joker" ? "선택한 조커 제출" : "손패에서 조커 선택"}
              </button>
            ) : null}
            <div className="battle-reaction-gauge" aria-hidden="true">
              <i style={{ width: `${remainingPercent}%` }} />
            </div>
          </aside>
        ) : null}

        {game?.phase === "joker-reveal" && game.jokerReveal ? (
          <section
            className="battle-joker-reveal"
            aria-label="공개된 조커 카드"
            aria-live="assertive"
          >
            <article
              className="battle-joker-reveal-card"
              key={game.jokerReveal.card.instanceId}
            >
              <header>
                <span>{revealOwner?.name ?? "플레이어"}의 조커</span>
                <strong>{getOnlineCardType(game.jokerReveal.card)}</strong>
              </header>
              <div>
                <span aria-hidden="true">J</span>
                <h2>{game.jokerReveal.card.name}</h2>
                <p>{game.jokerReveal.card.description}</p>
              </div>
            </article>
            <div className="battle-joker-confirmation">
              <strong>
                확인 {game.jokerConfirmations.length}/{game.jokerConfirmationRequired}
              </strong>
              <button
                type="button"
                disabled={actionBusy || hasConfirmedReveal || !selfPlayer?.connected}
                onClick={confirmJoker}
              >
                {hasConfirmedReveal ? "확인 완료" : "능력 확인"}
              </button>
            </div>
          </section>
        ) : null}

        <button
          className="battle-log-toggle"
          type="button"
          aria-expanded={logOpen}
          onClick={() => setLogOpen((current) => !current)}
        >
          진행 기록 <b>{game?.logs.length ?? 0}</b>
        </button>

        {!logOpen && visibleRecentNotices.length > 0 ? (
          <aside className="battle-recent-log" aria-live="polite">
            <strong>최근 진행</strong>
            <ol>
              {visibleRecentNotices.map((notice) => (
                <li key={notice.id}>{notice.message}</li>
              ))}
            </ol>
          </aside>
        ) : null}

        {logOpen ? (
          <section className="battle-log-panel" aria-live="polite">
            <header>
              <h2>진행 기록</h2>
              <button type="button" onClick={() => setLogOpen(false)}>
                닫기
              </button>
            </header>
            <ol>
              {(game?.logs ?? []).map((log, index) => (
                <li key={`${index}-${log}`}>{log}</li>
              ))}
            </ol>
          </section>
        ) : null}

        {abilityChoice ? (
          <div className="battle-card-detail-backdrop" role="presentation">
            <section className="battle-ability-choice" role="dialog" aria-modal="true" aria-labelledby="ability-choice-title">
              <header>
                <div>
                  <span>능력 대상 지정</span>
                  <h2 id="ability-choice-title">{abilityChoice.title}</h2>
                </div>
                <b>{abilityChoiceIds.length}/{abilityChoice.requiredCount}</b>
              </header>
              <p>{abilityChoice.instruction}</p>
              <div className="battle-ability-choice-list">
                {abilityChoice.candidates.map((candidate) => {
                  const selected = abilityChoiceIds.includes(candidate.id);
                  return (
                    <button
                      type="button"
                      key={candidate.id}
                      className={selected ? "is-selected" : ""}
                      aria-pressed={selected}
                      onClick={() => setAbilityChoiceIds((current) => {
                        if (current.includes(candidate.id)) return current.filter((id) => id !== candidate.id);
                        if (abilityChoice.requiredCount === 1) return [candidate.id];
                        return current.length < abilityChoice.requiredCount ? [...current, candidate.id] : current;
                      })}
                    >
                      <strong>{candidate.label}</strong>
                      <span>{candidate.detail}</span>
                    </button>
                  );
                })}
              </div>
              <footer>
                <button type="button" onClick={() => { setAbilityChoice(null); setAbilityChoiceIds([]); }}>취소</button>
                <button type="button" disabled={abilityChoiceIds.length !== abilityChoice.requiredCount} onClick={confirmAbilityChoice}>선택 완료</button>
              </footer>
            </section>
          </div>
        ) : null}

        {inspectedCard ? (
          <div
            className="battle-card-detail-backdrop"
            role="presentation"
            onClick={() => setInspectedCard(null)}
          >
            <section
              className="battle-card-detail"
              role="dialog"
              aria-modal="true"
              aria-label={`${inspectedCard.card.name} 카드 상세`}
              onClick={(event) => event.stopPropagation()}
            >
              <article className="battle-card-detail-preview">
                <header>
                  <span>{getOnlineCardType(inspectedCard.card)}</span>
                  <strong>{inspectedCard.label}</strong>
                </header>
                <div>
                  <span aria-hidden="true">
                    {inspectedCard.card.type === "character"
                      ? "C"
                      : inspectedCard.card.type === "effect"
                        ? "E"
                        : "J"}
                  </span>
                  <h2>{inspectedCard.card.name}</h2>
                </div>
              </article>
              <div className="battle-card-detail-text">
                <header>
                  <span>카드 상세</span>
                  <button type="button" onClick={() => setInspectedCard(null)}>
                    닫기
                  </button>
                </header>
                <h2>{inspectedCard.card.name}</h2>
                <section className="battle-card-detail-section">
                  <strong>카드 설명</strong>
                  <p>{inspectedCard.card.description || "설명 없음"}</p>
                </section>
                <section className="battle-card-detail-section is-ability">
                  <strong>능력</strong>
                  <p>{getOnlineCardAbilityText(inspectedCard.card)}</p>
                </section>
                <dl>
                  {inspectedCard.card.type === "character" ? (
                    <>
                      <div>
                        <dt>공격력</dt>
                        <dd>{inspectedCard.card.attack}</dd>
                      </div>
                      <div>
                        <dt>체력</dt>
                        <dd>
                          {inspectedCard.currentHealth ?? inspectedCard.card.effectiveMaxHealth}
                          {inspectedCard.currentHealth !== undefined
                            ? ` / ${inspectedCard.maxHealth}`
                            : ""}
                        </dd>
                      </div>
                    </>
                  ) : inspectedCard.card.type === "effect" ? (
                    <div>
                      <dt>고정턴</dt>
                      <dd>{inspectedCard.card.fixedTurns}</dd>
                    </div>
                  ) : (
                    <div>
                      <dt>처리</dt>
                      <dd>확인 후 버린 카드 더미로 이동</dd>
                    </div>
                  )}
                </dl>
              </div>
            </section>
          </div>
        ) : null}
      </section>
    </main>
  );
}

function DemoGameplayScreen({ onBack }: { onBack: () => void }) {
  const [state, setState] = useState<DemoState>(createDemoState);
  const [feedback, setFeedback] = useState<BattleFeedback | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const battleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (battleTimerRef.current) {
        clearTimeout(battleTimerRef.current);
      }
    };
  }, []);

  const selectChallenger = (card: DemoCard) => {
    if (state.phase === "resolving" || state.phase === "result") {
      return;
    }

    const maxHealth = calculateEffectiveHealth(card.health);
    setState((current) => ({
      ...current,
      selectedCardId: card.instanceId,
      challenger: {
        card,
        ownerId: card.ownerId,
        maxHealth,
        currentHealth: maxHealth,
      },
      phase: "ready",
      logs: [`${card.name}을(를) 도전자 자리에 놓았습니다.`, "전투 시작을 누르세요."],
    }));
  };

  const startBattle = () => {
    if (!state.champion || !state.challenger || state.phase !== "ready") {
      return;
    }

    const championBefore = state.champion;
    const challengerBefore = state.challenger;
    const fieldResult = resolveFieldBattle({
      champion: championBefore,
      challenger: challengerBefore,
      discardPile: state.discardPile,
    });
    const consequences = applyBattleConsequences({
      players: state.players,
      battle: fieldResult.battle,
      championWinStreak: state.championWinStreak,
    });
    const outcomeText = ({
      "champion-wins": "챔피언이 자리를 지켰습니다.",
      "challenger-wins": "도전자가 새로운 챔피언이 되었습니다.",
      "double-ko": "두 카드가 동시에 파괴되어 챔피언 자리가 비었습니다.",
    } as const)[fieldResult.battle.outcome as "champion-wins" | "challenger-wins" | "double-ko"];
    const damageLogs = fieldResult.battle.lifeDamage.map(
      (entry: { playerId: string; amount: number }) => {
        const player = state.players.find((item) => item.id === entry.playerId);
        return `${player?.name ?? entry.playerId} 생명력 −${entry.amount}`;
      },
    );
    const championRecovery = fieldResult.battle.champion.recoveredHealth;
    const challengerRecovery = fieldResult.battle.challenger.recoveredHealth;

    setFeedback({
      championDamage: Math.min(
        championBefore.currentHealth,
        challengerBefore.card.attack * fieldResult.battle.rounds,
      ),
      challengerDamage: Math.min(
        challengerBefore.currentHealth,
        championBefore.card.attack * fieldResult.battle.rounds,
      ),
      championRecovery,
      challengerRecovery,
    });
    setState((current) => ({
      ...current,
      phase: "resolving",
      logs: ["챔피언과 도전자가 피해를 주고받습니다."],
    }));

    const feedbackDuration = championRecovery > 0 || challengerRecovery > 0 ? 2100 : 1050;

    battleTimerRef.current = setTimeout(() => {
      setState((current) => ({
        ...current,
        players: consequences.players as DemoPlayer[],
        champion: fieldResult.champion as DemoCharacter | null,
        challenger: null,
        hand: current.hand.filter(
          (card) => card.instanceId !== current.selectedCardId,
        ),
        discardPile: fieldResult.discardPile as DemoCard[],
        selectedCardId: null,
        championWinStreak: consequences.championWinStreak,
        phase: "result",
        logs: [
          `${fieldResult.battle.rounds}라운드 만에 전투가 끝났습니다.`,
          outcomeText,
          ...(championRecovery > 0
            ? [`챔피언 체력 +${championRecovery} 회복`]
            : []),
          ...(challengerRecovery > 0
            ? [`도전자 체력 +${challengerRecovery} 회복`]
            : []),
          ...damageLogs,
          ...(consequences.splashDamage.length > 0
            ? ["왕관의 무게: 관전자 생명력 −2"]
            : []),
        ],
      }));
      setFeedback(null);
      battleTimerRef.current = null;
    }, feedbackDuration);
  };

  const resetBattle = () => {
    if (battleTimerRef.current) {
      clearTimeout(battleTimerRef.current);
      battleTimerRef.current = null;
    }
    setFeedback(null);
    setLogOpen(false);
    setState(createDemoState());
  };

  const roleForPlayer = (player: DemoPlayer) => {
    if (state.champion?.ownerId === player.id) {
      return "챔피언";
    }
    if (player.id === "p2" && state.phase === "resolving") {
      return "전투 중";
    }
    if (player.id === "p2" && state.phase !== "result") {
      return "도전자 차례";
    }
    return player.eliminated ? "탈락" : "대기";
  };

  const phaseText = {
    choose: "도전자 선택",
    ready: "전투 준비",
    resolving: "피해 계산",
    result: "전투 결과",
  }[state.phase];

  return (
    <main className="battle-shell">
      <header className="battle-header">
        <div className="battle-brand">
          <span aria-hidden="true">DC</span>
          <strong>DIY CARD BATTLE</strong>
        </div>
        <div className="battle-turn-label">
          <span>현재 턴</span>
          <strong>플레이어 2</strong>
        </div>
        <button type="button" onClick={onBack}>
          시작 화면으로
        </button>
      </header>

      <section className="battle-field" aria-label="전투 필드">
        <aside className="battle-player-rail" aria-label="플레이어 목록">
          <h2>플레이어</h2>
          <div>
            {state.players.map((player) => (
              <article
                className={`battle-player ${
                  player.id === "p2" ? "is-current" : ""
                }`}
                key={player.id}
              >
                <span aria-hidden="true">P{player.turnOrder + 1}</span>
                <div>
                  <strong>{player.name}</strong>
                  <small>{roleForPlayer(player)}</small>
                </div>
                <b>{player.life}</b>
              </article>
            ))}
          </div>
        </aside>

        <div className="battle-effect-row" aria-label="효과 카드 슬롯">
          <article className="battle-zone-card">
            <span>효과 카드</span>
            <strong>슬롯 1</strong>
            <small>비어 있음</small>
          </article>
          <article className="battle-zone-card">
            <span>효과 카드</span>
            <strong>슬롯 2</strong>
            <small>비어 있음</small>
          </article>
        </div>

        <div className="battle-pile-area" aria-label="카드 더미">
          <article className="battle-pile-card is-draw">
            <span>뽑기 더미</span>
            <strong>18</strong>
            <small>장</small>
          </article>
          <article className="battle-pile-card is-discard">
            <span>버린 더미</span>
            <strong>{state.discardPile.length}</strong>
            <small>장</small>
          </article>
        </div>

        <div className="battle-duel">
          <div className="battle-duel-slot">
            {state.challenger ? (
              <FieldCard
                character={state.challenger}
                role="도전자"
                damage={feedback?.challengerDamage}
                recovery={feedback?.challengerRecovery}
              />
            ) : (
              <EmptyFieldCard label="도전자 슬롯" />
            )}
          </div>
          <strong className="battle-versus">VS</strong>
          <div className="battle-duel-slot">
            {state.champion ? (
              <FieldCard
                character={state.champion}
                role="챔피언"
                winStreak={state.championWinStreak}
                damage={feedback?.championDamage}
                recovery={feedback?.championRecovery}
              />
            ) : (
              <EmptyFieldCard label="챔피언 공석" />
            )}
          </div>
        </div>

        <section className="battle-hand" aria-label="플레이어 2 손패">
          <header>
            <h2>손패</h2>
            <strong>{state.hand.length}/8</strong>
          </header>
          <div>
            {state.hand.map((card) => (
              <button
                className={`battle-hand-card ${
                  state.selectedCardId === card.instanceId ? "is-selected" : ""
                }`}
                key={card.instanceId}
                type="button"
                disabled={state.phase === "resolving" || state.phase === "result"}
                onClick={() => selectChallenger(card)}
              >
                <span>{card.grade}성 캐릭터</span>
                <strong>{card.name}</strong>
                <small>{card.note}</small>
                <b>
                  공격 {card.attack} · 체력 {calculateEffectiveHealth(card.health)}
                </b>
              </button>
            ))}
          </div>
        </section>

        <aside className="battle-controls" aria-label="전투 조작">
          <span>현재 단계</span>
          <strong>{phaseText}</strong>
          <button
            className="battle-primary-action"
            type="button"
            disabled={state.phase !== "ready"}
            onClick={startBattle}
          >
            {state.phase === "resolving"
              ? "계산 중"
              : state.phase === "result"
                ? "전투 완료"
                : "전투 시작"}
          </button>
          <button
            className="battle-reset-action"
            type="button"
            onClick={resetBattle}
          >
            다시 하기
          </button>
        </aside>

        <button
          className="battle-log-toggle"
          type="button"
          aria-expanded={logOpen}
          onClick={() => setLogOpen((current) => !current)}
        >
          진행 기록 <b>{state.logs.length}</b>
        </button>

        {logOpen ? (
          <section className="battle-log-panel" aria-live="polite">
            <header>
              <h2>진행 기록</h2>
              <button type="button" onClick={() => setLogOpen(false)}>
                닫기
              </button>
            </header>
            <ol>
              {state.logs.map((log, index) => (
                <li key={`${index}-${log}`}>{log}</li>
              ))}
            </ol>
          </section>
        ) : null}
      </section>
    </main>
  );
}

export default function GameplayScreen({
  onBack,
  roomSession = null,
}: {
  onBack: () => void;
  roomSession?: RoomSession | null;
}) {
  if (roomSession) {
    return <OnlineGameplayScreen roomSession={roomSession} onBack={onBack} />;
  }

  return <DemoGameplayScreen onBack={onBack} />;
}
