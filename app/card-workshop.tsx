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

export default function CardWorkshop({ mode, onNavigate, onBack }: { mode: "create" | "library" | "deck"; onNavigate: (mode: "create" | "library" | "deck") => void; onBack: () => void }) {
  const [library, setLibrary] = useState<LibraryCard[]>([]);
  const [decks, setDecks] = useState<StoredDeck[]>([]);
  const [activeDeckId, setActiveDeckId] = useState<string | null>(null);
  const [newDeckName, setNewDeckName] = useState("");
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
    ? { eyebrow: "CARD MAKER", title: "카드 만들기", description: "슬롯과 관계없이 새 카드를 만들어 보관함에 저장합니다." }
    : mode === "library"
      ? { eyebrow: "CARD LIBRARY", title: "보관함", description: "만든 카드와 대상 지정 상태를 확인하고 관리합니다." }
      : { eyebrow: "DECK BUILDER", title: "덱 구성하기", description: "보관함 카드 중 규칙에 맞는 카드 7장을 슬롯에 배치합니다." };

  return <main className="creation-shell">
    <header className="creation-topbar"><strong>DIY CARD BATTLE</strong><nav className="workshop-nav" aria-label="카드 관리"><button className={mode === "create" ? "is-active" : ""} onClick={() => onNavigate("create")}>카드 만들기</button><button className={mode === "library" ? "is-active" : ""} onClick={() => onNavigate("library")}>보관함</button><button className={mode === "deck" ? "is-active" : ""} onClick={() => onNavigate("deck")}>덱 구성</button></nav><button className="creation-back-button" onClick={onBack}>← 시작 화면</button></header>
    <section className="creation-page"><div className="creation-heading"><div><span className="eyebrow">{pageCopy.eyebrow}</span><h1>{pageCopy.title}</h1><p>{pageCopy.description}</p></div>{mode === "create" ? <p className="card-ai-mode">{aiMode === "live" ? `실제 AI · 요청 ${usage.total} (성공 ${usage.succeeded} / 실패 ${usage.failed} / 429 ${usage.rateLimited})` : "개발 모드 · Gemini 0회"}</p> : null}</div>
      {mode === "create" ? <div className="creation-workspace creation-workspace-single">
        <section className="creation-editor">
          <div className="slot-grid library-kind-grid">{CARD_LIBRARY_KINDS.map((entry) => <button type="button" className={`slot-button${kindId === entry.id ? " is-selected" : ""}`} key={entry.id} onClick={() => setKindId(entry.id)}><strong>{entry.label}</strong></button>)}</div>
          <label className="idea-field"><span>카드 이름</span><input value={name} onChange={(event) => setName(event.target.value)} placeholder="카드 이름" /></label>
          <label className="idea-field"><span>실제 카드 설명</span><textarea rows={3} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="게임 카드에 표시할 문구" /></label>
          <label className="idea-field"><span>능력 설명</span><textarea rows={6} value={abilityDescription} onChange={(event) => setAbilityDescription(event.target.value)} placeholder="능력과 조건을 자유롭게 입력" /></label>
          <section className="card-image-field"><div><strong>카드 이미지</strong><small>선택 사항 · 긴 변 기준 900px 이하 WebP로 저장됩니다.</small></div>{imageUrl ? <img src={imageUrl} alt="선택한 카드 이미지 미리보기" /> : <div className="card-image-placeholder">이미지 없음</div>}<div className="card-image-actions"><label>{imageUrl ? "이미지 교체" : "이미지 선택"}<input type="file" accept="image/*" onChange={(event) => { const file = event.target.files?.[0]; event.currentTarget.value = ""; if (!file) return; void optimizeImage(file).then(setImageUrl).catch((error) => setMessage([error.message])); }} /></label>{imageUrl ? <button type="button" onClick={() => setImageUrl("")}>이미지 삭제</button> : null}</div></section>
          {pending && currentReference ? <section className="creation-result"><h3>{currentReference.kind === "designated-evolution" ? "진화" : "강제 삽입"} 대상 선택</h3><p>{currentReference.sourceText}</p><select value={selectedTargetId} onChange={(event) => setSelectedTargetId(event.target.value)}><option value="">대상 카드 선택</option>{targetCandidates.map((card) => <option key={card.id} value={card.id}>{card.name} · {card.grade ? `${card.grade}성 ` : ""}{card.type}</option>)}</select><div className="card-image-actions"><button type="button" disabled={!selectedTargetId} onClick={() => void bindPending()}>이 대상으로 확정</button><button type="button" onClick={saveForLater}>나중에 지정</button></div></section> : <button className="generate-button" type="button" disabled={busy} onClick={() => void createCard()}>{busy ? "AI 검증 중…" : "카드 1장 만들기"}</button>}
          {message.length > 0 && <section className="creation-rejection" role="status">{message.map((text) => <p key={text}>{text}</p>)}</section>}
        </section>
      </div> : null}
      {mode === "library" ? <section className="library-page"><header><h2>내 카드</h2><p>{library.length}장</p></header>{library.length === 0 ? <div className="empty-workshop"><strong>아직 만든 카드가 없습니다.</strong><button type="button" onClick={() => onNavigate("create")}>첫 카드 만들기</button></div> : <div className="library-card-grid">{library.map((card) => { const abilityText = card.input?.abilityDescription?.trim() || (card.runtimeAbilities ?? []).map((ability: Record<string, any>) => ability.sourceText).filter(Boolean).join("\n") || "능력 없음"; return <article className="creation-result" key={card.id}>{card.imageUrl ? <img className="creation-result-image" src={card.imageUrl} alt="" /> : null}<header><h3>{card.name}</h3><b>{card.grade ? `${card.grade}성` : "조커"}</b></header><p>{card.description}</p><dl className="library-card-stats">{card.type === "character" ? <><div><dt>공격력</dt><dd>{card.attack}</dd></div><div><dt>체력</dt><dd>{card.effectiveMaxHealth ?? Math.round(Number(card.health ?? 0) * 1.5)}</dd></div></> : card.type === "effect" ? <div><dt>지속</dt><dd>{card.fixedTurns}턴</dd></div> : <div><dt>사용</dt><dd>즉시</dd></div>}</dl><section className="library-card-ability"><strong>능력</strong><p>{abilityText}</p></section><small>{card.status === "target-pending" ? "대상 미지정" : "확정"}</small><div className="library-card-actions">{card.type === "character" && card.status === "confirmed" ? <button type="button" disabled={(card.statRevisionCount ?? 0) >= 1} onClick={() => reviseStats(card)}>{(card.statRevisionCount ?? 0) >= 1 ? "스탯 수정 완료" : "스탯 1회 수정"}</button> : null}{card.status === "target-pending" && card.pendingCandidate && card.pendingReferences ? <button type="button" onClick={() => { setPending({ id: card.id, candidate: card.pendingCandidate!, input: card.input, references: card.pendingReferences!, index: 0 }); setSelectedTargetId(""); setLibrary((current) => current.filter((entry) => entry.id !== card.id)); onNavigate("create"); }}>대상 지정</button> : null}<button type="button" onClick={() => { const refs = findCardsReferencing(library, card.id); if (refs.length && !confirm(`이 카드를 참조하는 카드가 ${refs.length}장 있습니다. 삭제해도 스냅샷 능력은 유지됩니다. 삭제할까요?`)) return; setLibrary((current) => current.filter((entry) => entry.id !== card.id)); }}>삭제</button></div></article>; })}</div>}</section> : null}
      {mode === "deck" ? <><section className="deck-management" aria-label="덱 관리"><div className="deck-tabs" role="tablist" aria-label="내 덱 선택">{userDecks.map((deck) => <button type="button" role="tab" aria-selected={deck.id === activeDeck?.id} className={deck.id === activeDeck?.id ? "is-active" : ""} key={deck.id} onClick={() => setActiveDeckId(deck.id)}><strong>{deck.name || "이름 없는 덱"}</strong><small>{Object.keys(deck.placements ?? {}).length}/7</small></button>)}</div><div className="deck-name-editor"><label><span>선택한 덱 이름</span><input value={activeDeck?.name ?? ""} onChange={(event) => renameActiveDeck(event.target.value)} onBlur={(event) => { if (!event.target.value.trim()) renameActiveDeck("이름 없는 덱"); }} /></label></div><div className="new-deck-form"><label><span>새 덱 이름</span><input value={newDeckName} onChange={(event) => setNewDeckName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") addDeck(); }} placeholder="예: 도영의 공격 덱" /></label><button type="button" onClick={addDeck}>새 덱 추가</button></div></section>{message.length > 0 ? <section className="deck-message" role="status">{message.map((text) => <p key={text}>{text}</p>)}</section> : null}<section className="creation-editor deck-builder"><header className="deck-builder-heading"><div><span>현재 선택</span><h2>{activeDeck?.name || "이름 없는 덱"}</h2></div><strong>{Object.keys(activeDeck?.placements ?? {}).length}/7</strong></header>{activeDeck && Object.keys(CARD_CREATION_SLOTS).map((slotId) => { const used = new Set(Object.entries(activeDeck.placements ?? {}).filter(([id]) => id !== slotId).map(([, id]) => id)); const placementCards = Object.fromEntries(Object.entries(activeDeck.placements ?? {}).map(([id, value]) => [id, library.find((card) => card.id === value)])); const candidates = library.filter((card) => card.status === "confirmed" && !used.has(card.id) && cardMatchesSlot(card, slotId, placementCards)); return <label className="room-field" key={slotId}><span>{SLOT_LABELS[slotId]}</span><select value={activeDeck.placements?.[slotId] ?? ""} onChange={(event) => updatePlacement(slotId, event.target.value)}><option value="">카드 선택</option>{candidates.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}</select></label>; })}<section className={deckValidation.valid ? "creation-result" : "creation-rejection"}><strong>{deckValidation.valid ? "덱 확정 완료 · AI 호출 0회" : "덱을 확정할 수 없습니다."}</strong>{!deckValidation.valid && deckValidation.reasons.map((reason) => <p key={reason}>{reason}</p>)}</section></section></> : null}
    </section>
  </main>;
}
