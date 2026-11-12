// The judge agent: no tools, replace-mode system prompt set to the FLIP
// instruction-reconstruction prompt, low thinking. It is registered
// programmatically so the plugin does not depend on package agent discovery.
//
// One source of truth: `systemPrompt` is rendered from prompts/FLIP_SYSTEM.prompt
// (see test/prompts.test.mjs).

import { FLIP_SYSTEM } from "./prompts.js";

export const FLIP_JUDGE_NAME = "flip-judge";

export const FLIP_JUDGE_AGENT = {
  description:
    "FLIP instruction reconstructor. Reads a response and infers the instruction that most plausibly produced it. No tools; never sees the original task.",
  // Empty allowlist: this child exists to answer from its task message alone.
  tools: [],
  systemPrompt: FLIP_SYSTEM,
  systemPromptMode: "replace",
  inheritProjectContext: false,
  inheritGlobalContext: false,
  inheritSkills: false,
  defaultContext: "fresh",
  defaultProgress: false,
  acceptanceRole: "read-only",
  thinking: "low",
};
