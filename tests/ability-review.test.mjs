import assert from "node:assert/strict";
import test from "node:test";

import { createAbilityReviewRegistry } from "../lib/game/ability-review.mjs";
import {
  calculatePowerScore,
  orderAbilityResolutions,
} from "../lib/game/core.mjs";

test("미확정 능력은 구체적인 반려 사유와 함께 검토 대기열에 등록한다", () => {
  const registry = createAbilityReviewRegistry({
    idFactory: () => "review-1",
    now: () => "2026-08-05T00:00:00.000Z",
  });

  const result = registry.submit({
    effectType: "turnOrderReversal",
    abilityText: "턴 순서를 뒤집는다.",
  });

  assert.equal(result.accepted, false);
  assert.equal(result.error.code, "UNCONFIRMED_ABILITY_TYPE");
  assert.match(result.error.reason, /계수와 처리 순서가 아직 확정되지 않아/);
  assert.equal(registry.snapshot().pending[0].id, "review-1");
});

test("관리자가 계수와 레이어를 승인하면 계산과 정렬에 사용할 수 있다", () => {
  const registry = createAbilityReviewRegistry({
    idFactory: () => "review-2",
    now: () => "2026-08-05T00:00:00.000Z",
  });
  const submitted = registry.submit({ effectType: "turnOrderReversal" });

  registry.approve({
    reviewId: submitted.error.reviewId,
    coefficient: 4,
    resolutionLayer: 5,
  });

  assert.equal(registry.submit({ effectType: "turnOrderReversal" }).accepted, true);
  assert.equal(
    calculatePowerScore({
      cardType: "effect",
      effectType: "turnOrderReversal",
      magnitude: 2,
      scope: "self",
      condition: "always",
      effectCoefficients: registry.getCoefficientTable(),
    }),
    8,
  );
  assert.deepEqual(
    orderAbilityResolutions(
      [
        { id: "stat", effectType: "statChange" },
        { id: "reverse", effectType: "turnOrderReversal" },
      ],
      registry.getResolutionLayerTable(),
    ).map(({ id }) => id),
    ["reverse", "stat"],
  );
});

test("지원하지 않는 제작자 조건은 사유와 원문을 관리자 대기열에 저장한다", () => {
  const registry = createAbilityReviewRegistry({ idFactory: () => "condition-review", now: () => "2026-08-07T00:00:00.000Z" });
  const result = registry.submitRejectedCondition({
    abilityText: "상대가 가장 아끼는 캐릭터로 교체한다",
    reasons: ["객관적으로 판정할 수 없는 조건입니다."],
  });
  assert.equal(result.accepted, false);
  assert.equal(result.error.reviewId, "condition-review");
  assert.deepEqual(registry.snapshot().pending[0].reasons, ["객관적으로 판정할 수 없는 조건입니다."]);
  assert.equal(registry.snapshot().pending[0].reviewKind, "unsupported-condition");
});

test("관리자는 검토 항목을 사유와 함께 반려하고 같은 문장의 재검토를 다시 받을 수 있다", () => {
  let sequence = 0;
  const registry = createAbilityReviewRegistry({ idFactory: () => `review-${++sequence}`, now: () => "2026-08-07T01:00:00.000Z" });
  const first = registry.submitRejectedCondition({ abilityText: "판정할 수 없는 조건", reasons: ["객관적 기준 없음"] });
  const rejected = registry.reject({ reviewId: first.error.reviewId, reason: "현재 규칙으로 실행할 수 없음" });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.rejectionReason, "현재 규칙으로 실행할 수 없음");
  assert.equal(registry.snapshot().pending.length, 0);
  const retried = registry.submitRejectedCondition({ abilityText: "판정할 수 없는 조건", reasons: ["객관적 기준 없음"] });
  assert.equal(retried.error.reviewId, "review-2");
});

test("효과유형 승인 시 같은 유형의 미지원 조건 항목을 함께 승인하지 않는다", () => {
  let sequence = 0;
  const registry = createAbilityReviewRegistry({ idFactory: () => `mixed-${++sequence}` });
  const typeReview = registry.submit({ effectType: "newType", abilityText: "새 유형" });
  registry.submitRejectedCondition({ effectType: "newType", abilityText: "미지원 조건", reasons: ["조건 미지원"] });
  registry.approve({ reviewId: typeReview.error.reviewId, coefficient: 2, resolutionLayer: 3 });
  assert.equal(registry.snapshot().pending.length, 1);
  assert.equal(registry.snapshot().pending[0].reviewKind, "unsupported-condition");
});
