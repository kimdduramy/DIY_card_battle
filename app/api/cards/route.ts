import {
  approveCardCreationReview,
  finalizeCardCreation,
  getCardCreationReviews,
  rejectCardCreationReview,
} from "../../../lib/game/card-creation-store.mjs";
import { generateCardCandidateWithGemini } from "../../../lib/game/gemini-card-generator.mjs";
import { generateDevelopmentCardCandidate } from "../../../lib/game/development-card-generator.mjs";
import { getGeminiUsage } from "../../../lib/game/gemini-usage.mjs";

const cardAiMode = process.env.CARD_AI_MODE === "live" ? "live" : "development";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    let candidate = body.candidate ?? (cardAiMode === "live"
      ? await generateCardCandidateWithGemini(body)
      : generateDevelopmentCardCandidate(body));
    if (!body.candidate) {
      candidate = { ...candidate, runtimeAbilities: (candidate.runtimeAbilities ?? []).map((program) => {
        if (!["designated-evolution", "insert-card"].includes(program?.action?.kind)) return program;
        const { cardTemplate: _ignoredTemplate, referenceCardId: _ignoredReference, ...action } = program.action;
        return { ...program, action };
      }) };
    }
    const pendingReferences = (candidate.runtimeAbilities ?? []).filter((program) => ["designated-evolution", "insert-card"].includes(program?.action?.kind) && !program.action.referenceCardId);
    if (pendingReferences.length > 0) {
      return Response.json({ accepted: false, requiresReference: true, candidate, aiMode: body.candidate ? "provided" : cardAiMode, references: pendingReferences.map((program) => ({ programId: program.id, kind: program.action.kind, sourceText: program.sourceText })) }, { status: 202 });
    }
    const draftText = body.draftText ?? `이름: ${body.name}\n능력: ${body.abilityDescription}\n설명: ${body.description || "설명 없음"}`;
    const result = finalizeCardCreation({ ...body, draftText, candidate });
    return Response.json({ ...result, aiMode: body.candidate ? "provided" : cardAiMode }, { status: result.accepted ? 200 : 422 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "카드 생성 요청을 처리하지 못했습니다.";
    const isObjectError = error && typeof error === "object";
    const isRateLimited = isObjectError && "status" in error && error.status === 429;
    const code = isRateLimited
      ? "GEMINI_RATE_LIMITED"
      : isObjectError && "code" in error && error.code === "GEMINI_KEY_MISSING"
        ? "GEMINI_KEY_MISSING"
        : "AI_GENERATION_FAILED";
    const retryAfterSeconds = isRateLimited && "retryAfterSeconds" in error && Number.isFinite(error.retryAfterSeconds)
      ? error.retryAfterSeconds
      : undefined;
    const status = isRateLimited ? 429 : code === "GEMINI_KEY_MISSING" ? 503 : 502;
    return Response.json(
      { accepted: false, error: { code, reasons: [message], ...(retryAfterSeconds ? { retryAfterSeconds } : {}) } },
      { status, headers: retryAfterSeconds ? { "Retry-After": String(retryAfterSeconds) } : undefined },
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
