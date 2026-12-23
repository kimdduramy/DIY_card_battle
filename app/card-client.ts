export type CardCreationResponse = {
  accepted: boolean;
  card?: Record<string, unknown>;
  candidate?: Record<string, unknown>;
  requiresReference?: boolean;
  references?: Array<{ programId: string; kind: "designated-evolution" | "insert-card"; sourceText: string }>;
  diagnostics?: Record<string, unknown>;
  aiMode?: "development" | "live" | "provided";
  error?: {
    code: string;
    reasons: string[];
    reviewIds?: string[];
    diagnostics?: Record<string, unknown>;
    retryAfterSeconds?: number;
  };
};

export type DeckFinalizationResponse = {
  accepted: boolean;
  aiMode: "development" | "live";
  results?: Array<{ slot: string; accepted: boolean; card?: Record<string, unknown>; error?: CardCreationResponse["error"] }>;
  error?: CardCreationResponse["error"];
};

export async function finalizeStructuredCard(input: {
  slot: string;
  draftText: string;
  candidate: Record<string, unknown>;
}) {
  const response = await fetch("/api/cards", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const result = await response.json() as CardCreationResponse;
  if (!response.ok && !result.error) throw new Error("카드 생성 결과를 검증하지 못했습니다.");
  return result;
}

export async function generateCardFromDraft(input: {
  type?: "character" | "effect" | "joker";
  grade?: number | null;
  name?: string;
  description?: string;
  abilityDescription?: string;
  slot?: string;
  draftText?: string;
  requestedType?: "character" | "effect";
}) {
  const response = await fetch("/api/cards", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const result = await response.json() as CardCreationResponse;
  if (!response.ok && !result.error) throw new Error("AI 카드 생성 요청을 처리하지 못했습니다.");
  return result;
}

export type CardBatchInput = {
  id: string;
  type: "character" | "effect" | "joker";
  /** 비워 두면 서버가 AI 비교 순서로 성급을 배정합니다. */
  grade?: number | null;
  name: string;
  description: string;
  abilityDescription: string;
};

export type CardBatchResponse = {
  results?: Array<CardCreationResponse & { id: string; grade: number | null }>;
  model?: string | null;
  error?: CardCreationResponse["error"];
};

/** 목록에 담은 카드 전부를 AI 호출 한 번으로 분류합니다. */
export async function generateCardBatch(cards: CardBatchInput[]) {
  const response = await fetch("/api/cards", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cards }) });
  const result = await response.json() as CardBatchResponse;
  if (!result.results) throw new Error(result.error?.reasons?.join(" ") ?? "AI 카드 생성 요청을 처리하지 못했습니다.");
  return { results: result.results, model: result.model ?? null };
}

/** @deprecated 슬롯 기반 기존 화면이 제거되면 함께 삭제합니다. */
export async function finalizeDeckDrafts(deckDrafts: Array<{ slot: string; draftText: string; requestedType?: "character" | "effect" }>) {
  const response = await fetch("/api/cards", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deckDrafts }) });
  return await response.json() as DeckFinalizationResponse;
}

export async function getCardAiMode() {
  const response = await fetch("/api/cards");
  if (!response.ok) throw new Error("카드 AI 모드를 확인하지 못했습니다.");
  const result = await response.json() as { aiMode?: "development" | "live" };
  return result.aiMode ?? "development";
}

export type GeminiUsage = { total: number; succeeded: number; failed: number; rateLimited: number; startedAt: number };

export async function getCardAiStatus() {
  const response = await fetch("/api/cards");
  if (!response.ok) throw new Error("카드 AI 상태를 확인하지 못했습니다.");
  const result = await response.json() as { aiMode?: "development" | "live"; geminiUsage?: GeminiUsage };
  return {
    aiMode: result.aiMode ?? "development",
    geminiUsage: result.geminiUsage ?? { total: 0, succeeded: 0, failed: 0, rateLimited: 0, startedAt: Date.now() },
  };
}
