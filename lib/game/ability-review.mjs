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

  const approve = ({ reviewId, coefficient, resolutionLayer }) => {
    const review = reviews.find((item) => item.id === reviewId);
    if (!review || review.status !== "pending") {
      throw new RangeError("확인할 수 있는 미처리 검토 항목이 아닙니다.");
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
      if (item.status === "pending" && item.effectType === review.effectType) {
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
    getCoefficientTable,
    getResolutionLayerTable,
    snapshot,
    submit,
  };
}
