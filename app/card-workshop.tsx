"use client";

import { useEffect, useMemo, useState } from "react";

import { bindCardReference, CARD_LIBRARY_KINDS, cardMatchesSlot, findCardsReferencing, isEvolutionTarget, isInsertionTarget, validateLibraryDeck } from "../lib/game/card-library.mjs";
import { CARD_CREATION_SLOTS } from "../lib/game/card-creation.mjs";
import { reviseCharacterCardStats } from "../lib/game/core.mjs";
import { generateCardFromDraft, getCardAiStatus, type CardCreationResponse, type GeminiUsage } from "./card-client";

const STORAGE_KEY = "diy-card-game:decks:v1";
const SLOT_LABELS: Record<string, string> = {
  "public-character-3": "공용 3성 캐릭터", "public-character-4": "공용 4성 캐릭터",
  "public-effect-3": "공용 3성 효과", "public-joker": "공용 조커",
  "private-grade-6": "개인 6성", "private-grade-5": "개인 5성", "private-joker": "개인 조커",
};

type LibraryCard = Record<string, any> & { id: string; name: string; type: "character" | "effect" | "joker"; grade: number | null; status?: "confirmed" | "target-pending"; pendingCandidate?: Record<string, any>; pendingReferences?: NonNullable<CardCreationResponse["references"]>; input?: { name: string; description: string; abilityDescription: string }; imageUrl?: string };
type StoredDeck = { id: string; name: string; builtIn?: boolean; placements?: Record<string, string>; generatedCards: Record<string, LibraryCard>; completedSlotIds: string[]; drafts?: Record<string, string>; descriptions?: Record<string, string>; images?: Record<string, string>; sixStarType?: "character" | "effect" | null };

function readState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return { library: Array.isArray(parsed.library) ? parsed.library : [], decks: Array.isArray(parsed.decks) ? parsed.decks : [], activeDeckId: parsed.activeDeckId ?? null };
  } catch { return { library: [], decks: [], activeDeckId: null }; }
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

export default function CardWorkshop({ onBack }: { onBack: () => void }) {
  const [library, setLibrary] = useState<LibraryCard[]>([]);
  const [decks, setDecks] = useState<StoredDeck[]>([]);
  const [activeDeckId, setActiveDeckId] = useState<string | null>(null);
  const [kindId, setKindId] = useState("character-3");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [abilityDescription, setAbilityDescription] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string[]>([]);
  const [aiMode, setAiMode] = useState<"development" | "live">("development");
  const [usage, setUsage] = useState<GeminiUsage>({ total: 0, succeeded: 0, failed: 0, rateLimited: 0, startedAt: 0 });
  const [pending, setPending] = useState<{ id: string; candidate: Record<string, any>; input: LibraryCard["input"]; references: NonNullable<CardCreationResponse["references"]>; index: number } | null>(null);
  const [selectedTargetId, setSelectedTargetId] = useState("");
  const kind = CARD_LIBRARY_KINDS.find((entry) => entry.id === kindId)!;
  const userDecks = decks.filter((deck) => !deck.builtIn);
  const activeDeck = userDecks.find((deck) => deck.id === activeDeckId) ?? userDecks[0];

  useEffect(() => {
    const stored = readState();
    if (!stored.decks.some((deck: StoredDeck) => !deck.builtIn)) stored.decks.push({ id: `deck-${Date.now()}`, name: "내 덱 1", placements: {}, generatedCards: {}, completedSlotIds: [], drafts: {}, descriptions: {}, images: {}, sixStarType: null });
    setLibrary(stored.library);
    setDecks(stored.decks);
    setActiveDeckId(stored.activeDeckId ?? stored.decks.find((deck: StoredDeck) => !deck.builtIn)?.id ?? null);
    getCardAiStatus().then((status) => { setAiMode(status.aiMode); setUsage(status.geminiUsage); }).catch(() => {});
  }, []);

  useEffect(() => {
    if (decks.length === 0) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ library, decks, activeDeckId }));
  }, [library, decks, activeDeckId]);

  const finishCandidate = async (id: string, candidate: Record<string, any>, input: LibraryCard["input"]) => {
    const response = await fetch("/api/cards", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: candidate.type, grade: candidate.grade, draftText: composeDraft(input!.name, input!.description, input!.abilityDescription), candidate: { ...candidate, id } }) });
    const result = await response.json() as CardCreationResponse;
    if (!result.accepted || !result.card) throw new Error(result.error?.reasons?.join(" ") ?? "카드를 확정하지 못했습니다.");
    const card = { ...(result.card as LibraryCard), id, status: "confirmed" as const, input, imageUrl: imageUrl || undefined, statRevisionCount: 0, createdAt: Date.now() };
    setLibrary((current) => [...current.filter((entry) => entry.id !== id), card]);
    setPending(null); setName(""); setDescription(""); setAbilityDescription(""); setImageUrl("");
    setMessage([`${card.name} 카드를 보관함에 저장했습니다.`]);
  };

  const createCard = async () => {
    if (!name.trim() || !abilityDescription.trim()) { setMessage(["카드 이름과 능력 설명을 입력해주세요."]); return; }
    setBusy(true); setMessage([]);
    const id = `library-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const input = { name: name.trim(), description: description.trim(), abilityDescription: abilityDescription.trim() };
    try {
      const result = await generateCardFromDraft({ type: kind.type, grade: kind.grade, name: input.name, description: input.description, abilityDescription: input.abilityDescription, ...(kind.grade && kind.grade >= 5 ? { requestedType: kind.type as "character" | "effect" } : {}) });
      if (result.requiresReference && result.candidate && result.references) {
        setPending({ id, candidate: result.candidate, input, references: result.references, index: 0 });
        setSelectedTargetId("");
        setMessage(["진화·삽입 대상을 선택하거나 나중에 지정할 수 있습니다."]);
      } else if (result.accepted && result.card) {
        const card = { ...(result.card as LibraryCard), id, status: "confirmed" as const, input, imageUrl: imageUrl || undefined, statRevisionCount: 0, createdAt: Date.now() };
        setLibrary((current) => [...current, card]); setName(""); setDescription(""); setAbilityDescription(""); setImageUrl("");
        setMessage([`${card.name} 카드를 보관함에 저장했습니다.`]);
      } else throw new Error(result.error?.reasons?.join(" ") ?? "카드를 만들지 못했습니다.");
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
      await finishCandidate(pending.id, nextCandidate, pending.input);
    } catch (error) { setMessage([error instanceof Error ? error.message : "대상을 지정하지 못했습니다."]); }
  };

  const saveForLater = () => {
    if (!pending) return;
    setLibrary((current) => [...current, { ...(pending.candidate as LibraryCard), id: pending.id, name: pending.input!.name, status: "target-pending", pendingCandidate: pending.candidate, pendingReferences: pending.references.slice(pending.index), input: pending.input, imageUrl: imageUrl || undefined, createdAt: Date.now() }]);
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

  const deckValidation = activeDeck ? validateLibraryDeck({ library, placements: activeDeck.placements ?? {} }) : { valid: false, reasons: ["덱이 없습니다."], cards: [] };

  return <main className="creation-shell">
    <header className="creation-topbar"><strong>DIY CARD BATTLE</strong><button className="creation-back-button" onClick={onBack}>← 뒤로 가기</button></header>
    <section className="creation-page"><div className="creation-heading"><div><span className="eyebrow">CARD LIBRARY</span><h1>카드 제작·보관함</h1><p>슬롯과 무관하게 카드를 만들고, 아래에서 덱에 배치합니다.</p></div><p className="card-ai-mode">{aiMode === "live" ? `실제 AI · 요청 ${usage.total} (성공 ${usage.succeeded} / 실패 ${usage.failed} / 429 ${usage.rateLimited})` : "개발 모드 · Gemini 0회"}</p></div>
      <div className="creation-workspace">
        <section className="creation-editor">
          <div className="slot-grid library-kind-grid">{CARD_LIBRARY_KINDS.map((entry) => <button type="button" className={`slot-button${kindId === entry.id ? " is-selected" : ""}`} key={entry.id} onClick={() => setKindId(entry.id)}><strong>{entry.label}</strong></button>)}</div>
          <label className="idea-field"><span>카드 이름</span><input value={name} onChange={(event) => setName(event.target.value)} placeholder="카드 이름" /></label>
          <label className="idea-field"><span>실제 카드 설명</span><textarea rows={3} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="게임 카드에 표시할 문구" /></label>
          <label className="idea-field"><span>능력 설명</span><textarea rows={6} value={abilityDescription} onChange={(event) => setAbilityDescription(event.target.value)} placeholder="능력과 조건을 자유롭게 입력" /></label>
          <label className="card-image-actions">이미지 선택<input type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; if (!file) return; void optimizeImage(file).then(setImageUrl).catch((error) => setMessage([error.message])); }} /></label>
          {pending && currentReference ? <section className="creation-result"><h3>{currentReference.kind === "designated-evolution" ? "진화" : "강제 삽입"} 대상 선택</h3><p>{currentReference.sourceText}</p><select value={selectedTargetId} onChange={(event) => setSelectedTargetId(event.target.value)}><option value="">대상 카드 선택</option>{targetCandidates.map((card) => <option key={card.id} value={card.id}>{card.name} · {card.grade ? `${card.grade}성 ` : ""}{card.type}</option>)}</select><div className="card-image-actions"><button type="button" disabled={!selectedTargetId} onClick={() => void bindPending()}>이 대상으로 확정</button><button type="button" onClick={saveForLater}>나중에 지정</button></div></section> : <button className="generate-button" type="button" disabled={busy} onClick={() => void createCard()}>{busy ? "AI 검증 중…" : "카드 1장 만들기"}</button>}
          {message.length > 0 && <section className="creation-rejection" role="status">{message.map((text) => <p key={text}>{text}</p>)}</section>}
        </section>
        <aside className="slot-sidebar"><div className="slot-sidebar-heading"><div><span>LIBRARY</span><h2>카드 보관함</h2></div><p>{library.length}장</p></div>{library.map((card) => <article className="creation-result" key={card.id}><header><h3>{card.name}</h3><b>{card.grade ? `${card.grade}성` : "조커"}</b></header><p>{card.description}</p><small>{card.status === "target-pending" ? "대상 미지정" : "확정"}</small>{card.type === "character" && card.status === "confirmed" ? <button type="button" disabled={(card.statRevisionCount ?? 0) >= 1} onClick={() => reviseStats(card)}>{(card.statRevisionCount ?? 0) >= 1 ? "스탯 수정 완료" : "스탯 1회 수정"}</button> : null}{card.status === "target-pending" && card.pendingCandidate && card.pendingReferences ? <button type="button" onClick={() => { setPending({ id: card.id, candidate: card.pendingCandidate!, input: card.input, references: card.pendingReferences!, index: 0 }); setSelectedTargetId(""); setLibrary((current) => current.filter((entry) => entry.id !== card.id)); }}>대상 지정</button> : null}<button type="button" onClick={() => { const refs = findCardsReferencing(library, card.id); if (refs.length && !confirm(`이 카드를 참조하는 카드가 ${refs.length}장 있습니다. 삭제해도 스냅샷 능력은 유지됩니다. 삭제할까요?`)) return; setLibrary((current) => current.filter((entry) => entry.id !== card.id)); }}>삭제</button></article>)}</aside>
      </div>
      <section className="creation-editor deck-builder"><h2>덱 구성</h2>{activeDeck && Object.keys(CARD_CREATION_SLOTS).map((slotId) => { const used = new Set(Object.entries(activeDeck.placements ?? {}).filter(([id]) => id !== slotId).map(([, id]) => id)); const placementCards = Object.fromEntries(Object.entries(activeDeck.placements ?? {}).map(([id, value]) => [id, library.find((card) => card.id === value)])); const candidates = library.filter((card) => card.status === "confirmed" && !used.has(card.id) && cardMatchesSlot(card, slotId, placementCards)); return <label className="room-field" key={slotId}><span>{SLOT_LABELS[slotId]}</span><select value={activeDeck.placements?.[slotId] ?? ""} onChange={(event) => updatePlacement(slotId, event.target.value)}><option value="">카드 선택</option>{candidates.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}</select></label>; })}<section className={deckValidation.valid ? "creation-result" : "creation-rejection"}><strong>{deckValidation.valid ? "덱 확정 완료 · AI 호출 0회" : "덱을 확정할 수 없습니다."}</strong>{!deckValidation.valid && deckValidation.reasons.map((reason) => <p key={reason}>{reason}</p>)}</section></section>
    </section>
  </main>;
}
