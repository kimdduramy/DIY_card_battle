import {
  approveCardCreationReview,
  finalizeCardCreation,
  getCardCreationReviews,
  rejectCardCreationReview,
} from "../../../lib/game/card-creation-store.mjs";
import { assignGrades, finalizeWithNumbers, findGradeSetIssue, REFERENCE_ACTIONS, resolveClassifiedCard } from "../../../lib/game/card-batch.mjs";
import { classifyCards, MAX_CARDS_PER_REQUEST, normalizeCardInput } from "../../../lib/game/card-classifier.mjs";
import { classifyCardForDevelopment, generateDevelopmentCardCandidate } from "../../../lib/game/development-card-generator.mjs";
import { getGeminiUsage } from "../../../lib/game/gemini-usage.mjs";

const cardAiMode = process.env.CARD_AI_MODE === "live" ? "live" : "development";

type RuntimeProgram = { action?: { kind?: string; cardTemplate?: unknown } };

function badRequest(reason: string) {
  return Response.json({ accepted: false, error: { code: "INVALID_CARD_REQUEST", reasons: [reason] } }, { status: 400 });
}

async function createCards(inputs: Array<Record<string, unknown>>) {
  if (inputs.length < 1 || inputs.length > MAX_CARDS_PER_REQUEST) {
    return badRequest(`카드는 한 번에 1~${MAX_CARDS_PER_REQUEST}장까지 만들 수 있습니다.`);
  }
  let cards;
  try {
    cards = inputs.map(normalizeCardInput);
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "카드 입력이 올바르지 않습니다.");
  }
  const gradeIssue = findGradeSetIssue(cards);
  if (gradeIssue) return badRequest(gradeIssue);
  const { model, classifications, gradeOrder } = cardAiMode === "live"
    ? await classifyCards(cards)
    : { model: null, classifications: cards.map(classifyCardForDevelopment), gradeOrder: [] };
  const graded = assignGrades({ cards, classifications, gradeOrder });
  const results = graded.cards.map((card, index) => {
    const id = String(inputs[index].id ?? `card-${index + 1}`).slice(0, 80);
    return { id, grade: card.grade, ...resolveClassifiedCard({ card, classification: graded.classifications[index], idPrefix: id, finalize: finalizeCardCreation }) };
  });
  return Response.json({ results, model, aiMode: cardAiMode });
}

export async function POST(request: Request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return badRequest("요청 형식이 올바르지 않습니다.");
  }
  try {
    if (Array.isArray(body?.cards)) return await createCards(body.cards);
    if (!body?.candidate && cardAiMode === "live") return badRequest("카드 목록(cards)이 필요합니다.");

    // 진화·삽입 대상을 고른 뒤의 확정, 또는 개발 모드의 슬롯 미리보기.
    const candidate = body.candidate ?? generateDevelopmentCardCandidate(body);
    const aiMode = body.candidate ? "provided" : cardAiMode;
    if ((candidate.runtimeAbilities ?? []).some((program: RuntimeProgram) => REFERENCE_ACTIONS.includes(program?.action?.kind ?? "") && !program.action?.cardTemplate)) {
      return badRequest("진화·강제 삽입 능력의 대상 카드를 먼저 선택해야 합니다.");
    }
    const draftText = body.draftText ?? `이름: ${body.name}\n능력: ${body.abilityDescription}\n설명: ${body.description || "설명 없음"}`;
    const result = body.candidate?.statFocus
      ? finalizeWithNumbers({ candidate, draftText, finalize: finalizeCardCreation })
      : finalizeCardCreation({ ...body, draftText, candidate });
    return Response.json({ ...result, aiMode }, { status: result.accepted ? 200 : 422 });
  } catch (error) {
    const details = (error && typeof error === "object" ? error : {}) as { status?: number; code?: string; retryAfterSeconds?: number };
    const message = error instanceof Error ? error.message : "카드 생성 요청을 처리하지 못했습니다.";
    const isRateLimited = details.status === 429;
    const code = isRateLimited ? "AI_RATE_LIMITED" : details.code === "AI_KEY_MISSING" ? "AI_KEY_MISSING" : "AI_GENERATION_FAILED";
    const retryAfterSeconds = isRateLimited ? details.retryAfterSeconds : undefined;
    return Response.json(
      { accepted: false, error: { code, reasons: [message], ...(retryAfterSeconds ? { retryAfterSeconds } : {}) } },
      {
        status: isRateLimited ? 429 : code === "AI_KEY_MISSING" ? 503 : 502,
        headers: retryAfterSeconds ? { "Retry-After": String(retryAfterSeconds) } : undefined,
      },
    );
  }
}

export function GET() {
  return Response.json({ reviews: getCardCreationReviews(), aiMode: cardAiMode, geminiUsage: getGeminiUsage() });
}

export async function PATCH(request: Request) {
  const adminToken = process.env.CARD_ADMIN_TOKEN;
  if (!adminToken) {
    return Response.json({ error: { code: "ADMIN_NOT_CONFIGURED", reasons: ["관리자 인증이 아직 설정되지 않았습니다."] } }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${adminToken}`) {
    return Response.json({ error: { code: "ADMIN_UNAUTHORIZED", reasons: ["관리자 인증에 실패했습니다."] } }, { status: 401 });
  }
  try {
    const body = await request.json();
    const result = body.action === "approve"
      ? approveCardCreationReview({ reviewId: body.reviewId, coefficient: body.coefficient, resolutionLayer: body.resolutionLayer })
      : body.action === "reject"
        ? rejectCardCreationReview({ reviewId: body.reviewId, reason: body.reason })
        : null;
    if (!result) {
      return Response.json({ error: { code: "INVALID_ADMIN_ACTION", reasons: ["지원하지 않는 관리자 작업입니다."] } }, { status: 400 });
    }
    return Response.json({ result, reviews: getCardCreationReviews() });
  } catch (error) {
    return Response.json({
      error: {
        code: "ADMIN_REVIEW_FAILED",
        reasons: [error instanceof Error ? error.message : "검토 항목을 처리하지 못했습니다."],
      },
    }, { status: 422 });
  }
}
