"use client";

import { useEffect, useState } from "react";

import {
  createDefaultTestDeckDraft,
  DEFAULT_TEST_DECK_ID,
} from "../lib/game/default-deck.mjs";
import GameplayScreen from "./gameplay";
import CardWorkshop from "./card-workshop";
import PlayerHelp from "./player-help";
import { finalizeDeckDrafts, generateCardFromDraft, getCardAiStatus, type GeminiUsage } from "./card-client";
import {
  createOnlineRoom,
  getOnlineRoom,
  joinOnlineRoom,
  leaveOnlineRoom,
  setOnlinePlayerReady,
  startOnlineGame,
  type RoomSession,
  type RoomSnapshot,
} from "./room-client";

type Screen = "home" | "create" | "library" | "deck" | "host" | "join" | "play";
type HighGradeType = "character" | "effect";
type GeneratedCard = {
  id: string;
  slotId: string;
  name: string;
  type: "character" | "effect" | "joker";
  grade?: number | null;
  description: string;
  creationText?: string;
  imageUrl?: string;
  attack?: number;
  health?: number;
  effectiveMaxHealth?: number;
  fixedTurns?: number;
  creationDiagnostics?: {
    abilities?: Array<{ programId: string; sourceText: string; formula: string; score: number }>;
    summary?: string;
    exceededBy?: number;
  };
};
type CardSlot = {
  id: string;
  pool: "public" | "private";
  grade: string;
  type: string;
  copies: number;
  note: string;
};
type DeckDraft = {
  id: string;
  name: string;
  sixStarType: HighGradeType | null;
  drafts: Record<string, string>;
  descriptions: Record<string, string>;
  images: Record<string, string>;
  completedSlotIds: string[];
  generatedCards: Record<string, GeneratedCard>;
  builtIn?: boolean;
};

const DECK_STORAGE_KEY = "diy-card-game:decks:v1";

function isDeckDraft(value: unknown): value is DeckDraft {
  if (!value || typeof value !== "object") {
    return false;
  }

  const deck = value as Partial<DeckDraft>;
  return (
    typeof deck.id === "string" &&
    typeof deck.name === "string" &&
    (deck.sixStarType === null ||
      deck.sixStarType === "character" ||
      deck.sixStarType === "effect") &&
    Boolean(deck.drafts) &&
    typeof deck.drafts === "object" &&
    !Array.isArray(deck.drafts) &&
    Object.values(deck.drafts).every((description) =>
      typeof description === "string"
    ) &&
    (deck.descriptions === undefined || (typeof deck.descriptions === "object" && deck.descriptions !== null && !Array.isArray(deck.descriptions) && Object.values(deck.descriptions).every((description) => typeof description === "string"))) &&
    (deck.images === undefined || (typeof deck.images === "object" && deck.images !== null && !Array.isArray(deck.images) && Object.values(deck.images).every((image) => typeof image === "string"))) &&
    Array.isArray(deck.completedSlotIds) &&
    deck.completedSlotIds.every((slotId) => typeof slotId === "string") &&
    (deck.generatedCards === undefined || (typeof deck.generatedCards === "object" && deck.generatedCards !== null && !Array.isArray(deck.generatedCards))) &&
    (deck.builtIn === undefined || typeof deck.builtIn === "boolean")
  );
}

function createDefaultDeck(): DeckDraft {
  return { ...(createDefaultTestDeckDraft() as DeckDraft), descriptions: {}, images: {}, generatedCards: {} };
}

function createDeck(number: number): DeckDraft {
  return {
    id: `deck-${number}`,
    name: `덱 ${number}`,
    sixStarType: null,
    drafts: {},
    descriptions: {},
    images: {},
    completedSlotIds: [],
    generatedCards: {},
  };
}

function readStoredDeckState() {
  const defaultState: {
    decks: DeckDraft[];
    activeDeckId: string | null;
  } = {
    decks: [createDefaultDeck()],
    activeDeckId: DEFAULT_TEST_DECK_ID,
  };

  try {
    const storedValue = window.localStorage.getItem(DECK_STORAGE_KEY);
    if (!storedValue) {
      return defaultState;
    }

    const storedState = JSON.parse(storedValue) as {
      decks?: unknown;
      activeDeckId?: unknown;
    };
    const userDecks = Array.isArray(storedState.decks)
      ? storedState.decks
          .filter(isDeckDraft)
          .map((deck) => ({ ...deck, descriptions: deck.descriptions ?? {}, images: deck.images ?? {}, generatedCards: deck.generatedCards ?? {} }))
          .filter((deck) => deck.id !== DEFAULT_TEST_DECK_ID)
      : [];
    const decks = [createDefaultDeck(), ...userDecks];

    const activeDeckId =
      typeof storedState.activeDeckId === "string" &&
      decks.some((deck) => deck.id === storedState.activeDeckId)
        ? storedState.activeDeckId
        : decks[0].id;

    return { decks, activeDeckId };
  } catch {
    return defaultState;
  }
}

async function optimizeCardImage(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("이미지 파일만 선택할 수 있습니다.");
  const source = await createImageBitmap(file);
  const maxSide = 900;
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
  source.close();
  for (const quality of [0.78, 0.66, 0.54, 0.42]) {
    const imageUrl = canvas.toDataURL("image/webp", quality);
    if (imageUrl.length <= 450_000) return imageUrl;
  }
  throw new Error("이미지가 너무 큽니다. 더 작은 이미지를 선택해주세요.");
}

const screenContent = {
  host: {
    eyebrow: "NEW ROOM",
    title: "방 만들기",
    description: "함께 플레이할 게임 방을 준비하는 공간입니다.",
  },
  join: {
    eyebrow: "JOIN ROOM",
    title: "방 입장",
    description: "초대받은 게임 방으로 들어가는 공간입니다.",
  },
};

const cardSlots: CardSlot[] = [
  {
    id: "public-character-3",
    pool: "public",
    grade: "3성",
    type: "캐릭터",
    copies: 2,
    note: "1장 설계 · 1장 복제",
  },
  {
    id: "public-character-4",
    pool: "public",
    grade: "4성",
    type: "캐릭터",
    copies: 1,
    note: "1장 설계 · 복제 없음",
  },
  {
    id: "public-effect-3",
    pool: "public",
    grade: "3성",
    type: "효과",
    copies: 2,
    note: "1장 설계 · 1장 복제",
  },
  {
    id: "public-joker",
    pool: "public",
    grade: "등급 없음",
    type: "공용 조커",
    copies: 2,
    note: "1장 설계 · 1장 복제",
  },
  {
    id: "private-grade-6",
    pool: "private",
    grade: "6성",
    type: "캐릭터 또는 효과",
    copies: 1,
    note: "둘 중 하나 선택 · 복제 없음",
  },
  {
    id: "private-grade-5",
    pool: "private",
    grade: "5성",
    type: "6성과 반대 종류",
    copies: 2,
    note: "1장 설계 · 1장 복제",
  },
  {
    id: "private-joker",
    pool: "private",
    grade: "등급 없음",
    type: "개인 조커",
    copies: 2,
    note: "1장 설계 · 1장 복제",
  },
];

function Brand() {
  return (
    <div className="brand" aria-label="DIY 카드게임">
      <span className="brand-mark" aria-hidden="true">DC</span>
      <span>DIY CARD BATTLE</span>
    </div>
  );
}

function SlotButton({
  slot,
  selected,
  complete,
  onSelect,
}: {
  slot: CardSlot;
  selected: boolean;
  complete: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      className={`slot-button${selected ? " is-selected" : ""}${complete ? " is-complete" : ""}`}
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
    >
      <span className="slot-grade">{slot.grade}</span>
      <span className="slot-main">
        <strong>{slot.type}</strong>
        <small>{slot.note}</small>
      </span>
      <span className="slot-copies">×{slot.copies}</span>
      {complete && (
        <span className="slot-completion">
          <i aria-hidden="true" />
          제작 완료
        </span>
      )}
    </button>
  );
}

function LegacyCreateScreen({ onBack }: { onBack: () => void }) {
  const [selectedSlotId, setSelectedSlotId] = useState(cardSlots[0].id);
  const [decks, setDecks] = useState<DeckDraft[]>([createDefaultDeck()]);
  const [activeDeckId, setActiveDeckId] = useState(DEFAULT_TEST_DECK_ID);
  const [storageReady, setStorageReady] = useState(false);
  const [generationBusy, setGenerationBusy] = useState(false);
  const [generationError, setGenerationError] = useState<string[]>([]);
  const [generationRetrySeconds, setGenerationRetrySeconds] = useState(0);
  const [cardAiMode, setCardAiMode] = useState<"development" | "live">("development");
  const [geminiUsage, setGeminiUsage] = useState<GeminiUsage>({ total: 0, succeeded: 0, failed: 0, rateLimited: 0, startedAt: 0 });
  const refreshCardAiStatus = () => getCardAiStatus().then((status) => {
    setCardAiMode(status.aiMode);
    setGeminiUsage(status.geminiUsage);
  }).catch(() => {});
  const activeDeck =
    decks.find((deck) => deck.id === activeDeckId) ?? decks[0];
  const sixStarType = activeDeck.sixStarType;
  const drafts = activeDeck.drafts;
  const updateActiveDeck = (update: (deck: DeckDraft) => DeckDraft) => {
    if (activeDeck.builtIn) {
      return;
    }

    setDecks((currentDecks) =>
      currentDecks.map((deck) =>
        deck.id === activeDeck.id ? update(deck) : deck,
      ),
    );
  };
  const addDeck = () => {
    const nextDeckNumber =
      decks.reduce((highestNumber, deck) => {
        const matchedNumber = Number(deck.id.match(/^deck-(\d+)$/)?.[1] ?? 0);
        return Math.max(highestNumber, matchedNumber);
      }, 0) + 1;
    const newDeck = createDeck(nextDeckNumber);
    setDecks((currentDecks) => [...currentDecks, newDeck]);
    setActiveDeckId(newDeck.id);
    setSelectedSlotId(cardSlots[0].id);
  };

  useEffect(() => {
    let cancelled = false;
    const storedState = readStoredDeckState();

    queueMicrotask(() => {
      if (cancelled) {
        return;
      }

      if (storedState.decks.length > 0 && storedState.activeDeckId) {
        setDecks(storedState.decks);
        setActiveDeckId(storedState.activeDeckId);
      }
      setStorageReady(true);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!storageReady) {
      return;
    }

    try {
      window.localStorage.setItem(
        DECK_STORAGE_KEY,
        JSON.stringify({ decks, activeDeckId }),
      );
    } catch {
      // 브라우저 저장소를 사용할 수 없어도 현재 화면 작업은 유지합니다.
    }
  }, [activeDeckId, decks, storageReady]);

  useEffect(() => {
    let cancelled = false;
    getCardAiStatus().then((status) => {
      if (!cancelled) {
        setCardAiMode(status.aiMode);
        setGeminiUsage(status.geminiUsage);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const resolvedCardSlots = cardSlots.map((slot) => {
    if (!sixStarType || !slot.id.startsWith("private-grade")) {
      return slot;
    }

    const sixStarLabel = sixStarType === "character" ? "캐릭터" : "효과";
    const fiveStarLabel = sixStarType === "character" ? "효과" : "캐릭터";

    if (slot.id === "private-grade-6") {
      return {
        ...slot,
        type: sixStarLabel,
        note: "종류 선택 완료 · 복제 없음",
      };
    }

    if (slot.id === "private-grade-5") {
      return {
        ...slot,
        type: fiveStarLabel,
        note: "6성과 반대 종류 · 1장 복제",
      };
    }

    return slot;
  });
  const selectedSlot =
    resolvedCardSlots.find((slot) => slot.id === selectedSlotId) ??
    resolvedCardSlots[0];
  const publicSlots = resolvedCardSlots.filter(
    (slot) => slot.pool === "public",
  );
  const privateSlots = resolvedCardSlots.filter(
    (slot) => slot.pool === "private",
  );
  const isHighGradeSlot =
    selectedSlot.id === "private-grade-6" ||
    selectedSlot.id === "private-grade-5";
  const completedCount = activeDeck.completedSlotIds.length;
  const selectedDraft = drafts[selectedSlot.id] ?? "";
  const selectedDescription = activeDeck.descriptions[selectedSlot.id] ?? "";
  const selectedImage = activeDeck.images[selectedSlot.id] ?? "";
  const selectedCreationText = `${selectedDraft.trim()}\n설명: ${selectedDescription.trim()}`.trim();
  const selectedGeneratedCard = activeDeck.generatedCards[selectedSlot.id];
  const selectedRequestedType: HighGradeType | undefined = isHighGradeSlot && sixStarType
    ? selectedSlot.id === "private-grade-6"
      ? sixStarType
      : sixStarType === "character" ? "effect" : "character"
    : undefined;

  const generateSelectedCard = async (automaticRetry = 0) => {
    if (activeDeck.builtIn || generationBusy) return;
    setGenerationError([]);
    if (!selectedDraft.trim()) {
      setGenerationError(["카드 설명을 입력해주세요."]);
      return;
    }
    if (isHighGradeSlot && !selectedRequestedType) {
      setGenerationError(["먼저 6성 카드 종류를 선택해주세요."]);
      return;
    }
    setGenerationBusy(true);
    try {
      const result = await generateCardFromDraft({
        slot: selectedSlot.id,
        draftText: selectedCreationText,
        ...(selectedRequestedType ? { requestedType: selectedRequestedType } : {}),
      });
      if (!result.accepted || !result.card) {
        if (result.error?.code === "GEMINI_RATE_LIMITED" && automaticRetry < 1) {
          const waitSeconds = Math.max(1, Math.min(120, result.error.retryAfterSeconds ?? 60));
          setGenerationError([`요청 한도에 도달했습니다. ${waitSeconds}초 뒤 자동으로 다시 시도합니다.`]);
          for (let remaining = waitSeconds; remaining > 0; remaining -= 1) {
            setGenerationRetrySeconds(remaining);
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
          setGenerationRetrySeconds(0);
          setGenerationBusy(false);
          await generateSelectedCard(automaticRetry + 1);
          return;
        }
        if (result.error?.code === "GEMINI_RATE_LIMITED") {
          setGenerationError(["요청 한도가 계속 초과되고 있습니다. 잠시 후 다시 시도해주세요. 반복되면 Gemini 유료 한도 전환을 검토해주세요."]);
          return;
        }
        setGenerationError(result.error?.reasons ?? ["카드를 확정하지 못했습니다."]);
        return;
      }
      const card = { ...(result.card as GeneratedCard), ...(selectedImage ? { imageUrl: selectedImage } : {}) };
      updateActiveDeck((deck) => ({
        ...deck,
        generatedCards: { ...deck.generatedCards, [selectedSlot.id]: card },
      }));
    } catch (error) {
      setGenerationError([error instanceof Error ? error.message : "카드 생성 중 오류가 발생했습니다."]);
    } finally {
      setGenerationBusy(false);
      void refreshCardAiStatus();
    }
  };

  const finalizeWholeDeck = async (automaticRetry = 0) => {
    if (activeDeck.builtIn || generationBusy) return;
    const missing = resolvedCardSlots.find((slot) => !String(drafts[slot.id] ?? "").trim());
    if (missing) {
      setSelectedSlotId(missing.id);
      setGenerationError(["최종 검증 전에 7개 슬롯의 설명을 모두 입력해주세요."]);
      return;
    }
    if (!sixStarType) {
      setSelectedSlotId("private-grade-6");
      setGenerationError(["최종 검증 전에 6성 카드 종류를 선택해주세요."]);
      return;
    }
    const deckDrafts = resolvedCardSlots.map((slot) => ({
      slot: slot.id,
      draftText: `${String(drafts[slot.id] ?? "").trim()}\n설명: ${String(activeDeck.descriptions[slot.id] ?? "").trim()}`.trim(),
      ...(slot.id === "private-grade-6" ? { requestedType: sixStarType } : {}),
      ...(slot.id === "private-grade-5" ? { requestedType: sixStarType === "character" ? "effect" as const : "character" as const } : {}),
    }));
    setGenerationBusy(true);
    setGenerationError([]);
    try {
      const response = await finalizeDeckDrafts(deckDrafts);
      if (response.error?.code === "GEMINI_RATE_LIMITED" && automaticRetry < 1) {
        const waitSeconds = Math.max(1, Math.min(120, response.error.retryAfterSeconds ?? 60));
        setGenerationError([`최종 검증 요청 한도에 도달했습니다. ${waitSeconds}초 뒤 자동으로 다시 시도합니다.`]);
        for (let remaining = waitSeconds; remaining > 0; remaining -= 1) {
          setGenerationRetrySeconds(remaining);
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        setGenerationRetrySeconds(0);
        setGenerationBusy(false);
        await finalizeWholeDeck(automaticRetry + 1);
        return;
      }
      if (response.error?.code === "GEMINI_RATE_LIMITED") {
        setGenerationError(["최종 검증 한도가 계속 초과됩니다. 잠시 후 다시 시도하고, 반복되면 유료 한도 전환을 검토해주세요."]);
        return;
      }
      if (response.error) {
        setGenerationError(response.error.reasons);
        return;
      }
      const results = response.results ?? [];
      const cards = Object.fromEntries(results.filter((result) => result.accepted && result.card).map((result) => [result.slot, { ...(result.card as GeneratedCard), ...(activeDeck.images[result.slot] ? { imageUrl: activeDeck.images[result.slot] } : {}) }]));
      updateActiveDeck((deck) => ({
        ...deck,
        generatedCards: { ...deck.generatedCards, ...cards },
        completedSlotIds: resolvedCardSlots.filter((slot) => cards[slot.id]).map((slot) => slot.id),
      }));
      const failed = results.find((result) => !result.accepted);
      if (failed) {
        setSelectedSlotId(failed.slot);
        setGenerationError(failed.error?.reasons ?? ["일부 카드를 확정하지 못했습니다."]);
      }
    } catch (error) {
      setGenerationError([error instanceof Error ? error.message : "최종 덱 검증 중 오류가 발생했습니다."]);
    } finally {
      setGenerationBusy(false);
      void refreshCardAiStatus();
    }
  };

  return (
    <main className="creation-shell" aria-labelledby="creation-title">
      <header className="creation-topbar">
        <Brand />
        <button className="creation-back-button" type="button" onClick={onBack}>
          <span aria-hidden="true">←</span>
          뒤로 가기
        </button>
      </header>

      <section className="creation-page">
        <div className="creation-heading">
          <div>
            <span className="eyebrow">CARD WORKSHOP</span>
            <h1 id="creation-title">카드 제작</h1>
            <p>여러 덱을 만들고, 각 덱의 7개 슬롯을 하나씩 완성합니다.</p>
          </div>
          <div
            className="creation-progress"
            aria-label={`카드 제작 완료 7장 중 ${completedCount}장`}
          >
            <span>제작 완료</span>
            <strong>{completedCount} <small>/ 7</small></strong>
          </div>
          <p className="card-ai-mode" role="status">
            {cardAiMode === "live"
              ? `실제 AI 모드 · 서버 시작 후 요청 ${geminiUsage.total}회 (성공 ${geminiUsage.succeeded} · 실패 ${geminiUsage.failed} · 429 ${geminiUsage.rateLimited})`
              : "개발 모드 · Gemini 호출 0회"}
          </p>
        </div>

        <nav className="deck-switcher" aria-label="내 덱 목록">
          <div className="deck-tabs" role="tablist" aria-label="작업할 덱 선택">
            {decks.map((deck) => (
              <button
                className={deck.id === activeDeck.id ? "is-active" : ""}
                key={deck.id}
                type="button"
                role="tab"
                aria-selected={deck.id === activeDeck.id}
                onClick={() => setActiveDeckId(deck.id)}
              >
                <strong>{deck.name}</strong>
                <small>
                  {deck.builtIn ? "기본 제공 · " : ""}
                  {deck.completedSlotIds.length}/7 제작 완료
                </small>
              </button>
            ))}
          </div>
          <button className="add-deck-button" type="button" onClick={addDeck}>
            <span aria-hidden="true">＋</span> 새 덱
          </button>
        </nav>

        <div className="creation-workspace">
          <section className="creation-editor" aria-labelledby="selected-slot-title">
            <div className="editor-topline">
              <span className={`pool-badge ${selectedSlot.pool}`}>
                {selectedSlot.pool === "public" ? "공용 카드" : "개인 카드"}
              </span>
              <span>최종 {selectedSlot.copies}장</span>
            </div>

            <div className="selected-slot-heading">
              <span>{selectedSlot.grade}</span>
              <h2 id="selected-slot-title">{selectedSlot.type}</h2>
              <p>{selectedSlot.note}</p>
            </div>

            {isHighGradeSlot && (
              <fieldset className="high-grade-selector">
                <legend>5·6성 종류 선택</legend>
                <p>6성의 종류를 고르면 5성은 반대 종류로 결정됩니다.</p>
                <div className="high-grade-options">
                  <button
                    className={sixStarType === "character" ? "is-selected" : ""}
                    type="button"
                    disabled={activeDeck.builtIn}
                    onClick={() =>
                      updateActiveDeck((deck) => ({
                        ...deck,
                        sixStarType: "character",
                      }))
                    }
                    aria-pressed={sixStarType === "character"}
                  >
                    <span>
                      <small>6성</small>
                      <strong>캐릭터</strong>
                    </span>
                    <i aria-hidden="true">+</i>
                    <span>
                      <small>5성</small>
                      <strong>효과</strong>
                    </span>
                  </button>
                  <button
                    className={sixStarType === "effect" ? "is-selected" : ""}
                    type="button"
                    disabled={activeDeck.builtIn}
                    onClick={() =>
                      updateActiveDeck((deck) => ({
                        ...deck,
                        sixStarType: "effect",
                      }))
                    }
                    aria-pressed={sixStarType === "effect"}
                  >
                    <span>
                      <small>6성</small>
                      <strong>효과</strong>
                    </span>
                    <i aria-hidden="true">+</i>
                    <span>
                      <small>5성</small>
                      <strong>캐릭터</strong>
                    </span>
                  </button>
                </div>
              </fieldset>
            )}

            <label className="idea-field" htmlFor="card-idea">
              <span>카드 제작 지시</span>
              <small>카드 이름, 스탯, 능력과 발동 조건을 적어주세요.</small>
              <textarea
                id="card-idea"
                name="card-idea"
                rows={7}
                value={selectedDraft}
                readOnly={activeDeck.builtIn}
                onChange={(event) =>
                  updateActiveDeck((deck) => ({
                    ...deck,
                    drafts: {
                      ...deck.drafts,
                      [selectedSlot.id]: event.target.value,
                    },
                    completedSlotIds: deck.completedSlotIds.filter((slotId) => slotId !== selectedSlot.id),
                    generatedCards: Object.fromEntries(
                      Object.entries(deck.generatedCards).filter(([slotId]) => slotId !== selectedSlot.id),
                    ),
                  }))
                }
                placeholder={`예:\n이름: 그림자 암살자\n능력: 등장할 때 상대 챔피언을 1턴 동안 공격 불가로 만든다.`}
              />
            </label>

            <label className="idea-field card-flavor-field" htmlFor="card-description">
              <span>실제 카드 설명</span>
              <small>게임 카드에 표시될 문구만 적어주세요. 스탯과 능력은 여기에 적지 않습니다.</small>
              <textarea
                id="card-description"
                name="card-description"
                rows={3}
                value={selectedDescription}
                readOnly={activeDeck.builtIn}
                onChange={(event) => updateActiveDeck((deck) => ({
                  ...deck,
                  descriptions: { ...deck.descriptions, [selectedSlot.id]: event.target.value },
                  completedSlotIds: deck.completedSlotIds.filter((slotId) => slotId !== selectedSlot.id),
                  generatedCards: Object.fromEntries(Object.entries(deck.generatedCards).filter(([slotId]) => slotId !== selectedSlot.id)),
                }))}
                placeholder="예: 어둠 속에서 소리 없이 나타난다."
              />
            </label>

            <div className="card-image-field">
              <div>
                <strong>카드 이미지</strong>
                <small>선택 사항 · 자동 축소되어 이 브라우저에 저장됩니다.</small>
              </div>
              {selectedImage ? <img src={selectedImage} alt="첨부한 카드 이미지 미리보기" /> : <span className="card-image-placeholder">이미지 없음</span>}
              <div className="card-image-actions">
                <label className={activeDeck.builtIn ? "is-disabled" : ""}>
                  이미지 선택
                  <input
                    type="file"
                    accept="image/*"
                    disabled={activeDeck.builtIn}
                    onChange={async (event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (!file) return;
                      try {
                        const imageUrl = await optimizeCardImage(file);
                        updateActiveDeck((deck) => ({
                          ...deck,
                          images: { ...deck.images, [selectedSlot.id]: imageUrl },
                          generatedCards: deck.generatedCards[selectedSlot.id]
                            ? { ...deck.generatedCards, [selectedSlot.id]: { ...deck.generatedCards[selectedSlot.id], imageUrl } }
                            : deck.generatedCards,
                        }));
                        setGenerationError([]);
                      } catch (error) {
                        setGenerationError([error instanceof Error ? error.message : "이미지를 처리하지 못했습니다."]);
                      }
                    }}
                  />
                </label>
                {selectedImage ? <button type="button" disabled={activeDeck.builtIn} onClick={() => updateActiveDeck((deck) => {
                  const images = { ...deck.images };
                  delete images[selectedSlot.id];
                  const generatedCards = deck.generatedCards[selectedSlot.id]
                    ? { ...deck.generatedCards, [selectedSlot.id]: { ...deck.generatedCards[selectedSlot.id], imageUrl: undefined } }
                    : deck.generatedCards;
                  return { ...deck, images, generatedCards };
                })}>삭제</button> : null}
              </div>
            </div>

            {selectedGeneratedCard ? (
              <section className="creation-result" aria-label={`${selectedGeneratedCard.name} 생성 결과`}>
                <header>
                  <div>
                    <span>확정 카드</span>
                    <h3>{selectedGeneratedCard.name}</h3>
                  </div>
                  <b>{selectedGeneratedCard.grade ? `${selectedGeneratedCard.grade}성` : "조커"}</b>
                </header>
                {selectedGeneratedCard.imageUrl ? <img className="creation-result-image" src={selectedGeneratedCard.imageUrl} alt="" /> : null}
                <p>{selectedGeneratedCard.description}</p>
                <dl>
                  {selectedGeneratedCard.type === "character" ? (
                    <>
                      <div><dt>공격력</dt><dd>{selectedGeneratedCard.attack}</dd></div>
                      <div><dt>표시 체력</dt><dd>{selectedGeneratedCard.effectiveMaxHealth}</dd></div>
                    </>
                  ) : selectedGeneratedCard.type === "effect" ? (
                    <div><dt>고정턴</dt><dd>{selectedGeneratedCard.fixedTurns}</dd></div>
                  ) : (
                    <div><dt>종류</dt><dd>1회성 조커</dd></div>
                  )}
                </dl>
                {selectedGeneratedCard.creationDiagnostics ? (
                  <div className="creation-result-budget">
                    {(selectedGeneratedCard.creationDiagnostics.abilities ?? []).map((ability) => (
                      <p key={ability.programId}>{ability.formula}</p>
                    ))}
                    <strong>{selectedGeneratedCard.creationDiagnostics.summary}</strong>
                  </div>
                ) : null}
              </section>
            ) : null}

            {generationError.length > 0 ? (
              <section className="creation-rejection" role="alert">
                <strong>카드를 확정하지 못했습니다.</strong>
                {generationError.map((reason, index) => <p key={`${reason}-${index}`}>{reason}</p>)}
              </section>
            ) : null}

            <div className="editor-footer">
              <p>
                {activeDeck.builtIn ? (
                  <>
                    모든 플레이어에게 제공되는 고정 테스트 덱입니다.
                    <br />새 카드를 만들려면 위의 새 덱을 눌러주세요.
                  </>
                ) : (
                  <>
                    입력 내용과 덱은 이 브라우저에 자동 저장됩니다.
                    <br />
                    AI 생성 결과를 최종 확정한 뒤에만 제작 완료가 됩니다.
                  </>
                )}
              </p>
              <button
                className="generate-button"
                type="button"
                disabled={activeDeck.builtIn || cardAiMode === "live" || generationBusy || !selectedDraft.trim()}
                onClick={() => void generateSelectedCard()}
              >
                {activeDeck.builtIn ? "기본 제공" : cardAiMode === "live" ? "최종 일괄 검증 사용" : generationRetrySeconds > 0 ? `${generationRetrySeconds}초 후 재시도` : generationBusy ? "생성 중…" : selectedGeneratedCard ? "미리보기 갱신" : "개발 미리보기"}
                <span aria-hidden="true">→</span>
              </button>
            </div>
          </section>

          <aside className="slot-sidebar" aria-label="카드 제작 슬롯">
            <div className="slot-sidebar-heading">
              <div>
                <span>YOUR DECK</span>
                <h2>제작할 카드 선택</h2>
              </div>
              <p>공용 4장과 개인 3장을 하나씩 선택해 제작합니다.</p>
            </div>

            <div className="slot-group">
              <div className="slot-group-title">
                <span>공용 카드</span>
                <small>4장 설계 · 7장 투입</small>
              </div>
              <div className="slot-grid">
                {publicSlots.map((slot) => (
                  <SlotButton
                    key={slot.id}
                    slot={slot}
                    selected={selectedSlot.id === slot.id}
                    complete={activeDeck.completedSlotIds.includes(slot.id)}
                    onSelect={() => setSelectedSlotId(slot.id)}
                  />
                ))}
              </div>
            </div>

            <div className="slot-group">
              <div className="slot-group-title">
                <span>개인 카드</span>
                <small>3장 설계 · 5장 확보</small>
              </div>
              <div className="slot-grid">
                {privateSlots.map((slot) => (
                  <SlotButton
                    key={slot.id}
                    slot={slot}
                    selected={selectedSlot.id === slot.id}
                    complete={activeDeck.completedSlotIds.includes(slot.id)}
                    onSelect={() => setSelectedSlotId(slot.id)}
                  />
                ))}
              </div>
            </div>
            <button
              className="generate-button"
              type="button"
              disabled={activeDeck.builtIn || generationBusy}
              onClick={() => void finalizeWholeDeck()}
            >
              {generationRetrySeconds > 0 ? `${generationRetrySeconds}초 후 재시도` : generationBusy ? "덱 검증 중…" : "7장 최종 일괄 검증"}
            </button>
          </aside>
        </div>
      </section>
    </main>
  );
}

function RoomScreen({
  screen,
  initialSession,
  onBack,
  onOpenCreator,
  onGameStarted,
  onSessionCreated,
  onRoomLeft,
}: {
  screen: "host" | "join";
  initialSession: RoomSession | null;
  onBack: () => void;
  onOpenCreator: () => void;
  onGameStarted: (session: RoomSession) => void;
  onSessionCreated: (session: RoomSession) => void;
  onRoomLeft: () => void;
}) {
  const content = screenContent[screen];
  const initialPlayerReady =
    initialSession?.room.players.find(
      (player) => player.id === initialSession.playerId,
    )?.ready ?? false;
  const [decks, setDecks] = useState<DeckDraft[]>([createDefaultDeck()]);
  const [selectedDeckId, setSelectedDeckId] = useState(DEFAULT_TEST_DECK_ID);
  const [playerCount, setPlayerCount] = useState(3);
  const [roomCode, setRoomCode] = useState("");
  const [roomPhase, setRoomPhase] = useState<"setup" | "waiting">(
    initialSession ? "waiting" : "setup",
  );
  const [roomSession, setRoomSession] = useState<RoomSession | null>(
    initialSession,
  );
  const [roomSnapshot, setRoomSnapshot] = useState<RoomSnapshot | null>(
    initialSession?.room ?? null,
  );
  const [roomBusy, setRoomBusy] = useState(false);
  const [roomError, setRoomError] = useState("");
  const [deckLocked, setDeckLocked] = useState(initialPlayerReady);
  const [deckPanelOpen, setDeckPanelOpen] = useState(false);
  const selectedDeck =
    decks.find((deck) => deck.id === selectedDeckId) ?? decks[0];
  const deckReady = selectedDeck.completedSlotIds.length === cardSlots.length;
  const isWaiting = roomPhase === "waiting";
  const screenDescription = isWaiting
    ? screen === "host"
      ? "방이 만들어졌습니다. 참가자를 기다리는 동안 사용할 덱을 선택하세요."
      : "방에 들어왔습니다. 대기실에서 사용할 덱을 선택하세요."
    : content.description;
  const waitingSlotCount =
    roomSnapshot?.capacity ?? (screen === "host" ? playerCount : 3);
  const roomIdentifier =
    roomSnapshot?.code ??
    (screen === "join" && roomCode.trim()
      ? roomCode.trim()
      : "온라인 연결 후 표시");
  const currentPlayer = roomSnapshot?.players.find(
    (player) => player.id === roomSession?.playerId,
  );
  const roomIsFull = Boolean(
    roomSnapshot && roomSnapshot.players.length === roomSnapshot.capacity,
  );
  const readyPlayerCount =
    roomSnapshot?.players.filter((player) => player.ready).length ?? 0;
  const allPlayersReady = Boolean(
    roomIsFull && roomSnapshot?.players.every((player) => player.ready),
  );
  const canStartGame = Boolean(currentPlayer?.isHost && allPlayersReady);
  const startStatusText = currentPlayer?.isHost
    ? !roomIsFull
      ? `${roomSnapshot?.players.length ?? 0}/${roomSnapshot?.capacity ?? waitingSlotCount} 참가`
      : !allPlayersReady
        ? `${readyPlayerCount}/${roomSnapshot?.players.length ?? 0} 준비`
        : "모두 준비 완료"
    : "방장 시작 대기";

  useEffect(() => {
    let cancelled = false;
    const storedState = readStoredDeckState();

    queueMicrotask(() => {
      if (cancelled || storedState.decks.length === 0) {
        return;
      }

      setDecks(storedState.decks);
      setSelectedDeckId(storedState.activeDeckId ?? storedState.decks[0].id);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (roomPhase !== "waiting" || !roomSession) {
      return;
    }

    let cancelled = false;
    const refreshRoom = async () => {
      try {
        const room = await getOnlineRoom(
          roomSession.room.code,
          roomSession.playerId,
        );
        if (!cancelled) {
          setRoomSnapshot(room);
          setRoomError("");
        }
      } catch (error) {
        if (!cancelled) {
          setRoomError(
            error instanceof Error
              ? error.message
              : "대기실 연결을 다시 확인하고 있습니다.",
          );
        }
      }
    };

    const pollingTimer = window.setInterval(() => {
      void refreshRoom();
    }, 3000);
    void refreshRoom();

    return () => {
      cancelled = true;
      window.clearInterval(pollingTimer);
    };
  }, [roomPhase, roomSession]);

  useEffect(() => {
    if (roomSnapshot?.status !== "playing" || !roomSession) {
      return;
    }

    onGameStarted({
      ...roomSession,
      room: roomSnapshot,
    });
  }, [onGameStarted, roomSession, roomSnapshot]);

  const enterRoom = async () => {
    setRoomBusy(true);
    setRoomError("");

    try {
      const session =
        screen === "host"
          ? await createOnlineRoom(playerCount)
          : await joinOnlineRoom(roomCode);
      setRoomSession(session);
      setRoomSnapshot(session.room);
      onSessionCreated(session);
      setRoomCode(session.room.code);
      setRoomPhase("waiting");
    } catch (error) {
      setRoomError(
        error instanceof Error ? error.message : "방 요청을 처리하지 못했습니다.",
      );
    } finally {
      setRoomBusy(false);
    }
  };

  const updateReady = async (ready: boolean) => {
    if (!roomSession) {
      return;
    }

    setRoomBusy(true);
    setRoomError("");
    setDeckLocked(ready);

    try {
      const room = await setOnlinePlayerReady(
        roomSession.room.code,
        roomSession.playerId,
        ready,
        ready && !selectedDeck.builtIn ? Object.values(selectedDeck.generatedCards) : undefined,
      );
      setRoomSnapshot(room);
      if (ready) {
        setDeckPanelOpen(false);
      }
    } catch (error) {
      setDeckLocked(!ready);
      setRoomError(
        error instanceof Error
          ? error.message
          : "준비 상태를 변경하지 못했습니다.",
      );
    } finally {
      setRoomBusy(false);
    }
  };

  const startCurrentGame = async () => {
    if (!roomSession || !canStartGame) {
      return;
    }

    setRoomBusy(true);
    setRoomError("");

    try {
      const room = await startOnlineGame(
        roomSession.room.code,
        roomSession.playerId,
      );
      setRoomSnapshot(room);
    } catch (error) {
      setRoomError(
        error instanceof Error ? error.message : "게임을 시작하지 못했습니다.",
      );
    } finally {
      setRoomBusy(false);
    }
  };

  const leaveCurrentRoom = async () => {
    if (roomBusy) {
      return;
    }

    setRoomBusy(true);
    if (roomSession) {
      try {
        await leaveOnlineRoom(roomSession.room.code, roomSession.playerId);
      } catch {
        // 접속이 끊긴 경우에도 화면은 나가고, 서버에서는 접속 만료로 정리한다.
      }
    }
    onRoomLeft();
    onBack();
  };

  return (
    <section
      className="screen-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="screen-title"
    >
      <div className={`modal-panel room-modal ${isWaiting ? "is-waiting" : ""}`}>
        <header className="modal-header">
          <Brand />
          <span className="stage-label">{content.eyebrow}</span>
        </header>

        {isWaiting ? (
          <div className="waiting-room">
            <section className="waiting-roster" aria-labelledby="screen-title">
              <header className="waiting-roster-heading">
                <div>
                  <span className="eyebrow">WAITING ROOM</span>
                  <h1 id="screen-title">대기실</h1>
                  <p>{screenDescription}</p>
                  {roomError ? (
                    <p className="room-error" role="alert">
                      {roomError}
                    </p>
                  ) : null}
                </div>
                <div className="waiting-count">
                  <span>현재 인원</span>
                  <strong>
                    {roomSnapshot
                      ? `${roomSnapshot.players.length} / ${roomSnapshot.capacity}`
                      : "연결 중"}
                  </strong>
                </div>
              </header>

              <div className="waiting-player-grid" aria-label="참가자 목록">
                {Array.from({ length: waitingSlotCount }, (_, index) => {
                  const player = roomSnapshot?.players.find(
                    (entry) => entry.seat === index + 1,
                  );
                  const isSelf = player?.id === roomSession?.playerId;
                  const isEmpty = !player;

                  return (
                    <article
                      className={`waiting-player ${isSelf ? "is-self" : ""} ${
                        isEmpty ? "is-empty" : ""
                      }`}
                      key={index}
                    >
                      <span className="waiting-player-token" aria-hidden="true">
                        {isSelf ? "나" : index + 1}
                      </span>
                      <strong>{player?.name ?? "참가자 대기"}</strong>
                      <span
                        className={`waiting-player-status ${
                          player?.ready ? "is-ready" : ""
                        }`}
                      >
                        {player
                          ? player.ready
                            ? "덱 선택 완료"
                            : player.isHost
                              ? "방장 · 덱 선택 전"
                              : "덱 선택 전"
                          : "빈 자리"}
                      </span>
                    </article>
                  );
                })}
              </div>
            </section>

            <div className="waiting-toolbar">
              <div className="waiting-diamond-actions">
                <button
                  className="waiting-diamond waiting-back"
                  type="button"
                  disabled={roomBusy}
                  onClick={() => void leaveCurrentRoom()}
                  aria-label="시작 화면으로"
                >
                  <span>
                    <b aria-hidden="true">←</b>
                    <small>나가기</small>
                  </span>
                </button>
                <button
                  className={`waiting-diamond waiting-deck ${
                    deckLocked ? "is-ready" : ""
                  }`}
                  type="button"
                  aria-expanded={deckPanelOpen}
                  aria-controls="waiting-deck-panel"
                  onClick={() => setDeckPanelOpen((isOpen) => !isOpen)}
                >
                  <span>
                    <b>덱</b>
                    <small>{deckLocked ? "선택 완료" : "선택하기"}</small>
                  </span>
                </button>
                <button
                  className="waiting-diamond waiting-battle"
                  type="button"
                  disabled={roomBusy || !canStartGame}
                  onClick={() => void startCurrentGame()}
                  aria-label={
                    currentPlayer?.isHost ? "전투 시작" : "방장의 전투 시작 대기"
                  }
                >
                  <span>
                    <b>{currentPlayer?.isHost ? "전투 시작" : "전투 대기"}</b>
                    <small>{startStatusText}</small>
                  </span>
                </button>
              </div>

              <div className="waiting-room-code">
                <span>{screen === "host" ? "방 코드" : "입장한 방 코드"}</span>
                <strong>{roomIdentifier}</strong>
              </div>
            </div>

            {deckPanelOpen ? (
              <section
                className="waiting-deck-panel"
                id="waiting-deck-panel"
                aria-label="사용할 덱 선택"
              >
                <header className="waiting-deck-panel-heading">
                  <div>
                    <span className="eyebrow">MY DECKS</span>
                    <h2>사용할 덱</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDeckPanelOpen(false)}
                    aria-label="덱 선택 닫기"
                  >
                    닫기
                  </button>
                </header>

                <fieldset className="room-deck-picker">
                  <legend>덱 목록</legend>
                  <div role="radiogroup" aria-label="방에서 사용할 덱 선택">
                    {decks.map((deck) => (
                      <button
                        className={
                          deck.id === selectedDeck.id ? "is-selected" : ""
                        }
                        key={deck.id}
                        type="button"
                        role="radio"
                        aria-checked={deck.id === selectedDeck.id}
                        onClick={() => {
                          setSelectedDeckId(deck.id);
                          if (deckLocked) {
                            void updateReady(false);
                          }
                        }}
                      >
                        <strong>{deck.name}</strong>
                        <small>
                          {deck.builtIn ? "기본 제공 · " : ""}
                          {deck.completedSlotIds.length}/7 제작 완료
                        </small>
                      </button>
                    ))}
                  </div>
                </fieldset>

                <div className="room-readiness" aria-live="polite">
                  <span>선택한 덱</span>
                  <strong>
                    {selectedDeck.name} · {selectedDeck.completedSlotIds.length}/7
                  </strong>
                </div>

                {deckReady ? (
                  <button
                    className="room-action"
                    type="button"
                    disabled={roomBusy}
                    onClick={() => void updateReady(true)}
                  >
                    {roomBusy ? "반영 중" : "이 덱 사용"}
                  </button>
                ) : (
                  <button
                    className="room-action"
                    type="button"
                    onClick={onOpenCreator}
                  >
                    카드 제작하기
                  </button>
                )}
              </section>
            ) : null}
          </div>
        ) : (
          <div className="room-content">
            <section className="room-summary">
              <span className="eyebrow">ONLINE ROOM</span>
              <h1 id="screen-title">{content.title}</h1>
              <p>{screenDescription}</p>

              <dl className="room-facts">
                <div>
                  <dt>지원 인원</dt>
                  <dd>3—10명</dd>
                </div>
                <div>
                  <dt>시작 조건</dt>
                  <dd>덱 7장 제작 완료</dd>
                </div>
              </dl>
            </section>

            <section className="room-settings" aria-label={`${content.title} 설정`}>
              {screen === "host" ? (
              <label className="room-field" htmlFor="player-count">
                <span>참가 인원</span>
                <select
                  id="player-count"
                  value={playerCount}
                  onChange={(event) => setPlayerCount(Number(event.target.value))}
                >
                  {Array.from({ length: 8 }, (_, index) => index + 3).map(
                    (count) => (
                      <option key={count} value={count}>
                        {count}명
                      </option>
                    ),
                  )}
                </select>
              </label>
              ) : (
              <label className="room-field" htmlFor="room-code">
                <span>방 코드</span>
                <input
                  id="room-code"
                  value={roomCode}
                  maxLength={6}
                  onChange={(event) =>
                    setRoomCode(
                      event.target.value
                        .toUpperCase()
                        .replace(/[^A-Z0-9]/g, "")
                        .slice(0, 6),
                    )
                  }
                  placeholder="전달받은 방 코드 입력"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              )}

              {roomError ? (
                <p className="room-error" role="alert">
                  {roomError}
                </p>
              ) : null}

              <button
                className="room-action"
                type="button"
                disabled={
                  roomBusy || (screen === "join" && roomCode.trim().length !== 6)
                }
                onClick={() => void enterRoom()}
              >
                {roomBusy
                  ? "연결 중"
                  : screen === "host"
                    ? "방 만들기"
                    : "방 입장"}
              </button>
            </section>
          </div>
        )}

        {!isWaiting ? (
          <button className="modal-back-button" type="button" onClick={onBack}>
            <span aria-hidden="true">←</span>
            시작 화면으로
          </button>
        ) : null}
      </div>
    </section>
  );
}

export default function Home() {
  const [screen, setScreen] = useState<Screen>("home");
  const [helpOpen, setHelpOpen] = useState(false);
  const [activeRoom, setActiveRoom] = useState<{
    screen: "host" | "join";
    session: RoomSession;
  } | null>(null);
  const [creatorReturnScreen, setCreatorReturnScreen] = useState<
    "host" | "join" | null
  >(null);

  useEffect(() => {
    if (screen === "home" && !helpOpen) {
      return;
    }

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (helpOpen) {
          setHelpOpen(false);
          return;
        }
        if (["create", "library", "deck"].includes(screen) && creatorReturnScreen) {
          setScreen(creatorReturnScreen);
          setCreatorReturnScreen(null);
          return;
        }
        if ((screen === "host" || screen === "join") && activeRoom) {
          return;
        }
        setScreen("home");
      }
    };

    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [activeRoom, creatorReturnScreen, helpOpen, screen]);

  const leaveActiveGame = async () => {
    if (activeRoom) {
      try {
        await leaveOnlineRoom(
          activeRoom.session.room.code,
          activeRoom.session.playerId,
        );
      } catch {
        // 이미 연결이 끊겼거나 방이 끝났어도 로컬 화면에서는 나갑니다.
      }
    }

    setActiveRoom(null);
    setScreen("home");
  };

  if (["create", "library", "deck"].includes(screen)) {
    return (
      <CardWorkshop
        mode={screen as "create" | "library" | "deck"}
        onNavigate={(next) => setScreen(next)}
        onBack={() => {
          const nextScreen = creatorReturnScreen;
          setCreatorReturnScreen(null);
          setScreen(nextScreen ?? "home");
        }}
      />
    );
  }

  if (screen === "play") {
    return (
      <GameplayScreen
        roomSession={activeRoom?.session ?? null}
        onBack={() => void leaveActiveGame()}
      />
    );
  }

  const menuLocked = screen !== "home" || helpOpen;

  return (
    <main className="game-shell">
      <section className="game-stage" aria-hidden={menuLocked}>
        <header className="game-topbar">
          <span className="stage-label">3—10 PLAYERS · LANDSCAPE</span>
          <nav className="home-card-tools" aria-label="카드 관리 메뉴">
            <button type="button" disabled={menuLocked} onClick={() => setScreen("create")}>카드 만들기</button>
            <button type="button" disabled={menuLocked} onClick={() => setScreen("library")}>보관함</button>
            <button type="button" disabled={menuLocked} onClick={() => setHelpOpen(true)}>도움말</button>
          </nav>
        </header>

        <div className="start-content">
          <div className="title-lockup">
            <div className="title-emblem" aria-hidden="true">
              <i />
              <b>DC</b>
              <i />
            </div>
            <span className="eyebrow">직접 만들고, 친구와 겨룬다</span>
            <h1 id="main-title">DIY CARD BATTLE</h1>
            <p>내가 만든 카드로 챔피언의 자리에 도전하세요.</p>
          </div>
        </div>

        <nav className="main-menu" aria-label="시작 메뉴">
          <button
            className="menu-button primary"
            type="button"
            disabled={menuLocked}
            onClick={() => setScreen("host")}
          >
            <span className="diamond-content">
              <strong>방 만들기</strong>
              <small>NEW ROOM</small>
            </span>
          </button>
          <button
            className="menu-button"
            type="button"
            disabled={menuLocked}
            onClick={() => setScreen("join")}
          >
            <span className="diamond-content">
              <strong>방 입장</strong>
              <small>JOIN ROOM</small>
            </span>
          </button>
          <button
            className="menu-button"
            type="button"
            disabled={menuLocked}
            onClick={() => {
              setCreatorReturnScreen(null);
              setScreen("deck");
            }}
          >
            <span className="diamond-content">
              <strong>덱 구성하기</strong>
              <small>DECK BUILDER</small>
            </span>
          </button>
        </nav>
      </section>

      {helpOpen ? <PlayerHelp onClose={() => setHelpOpen(false)} /> : null}

      {(screen === "host" || screen === "join") && (
        <RoomScreen
          screen={screen}
          initialSession={
            activeRoom?.screen === screen ? activeRoom.session : null
          }
          onBack={() => setScreen("home")}
          onOpenCreator={() => {
            setCreatorReturnScreen(screen);
            setScreen("create");
          }}
          onGameStarted={(session) => {
            setActiveRoom({ screen, session });
            setScreen("play");
          }}
          onSessionCreated={(session) =>
            setActiveRoom({ screen, session })
          }
          onRoomLeft={() => setActiveRoom(null)}
        />
      )}
    </main>
  );
}
