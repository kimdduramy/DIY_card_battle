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
    effectType: "forcedCardInsertion",
    abilityText: "상대 핸드에 카드 1장을 넣는다.",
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
  const submitted = registry.submit({ effectType: "forcedCardInsertion" });

  registry.approve({
    reviewId: submitted.error.reviewId,
    coefficient: 4,
    resolutionLayer: 5,
  });

  assert.equal(registry.submit({ effectType: "forcedCardInsertion" }).accepted, true);
  assert.equal(
    calculatePowerScore({
      cardType: "effect",
      effectType: "forcedCardInsertion",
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
        { id: "insert", effectType: "forcedCardInsertion" },
      ],
      registry.getResolutionLayerTable(),
    ).map(({ id }) => id),
    ["insert", "stat"],
  );
});
