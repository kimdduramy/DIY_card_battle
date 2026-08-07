import { createAbilityReviewRegistry } from "./ability-review.mjs";
import { finalizeGeneratedCard } from "./card-creation.mjs";

const reviewRegistry = createAbilityReviewRegistry();

export function finalizeCardCreation(input) {
  return finalizeGeneratedCard({ ...input, reviewRegistry });
}

export function getCardCreationReviews() {
  return reviewRegistry.snapshot();
}

export function approveCardCreationReview(input) {
  return reviewRegistry.approve(input);
}

export function rejectCardCreationReview(input) {
  return reviewRegistry.reject(input);
}
