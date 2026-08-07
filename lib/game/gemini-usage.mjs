const USAGE_KEY = Symbol.for("diy-card-game:gemini-usage");

function store() {
  if (!globalThis[USAGE_KEY]) {
    globalThis[USAGE_KEY] = { total: 0, succeeded: 0, failed: 0, rateLimited: 0, startedAt: Date.now() };
  }
  return globalThis[USAGE_KEY];
}

export function recordGeminiRequest() {
  store().total += 1;
}

export function recordGeminiResponse(status) {
  if (status >= 200 && status < 300) store().succeeded += 1;
  else {
    store().failed += 1;
    if (status === 429) store().rateLimited += 1;
  }
}

export function getGeminiUsage() {
  return { ...store() };
}
