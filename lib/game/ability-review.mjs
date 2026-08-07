import {
  ABILITY_RESOLUTION_LAYERS,
  EFFECT_TYPE_COEFFICIENTS,
} from "./core.mjs";

function cloneReview(review) {
  return { ...review };
}

export function createAbilityReviewRegistry({
  idFactory = () => crypto.randomUUID(),
  now = () => new Date().toISOString(),
} = {}) {
  const reviews = [];
  const customCoefficients = {};
  const customLayers = {};

  const getCoefficientTable = () => ({
    ...EFFECT_TYPE_COEFFICIENTS,
    ...customCoefficients,
  });
  const getResolutionLayerTable = () => ({
    ...ABILITY_RESOLUTION_LAYERS,
    ...customLayers,
  });

  const submit = ({ effectType, abilityText = "" }) => {
    const normalizedType = typeof effectType === "string" ? effectType.trim() : "";
    const normalizedText = typeof abilityText === "string" ? abilityText.trim() : "";

    if (!normalizedType) {
      return {
        accepted: false,
        error: {
          code: "ABILITY_TYPE_REQUIRED",
          reason: "능력 유형을 판정하지 못해 카드 제작이 반려되었습니다.",
        },
      };
    }

    const coefficients = getCoefficientTable();
    const layers = getResolutionLayerTable();
    if (Object.hasOwn(coefficients, normalizedType) && Object.hasOwn(layers, normalizedType)) {
      return {
        accepted: true,
        abilityType: {
          effectType: normalizedType,
          coefficient: coefficients[normalizedType],
          resolutionLayer: layers[normalizedType],
        },
      };
    }

    let review = reviews.find(
      (item) =>
        item.status === "pending" &&
        item.effectType === normalizedType &&
        item.abilityText === normalizedText,
    );

    if (!review) {
      review = {
        id: idFactory(),
        effectType: normalizedType,
        abilityText: normalizedText,
        status: "pending",
        createdAt: now(),
      };
      reviews.push(review);
    }

    return {
      accepted: false,
      error: {
        code: "UNCONFIRMED_ABILITY_TYPE",
        reviewId: review.id,
        reason: `능력 유형 "${normalizedType}"의 계수와 처리 순서가 아직 확정되지 않아 카드 제작이 반려되었습니다. 관리자 검토 대기열에 등록했습니다.`,
      },
    };
  };

  const submitRejectedCondition = ({ effectType = "forcedReplacement", abilityText = "", reasons = [] }) => {
    const normalizedText = typeof abilityText === "string" ? abilityText.trim() : "";
    const normalizedReasons = Array.isArray(reasons) ? reasons.filter((reason) => typeof reason === "string" && reason.trim()) : [];
    let review = reviews.find((item) => item.status === "pending" && item.reviewKind === "unsupported-condition" && item.effectType === effectType && item.abilityText === normalizedText);
    if (!review) {
      review = { id: idFactory(), reviewKind: "unsupported-condition", effectType, abilityText: normalizedText, reasons: normalizedReasons, status: "pending", createdAt: now() };
      reviews.push(review);
    }
    return { accepted: false, error: { code: "UNSUPPORTED_ABILITY_CONDITION", reviewId: review.id, reason: "지원하지 않는 능력 조건이라 카드 제작이 반려되었고 관리자 검토 대기열에 등록했습니다." } };
  };

  const approve = ({ reviewId, coefficient, resolutionLayer }) => {
    const review = reviews.find((item) => item.id === reviewId);
    if (!review || review.status !== "pending") {
      throw new RangeError("확인할 수 있는 미처리 검토 항목이 아닙니다.");
    }
    if (review.reviewKind === "unsupported-condition") {
      throw new RangeError("미지원 조건은 계수 승인으로 처리할 수 없습니다. 조건 규칙을 구현한 뒤 별도로 재검토해야 합니다.");
    }
    if (!Number.isFinite(coefficient) || coefficient <= 0) {
      throw new RangeError("계수는 0보다 큰 숫자여야 합니다.");
    }
    if (!Number.isInteger(resolutionLayer) || resolutionLayer < 1 || resolutionLayer > 6) {
      throw new RangeError("처리 레이어는 1~6 사이의 정수여야 합니다.");
    }

    customCoefficients[review.effectType] = coefficient;
    customLayers[review.effectType] = resolutionLayer;
    const approvedAt = now();
    for (const item of reviews) {
      if (item.status === "pending" && !item.reviewKind && item.effectType === review.effectType) {
        item.status = "approved";
        item.coefficient = coefficient;
        item.resolutionLayer = resolutionLayer;
        item.approvedAt = approvedAt;
      }
    }

    return {
      effectType: review.effectType,
      coefficient,
      resolutionLayer,
    };
  };

  const reject = ({ reviewId, reason }) => {
    const review = reviews.find((item) => item.id === reviewId);
    if (!review || review.status !== "pending") {
      throw new RangeError("확인할 수 있는 미처리 검토 항목이 아닙니다.");
    }
    const normalizedReason = typeof reason === "string" ? reason.trim() : "";
    if (!normalizedReason) {
      throw new RangeError("관리자 반려 사유가 필요합니다.");
    }
    review.status = "rejected";
    review.rejectionReason = normalizedReason;
    review.reviewedAt = now();
    return cloneReview(review);
  };

  const snapshot = () => ({
    pending: reviews.filter((item) => item.status === "pending").map(cloneReview),
    reviewed: reviews.filter((item) => item.status !== "pending").map(cloneReview),
    customAbilityTypes: Object.keys(customCoefficients).map((effectType) => ({
      effectType,
      coefficient: customCoefficients[effectType],
      resolutionLayer: customLayers[effectType],
    })),
  });

  return {
    approve,
    reject,
    getCoefficientTable,
    getResolutionLayerTable,
    snapshot,
    submit,
    submitRejectedCondition,
  };
}
