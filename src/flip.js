// Core barrel: everything the gate does, with no Pi or pi-subagents imports.
// This is the whole plugin as a library — usable from a workflow script, a test,
// or another extension.

export { normalizeAnswer, f1Score, tokenDiff, tokenCounts } from "./metrics.js";
export {
  FLIP_SYSTEM,
  FLIP_SYSTEM_RAW,
  FLIP_USER_TEMPLATE,
  FLIP_USER_RAW,
  UPSTREAM_COMMIT,
  renderUserPrompt,
  assertNoLeak,
} from "./prompts.js";
export { parseJudge, aggregate, classify } from "./verdict.js";
export { nextAction, buildHint, initialState } from "./policy.js";
export { DEFAULT_CONFIG, loadConfig, validateConfig } from "./config.js";
export { FLIP_JUDGE_AGENT, FLIP_JUDGE_NAME } from "./agent.js";
