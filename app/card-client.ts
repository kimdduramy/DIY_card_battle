export type CardCreationResponse = {
  accepted: boolean;
  card?: Record<string, unknown>;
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
  slot: string;
  draftText: string;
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

export async function finalizeDeckDrafts(deckDrafts: Array<{
  slot: string;
  draftText: string;
  requestedType?: "character" | "effect";
}>) {
  const response = await fetch("/api/cards", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deckDrafts }),
  });
  const result = await response.json() as DeckFinalizationResponse;
  if (!response.ok && !result.error && !result.results) throw new Error("최종 덱 검증 요청을 처리하지 못했습니다.");
  return result;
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
