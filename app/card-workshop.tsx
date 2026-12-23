"use client";

import { useEffect, useMemo, useState } from "react";

import { bindCardReference, cardMatchesSlot, findCardsReferencing, isEvolutionTarget, isInsertionTarget, validateLibraryDeck } from "../lib/game/card-library.mjs";
import { CARD_CREATION_SLOTS } from "../lib/game/card-creation.mjs";
import { reviseCharacterCardStats } from "../lib/game/core.mjs";
import { abilityStrengthText } from "../lib/game/ability-tiers.mjs";
import { generateCardBatch, getCardAiStatus, type CardCreationResponse, type GeminiUsage } from "./card-client";

const STORAGE_KEY = "diy-card-game:decks:v1";
const SLOT_LABELS: Record<string, string> = {
  "public-character-3": "공용 3성 캐릭터", "public-character-4": "공용 4성 캐릭터",
  "public-effect-3": "공용 3성 효과", "public-joker": "공용 조커",
  "private-grade-6": "개인 6성", "private-grade-5": "개인 5성", "private-joker": "개인 조커",
};

type LibraryCard = Record<string, any> & { id: string; name: string; type: "character" | "effect" | "joker"; grade: number | null; status?: "confirmed" | "target-pending"; pendingCandidate?: Record<string, any>; pendingReferences?: NonNullable<CardCreationResponse["references"]>; input?: { name: string; description: string; abilityDescription: string }; imageUrl?: string };
type StoredDeck = { id: string; name: string; builtIn?: boolean; placements?: Record<string, string>; generatedCards: Record<string, LibraryCard>; completedSlotIds: string[]; drafts?: Record<string, string>; descriptions?: Record<string, string>; images?: Record<string, string>; sixStarType?: "character" | "effect" | null };

// 서버의 MAX_CARDS_PER_REQUEST와 같은 값.
const MAX_QUEUE = 12;
const CARD_TYPES = [
  { type: "character", label: "캐릭터", need: 3 },
  { type: "effect", label: "효과", need: 2 },
  { type: "joker", label: "조커", need: 2 },
] as const;
type CardType = (typeof CARD_TYPES)[number]["type"];
const describeCard = (type: CardType, grade?: number | null) => `${grade ? `${grade}성 ` : ""}${CARD_TYPES.find((entry) => entry.type === type)!.label}`;
// grade가 있으면 이미 정해진 성급으로 다시 만드는 카드다.
type QueuedCard = { id: string; type: CardType; grade?: number; name: string; description: string; abilityDescription: string; imageUrl?: string; error?: string };

function readState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return { library: Array.isArray(parsed.library) ? parsed.library : [], decks: Array.isArray(parsed.decks) ? parsed.decks : [], activeDeckId: parsed.activeDeckId ?? null, queue: Array.isArray(parsed.queue) ? parsed.queue.filter((card: QueuedCard) => CARD_TYPES.some((entry) => entry.type === card.type)) : [] };
  } catch { return { library: [], decks: [], activeDeckId: null, queue: [] }; }
}

function composeDraft(name: string, description: string, abilityDescription: string) {
  return `이름: ${name}\n능력: ${abilityDescription}\n설명: ${description || "설명 없음"}`;
}

async function optimizeImage(file: File) {
  const source = await createImageBitmap(file);
  const scale = Math.min(1, 900 / Math.max(source.width, source.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * scale)); canvas.height = Math.max(1, Math.round(source.height * scale));
  canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height); source.close();
  for (const quality of [0.78, 0.66, 0.54, 0.42]) { const data = canvas.toDataURL("image/webp", quality); if (data.length <= 450_000) return data; }
  throw new Error("이미지가 너무 큽니다. 더 작은 이미지를 선택해주세요.");
}

export default function CardWorkshop({ mode, onNavigate, onBack }: { mode: "create" | "library" | "deck"; onNavigate: (mode: "create" | "library" | "deck") => void; onBack: () => void }) {
  const [library, setLibrary] = useState<LibraryCard[]>([]);
  const [queue, setQueue] = useState<QueuedCard[]>([]);
  const [decks, setDecks] = useState<StoredDeck[]>([]);
  const [activeDeckId, setActiveDeckId] = useState<string | null>(null);
  const [newDeckName, setNewDeckName] = useState("");
  const [cardType, setCardType] = useState<CardType>("character");
  const [fixedGrade, setFixedGrade] = useState<number | undefined>();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [abilityDescription, setAbilityDescription] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string[]>([]);
  const [aiMode, setAiMode] = useState<"development" | "live">("development");
  const [usage, setUsage] = useState<GeminiUsage>({ total: 0, succeeded: 0, failed: 0, rateLimited: 0, startedAt: 0 });
  const [pending, setPending] = useState<{ id: string; candidate: Record<string, any>; input: LibraryCard["input"]; references: NonNullable<CardCreationResponse["references"]>; index: number; imageUrl?: string } | null>(null);
  const [selectedTargetId, setSelectedTargetId] = useState("");
  const newCount = (type: CardType) => queue.filter((card) => card.type === type && !card.grade).length;
  const gradeSetReady = (newCount("character") === 3 && newCount("effect") === 2) || newCount("character") + newCount("effect") === 0;
  const userDecks = decks.filter((deck) => !deck.builtIn);
  const activeDeck = userDecks.find((deck) => deck.id === activeDeckId) ?? userDecks[0];

  useEffect(() => {
    const stored = readState();
    if (!stored.decks.some((deck: StoredDeck) => !deck.builtIn)) stored.decks.push({ id: `deck-${Date.now()}`, name: "내 덱 1", placements: {}, generatedCards: {}, completedSlotIds: [], drafts: {}, descriptions: {}, images: {}, sixStarType: null });
    setLibrary(stored.library);
    setQueue(stored.queue);
    setDecks(stored.decks);
    setActiveDeckId(stored.activeDeckId ?? stored.decks.find((deck: StoredDeck) => !deck.builtIn)?.id ?? null);
    getCardAiStatus().then((status) => { setAiMode(status.aiMode); setUsage(status.geminiUsage); }).catch(() => {});
  }, []);

  useEffect(() => {
    if (decks.length === 0) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ library, decks, activeDeckId, queue: queue.map((card) => ({ ...card, imageUrl: undefined })) }));
  }, [library, decks, activeDeckId, queue]);

  const finishCandidate = async (id: string, candidate: Record<string, any>, input: LibraryCard["input"], cardImageUrl?: string) => {
    const response = await fetch("/api/cards", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: candidate.type, grade: candidate.grade, draftText: composeDraft(input!.name, input!.description, input!.abilityDescription), candidate: { ...candidate, id } }) });
    const result = await response.json() as CardCreationResponse;
    if (!result.accepted || !result.card) throw new Error(result.error?.reasons?.join(" ") ?? "카드를 확정하지 못했습니다.");
    const card = { ...(result.card as LibraryCard), id, status: "confirmed" as const, input, imageUrl: cardImageUrl, statRevisionCount: 0, createdAt: Date.now() };
    setLibrary((current) => [...current.filter((entry) => entry.id !== id), card]);
    setPending(null);
    setMessage([`${card.name} 카드를 보관함에 저장했습니다.`]);
  };

  const addToQueue = () => {
    if (!name.trim() || !abilityDescription.trim()) { setMessage(["카드 이름과 능력 설명을 입력해주세요."]); return; }
    if (queue.length >= MAX_QUEUE) { setMessage([`한 번에 ${MAX_QUEUE}장까지 담을 수 있습니다. 먼저 담은 카드를 만들어주세요.`]); return; }
    const card: QueuedCard = { id: `library-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, type: cardType, ...(fixedGrade ? { grade: fixedGrade } : {}), name: name.trim(), description: description.trim(), abilityDescription: abilityDescription.trim(), ...(imageUrl ? { imageUrl } : {}) };
    setQueue((current) => [...current, card]);
    setName(""); setDescription(""); setAbilityDescription(""); setImageUrl(""); setFixedGrade(undefined);
    setMessage([`${card.name} 카드를 목록에 담았습니다.`]);
  };

  const editQueued = (card: QueuedCard) => {
    if ((name.trim() || abilityDescription.trim()) && !confirm("작성 중인 내용이 지워집니다. 담아둔 카드를 수정할까요?")) return;
    setQueue((current) => current.filter((entry) => entry.id !== card.id));
    setCardType(card.type); setFixedGrade(card.grade); setName(card.name); setDescription(card.description); setAbilityDescription(card.abilityDescription); setImageUrl(card.imageUrl ?? "");
  };

  const remakeCard = (card: LibraryCard) => {
    if ((name.trim() || abilityDescription.trim()) && !confirm("작성 중인 내용이 지워집니다. 이 카드를 다시 만들까요?")) return;
    setCardType(card.type); setFixedGrade(card.grade ?? undefined); setName(card.name); setDescription(card.input?.description ?? ""); setAbilityDescription(card.input?.abilityDescription ?? ""); setImageUrl(card.imageUrl ?? "");
    setMessage(["내용을 고쳐 목록에 담으면 같은 종류와 성급으로 새 카드를 만듭니다. 기존 카드는 보관함에 남습니다."]);
    onNavigate("create");
  };

  const createQueuedCards = async () => {
    if (busy || queue.length === 0) return;
    setBusy(true); setMessage([]);
    const batch = queue;
    try {
      const { results, model } = await generateCardBatch(batch.map((card) => ({ id: card.id, type: card.type, ...(card.grade ? { grade: card.grade } : {}), name: card.name, description: card.description, abilityDescription: card.abilityDescription })));
      const saved: LibraryCard[] = [];
      const errors = new Map<string, string>();
      for (const card of batch) {
        const result = results.find((entry) => entry.id === card.id);
        const input = { name: card.name, description: card.description, abilityDescription: card.abilityDescription };
        const common = { id: card.id, input, imageUrl: card.imageUrl, createdAt: Date.now() };
        if (result?.accepted && result.card) saved.push({ ...(result.card as LibraryCard), ...common, status: "confirmed", statRevisionCount: 0 });
        else if (result?.requiresReference && result.candidate && result.references) saved.push({ ...(result.candidate as LibraryCard), ...common, status: "target-pending", pendingCandidate: result.candidate, pendingReferences: result.references });
        else errors.set(card.id, result?.error?.reasons?.join(" ") ?? "카드를 만들지 못했습니다.");
      }
      setLibrary((current) => [...current, ...saved]);
      setQueue(batch.filter((card) => errors.has(card.id)).map((card) => ({ ...card, grade: results.find((entry) => entry.id === card.id)?.grade ?? card.grade, error: errors.get(card.id) })));
      const pendingCount = saved.filter((card) => card.status === "target-pending").length;
      setMessage([
        `${saved.length}장을 보관함에 저장했습니다.${model ? ` (${model})` : ""}`,
        saved.map((card) => `${card.name}: ${describeCard(card.type, card.grade)}`).join(" / "),
        ...(pendingCount ? [`${pendingCount}장은 보관함에서 진화·삽입 대상을 지정해야 합니다.`] : []),
        ...(errors.size ? [`${errors.size}장은 만들지 못해 목록에 남겼습니다. 이유를 보고 수정해주세요.`] : []),
      ].filter(Boolean));
    } catch (error) { setMessage([error instanceof Error ? error.message : "카드를 만들지 못했습니다."]); }
    finally { setBusy(false); getCardAiStatus().then((status) => setUsage(status.geminiUsage)).catch(() => {}); }
  };

  const currentReference = pending?.references[pending.index];
  const targetCandidates = useMemo(() => !currentReference ? [] : library.filter((card) => card.status === "confirmed" && card.id !== pending?.id && (currentReference.kind === "designated-evolution" ? isEvolutionTarget(card) : isInsertionTarget(card))), [currentReference, library, pending?.id]);

  const bindPending = async () => {
    if (!pending || !currentReference || !selectedTargetId) return;
    try {
      const target = library.find((card) => card.id === selectedTargetId)!;
      const nextCandidate = bindCardReference({ sourceCard: { ...pending.candidate, id: pending.id }, programId: currentReference.programId, targetCard: target, library });
      if (pending.index + 1 < pending.references.length) { setPending({ ...pending, candidate: nextCandidate, index: pending.index + 1 }); setSelectedTargetId(""); return; }
      await finishCandidate(pending.id, nextCandidate, pending.input, pending.imageUrl);
    } catch (error) { setMessage([error instanceof Error ? error.message : "대상을 지정하지 못했습니다."]); }
  };

  const saveForLater = () => {
    if (!pending) return;
    setLibrary((current) => [...current, { ...(pending.candidate as LibraryCard), id: pending.id, name: pending.input!.name, status: "target-pending", pendingCandidate: pending.candidate, pendingReferences: pending.references.slice(pending.index), input: pending.input, imageUrl: pending.imageUrl, createdAt: Date.now() }]);
    setPending(null); setMessage(["대상 미지정 카드로 보관함에 저장했습니다."]);
  };

  const reviseStats = (card: LibraryCard) => {
    if ((card.statRevisionCount ?? 0) >= 1) return;
    const attackText = prompt("새 공격력을 입력하세요.", String(card.attack));
    if (attackText == null) return;
    const healthText = prompt("새 인쇄 체력을 입력하세요.", String(card.health));
    if (healthText == null) return;
    try {
      const referencing = findCardsReferencing(library, card.id);
      if (referencing.length) alert("이 카드를 참조 중인 기존 카드의 스냅샷에는 수정 내용이 반영되지 않습니다. 반영하려면 대상을 다시 지정하세요.");
      const revised = reviseCharacterCardStats({ card, attack: Number(attackText), health: Number(healthText) });
      setLibrary((current) => current.map((entry) => entry.id === card.id ? revised : entry));
      setMessage([`${card.name}의 스탯을 수정했습니다. 이 카드는 더 이상 스탯을 수정할 수 없습니다.`]);
    } catch (error) {
      setMessage([error instanceof Error ? error.message : "스탯을 수정하지 못했습니다."]);
    }
  };

  const updatePlacement = (slotId: string, cardId: string) => {
    if (!activeDeck) return;
    const placements = { ...(activeDeck.placements ?? {}), [slotId]: cardId };
    if (!cardId) delete placements[slotId];
    const validation = validateLibraryDeck({ library, placements });
    const generatedCards = Object.fromEntries(validation.cards.map((card: LibraryCard) => [card.slotId, card]));
    setDecks((current) => current.map((deck) => deck.id === activeDeck.id ? { ...deck, placements, generatedCards, completedSlotIds: Object.keys(generatedCards), sixStarType: generatedCards["private-grade-6"]?.type ?? null } : deck));
  };

  const addDeck = () => {
    const deckName = newDeckName.trim();
    if (!deckName) { setMessage(["새 덱 이름을 입력해주세요."]); return; }
    const id = `deck-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const deck: StoredDeck = { id, name: deckName, placements: {}, generatedCards: {}, completedSlotIds: [], drafts: {}, descriptions: {}, images: {}, sixStarType: null };
    setDecks((current) => [...current, deck]);
    setActiveDeckId(id);
    setNewDeckName("");
    setMessage([`${deckName} 덱을 만들었습니다.`]);
  };

  const renameActiveDeck = (deckName: string) => {
    if (!activeDeck) return;
    setDecks((current) => current.map((deck) => deck.id === activeDeck.id ? { ...deck, name: deckName } : deck));
  };

  const deckValidation = activeDeck ? validateLibraryDeck({ library, placements: activeDeck.placements ?? {} }) : { valid: false, reasons: ["덱이 없습니다."], cards: [] };

  const pageCopy = mode === "create"
    ? { eyebrow: "CARD MAKER", title: "카드 만들기", description: "종류만 고르세요. 캐릭터 3장과 효과 2장이 모이면 AI가 서로 비교해 성급을 나눕니다." }
    : mode === "library"
      ? { eyebrow: "CARD LIBRARY", title: "보관함", description: "만든 카드와 대상 지정 상태를 확인하고 관리합니다." }
      : { eyebrow: "DECK BUILDER", title: "덱 구성하기", description: "보관함 카드 중 규칙에 맞는 카드 7장을 슬롯에 배치합니다." };

  return <main className="creation-shell">
    <header className="creation-topbar"><strong>DIY CARD BATTLE</strong><nav className="workshop-nav" aria-label="카드 관리"><button className={mode === "create" ? "is-active" : ""} onClick={() => onNavigate("create")}>카드 만들기</button><button className={mode === "library" ? "is-active" : ""} onClick={() => onNavigate("library")}>보관함</button><button className={mode === "deck" ? "is-active" : ""} onClick={() => onNavigate("deck")}>덱 구성</button></nav><button className="creation-back-button" onClick={onBack}>← 시작 화면</button></header>
    <section className="creation-page"><div className="creation-heading"><div><span className="eyebrow">{pageCopy.eyebrow}</span><h1>{pageCopy.title}</h1><p>{pageCopy.description}</p></div>{mode === "create" ? <p className="card-ai-mode">{aiMode === "live" ? `실제 AI · 호출 ${usage.total} (성공 ${usage.succeeded} / 실패 ${usage.failed} / 429 ${usage.rateLimited})` : "개발 모드 · AI 호출 0회"}</p> : null}</div>
      {mode === "create" ? <div className="creation-workspace creation-workspace-single">
        <section className="creation-editor">
          <div className="slot-grid library-kind-grid">{CARD_TYPES.map((entry) => <button type="button" className={`slot-button${cardType === entry.type ? " is-selected" : ""}`} key={entry.type} onClick={() => { setCardType(entry.type); setFixedGrade(undefined); }}><strong>{entry.label}</strong><small>{newCount(entry.type)}/{entry.need}장</small></button>)}</div>{fixedGrade ? <p role="note">{describeCard(cardType, fixedGrade)}로 다시 만드는 중입니다.</p> : null}
          <label className="idea-field"><span>카드 이름</span><input value={name} onChange={(event) => setName(event.target.value)} placeholder="카드 이름" /></label>
          <label className="idea-field"><span>실제 카드 설명</span><textarea rows={3} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="게임 카드에 표시할 문구" /></label>
          <label className="idea-field"><span>능력 설명</span><textarea rows={6} value={abilityDescription} onChange={(event) => setAbilityDescription(event.target.value)} placeholder="능력과 조건을 자유롭게 입력 (효과는 약·중·강으로 분류됩니다)" /></label>
          <section className="card-image-field"><div><strong>카드 이미지</strong><small>선택 사항 · 긴 변 기준 900px 이하 WebP로 저장됩니다.</small></div>{imageUrl ? <img src={imageUrl} alt="선택한 카드 이미지 미리보기" /> : <div className="card-image-placeholder">이미지 없음</div>}<div className="card-image-actions"><label>{imageUrl ? "이미지 교체" : "이미지 선택"}<input type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; event.currentTarget.value = ""; if (!file) return; void optimizeImage(file).then(setImageUrl).catch((error) => setMessage([error.message])); }} /></label>{imageUrl ? <button type="button" onClick={() => setImageUrl("")}>이미지 삭제</button> : null}</div></section>
          {pending && currentReference ? <section className="creation-result"><h3>{currentReference.kind === "designated-evolution" ? "진화" : "강제 삽입"} 대상 선택</h3><p>{currentReference.sourceText}</p><select value={selectedTargetId} onChange={(event) => setSelectedTargetId(event.target.value)}><option value="">대상 카드 선택</option>{targetCandidates.map((card) => <option key={card.id} value={card.id}>{card.name} · {card.grade ? `${card.grade}성 ` : ""}{card.type}</option>)}</select><div className="card-image-actions"><button type="button" disabled={!selectedTargetId} onClick={() => void bindPending()}>이 대상으로 확정</button><button type="button" onClick={saveForLater}>나중에 지정</button></div></section> : <div className="card-image-actions"><button type="button" disabled={busy} onClick={addToQueue}>목록에 담기</button></div>}
          {queue.length > 0 ? <section className="creation-result"><header><h3>만들 카드</h3><b>{queue.length}/{MAX_QUEUE}</b></header>{queue.map((card) => <div className="creation-queue-item" key={card.id}><p><strong>{card.name}</strong> · {describeCard(card.type, card.grade)}{card.type !== "joker" && !card.grade ? " · 성급 미정" : ""}{card.imageUrl ? " · 이미지 있음" : ""}</p>{card.error ? <p role="alert">{card.error}</p> : null}<div className="card-image-actions"><button type="button" disabled={busy} onClick={() => editQueued(card)}>수정</button><button type="button" disabled={busy} onClick={() => setQueue((current) => current.filter((entry) => entry.id !== card.id))}>빼기</button></div></div>)}</section> : null}
          <button className="generate-button" type="button" disabled={busy || queue.length === 0 || !gradeSetReady} onClick={() => void createQueuedCards()}>{busy ? "AI 분류 중… (한도에 걸리면 잠시 기다립니다)" : queue.length > 0 && !gradeSetReady ? `새 캐릭터 3장·효과 2장이 필요합니다 (현재 ${newCount("character")}장·${newCount("effect")}장)` : `담은 카드 ${queue.length}장 한 번에 만들기`}</button>
          {message.length > 0 && <section className="creation-rejection" role="status">{message.map((text) => <p key={text}>{text}</p>)}</section>}
        </section>
      </div> : null}
      {mode === "library" ? <section className="library-page"><header><h2>내 카드</h2><p>{library.length}장</p></header>{library.length === 0 ? <div className="empty-workshop"><strong>아직 만든 카드가 없습니다.</strong><button type="button" onClick={() => onNavigate("create")}>첫 카드 만들기</button></div> : <div className="library-card-grid">{library.map((card) => { const abilityText = card.input?.abilityDescription?.trim() || (card.runtimeAbilities ?? []).map((ability: Record<string, any>) => ability.sourceText).filter(Boolean).join("\n") || "능력 없음"; return <article className="creation-result" key={card.id}>{card.imageUrl ? <img className="creation-result-image" src={card.imageUrl} alt="" /> : null}<header><h3>{card.name}</h3><b>{card.grade ? `${card.grade}성` : "조커"}</b></header><p>{card.description}</p><dl className="library-card-stats">{card.type === "character" ? <><div><dt>공격력</dt><dd>{card.attack}</dd></div><div><dt>체력</dt><dd>{card.effectiveMaxHealth ?? Math.round(Number(card.health ?? 0) * 1.5)}</dd></div></> : card.type === "effect" ? <div><dt>지속</dt><dd>{card.fixedTurns}턴</dd></div> : <div><dt>사용</dt><dd>즉시</dd></div>}</dl><section className="library-card-ability"><strong>능력</strong><p>{abilityText}</p>{abilityStrengthText(card.runtimeAbilities) ? <small>강도: {abilityStrengthText(card.runtimeAbilities)}</small> : null}</section><small>{card.status === "target-pending" ? "대상 미지정" : "확정"}</small><div className="library-card-actions">{card.input ? <button type="button" onClick={() => remakeCard(card)}>다시 만들기</button> : null}{card.type === "character" && card.status === "confirmed" ? <button type="button" disabled={(card.statRevisionCount ?? 0) >= 1} onClick={() => reviseStats(card)}>{(card.statRevisionCount ?? 0) >= 1 ? "스탯 수정 완료" : "스탯 1회 수정"}</button> : null}{card.status === "target-pending" && card.pendingCandidate && card.pendingReferences ? <button type="button" onClick={() => { setPending({ id: card.id, candidate: card.pendingCandidate!, input: card.input, references: card.pendingReferences!, index: 0, imageUrl: card.imageUrl }); setSelectedTargetId(""); setLibrary((current) => current.filter((entry) => entry.id !== card.id)); onNavigate("create"); }}>대상 지정</button> : null}<button type="button" onClick={() => { const refs = findCardsReferencing(library, card.id); if (refs.length && !confirm(`이 카드를 참조하는 카드가 ${refs.length}장 있습니다. 삭제해도 스냅샷 능력은 유지됩니다. 삭제할까요?`)) return; setLibrary((current) => current.filter((entry) => entry.id !== card.id)); }}>삭제</button></div></article>; })}</div>}</section> : null}
      {mode === "deck" ? <><section className="deck-management" aria-label="덱 관리"><div className="deck-tabs" role="tablist" aria-label="내 덱 선택">{userDecks.map((deck) => <button type="button" role="tab" aria-selected={deck.id === activeDeck?.id} className={deck.id === activeDeck?.id ? "is-active" : ""} key={deck.id} onClick={() => setActiveDeckId(deck.id)}><strong>{deck.name || "이름 없는 덱"}</strong><small>{Object.keys(deck.placements ?? {}).length}/7</small></button>)}</div><div className="deck-name-editor"><label><span>선택한 덱 이름</span><input value={activeDeck?.name ?? ""} onChange={(event) => renameActiveDeck(event.target.value)} onBlur={(event) => { if (!event.target.value.trim()) renameActiveDeck("이름 없는 덱"); }} /></label></div><div className="new-deck-form"><label><span>새 덱 이름</span><input value={newDeckName} onChange={(event) => setNewDeckName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") addDeck(); }} placeholder="예: 도영의 공격 덱" /></label><button type="button" onClick={addDeck}>새 덱 추가</button></div></section>{message.length > 0 ? <section className="deck-message" role="status">{message.map((text) => <p key={text}>{text}</p>)}</section> : null}<section className="creation-editor deck-builder"><header className="deck-builder-heading"><div><span>현재 선택</span><h2>{activeDeck?.name || "이름 없는 덱"}</h2></div><strong>{Object.keys(activeDeck?.placements ?? {}).length}/7</strong></header>{activeDeck && Object.keys(CARD_CREATION_SLOTS).map((slotId) => { const used = new Set(Object.entries(activeDeck.placements ?? {}).filter(([id]) => id !== slotId).map(([, id]) => id)); const placementCards = Object.fromEntries(Object.entries(activeDeck.placements ?? {}).map(([id, value]) => [id, library.find((card) => card.id === value)])); const candidates = library.filter((card) => card.status === "confirmed" && !used.has(card.id) && cardMatchesSlot(card, slotId, placementCards)); return <label className="room-field" key={slotId}><span>{SLOT_LABELS[slotId]}</span><select value={activeDeck.placements?.[slotId] ?? ""} onChange={(event) => updatePlacement(slotId, event.target.value)}><option value="">카드 선택</option>{candidates.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}</select></label>; })}<section className={deckValidation.valid ? "creation-result" : "creation-rejection"}><strong>{deckValidation.valid ? "덱 확정 완료 · AI 호출 0회" : "덱을 확정할 수 없습니다."}</strong>{!deckValidation.valid && deckValidation.reasons.map((reason) => <p key={reason}>{reason}</p>)}</section></section></> : null}
    </section>
  </main>;
}
