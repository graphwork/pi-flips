// The prompts must be the paper's, byte for byte. If someone "improves" the
// judge prompt, the measurements stop describing FLIP.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  FLIP_SYSTEM,
  FLIP_SYSTEM_RAW,
  FLIP_USER_RAW,
  renderUserPrompt,
  assertNoLeak,
} from "../src/prompts.js";

const UPSTREAM_SHA256 = {
  // yikee/FLIP @ 1f1c235
  "FLIP_SYSTEM.prompt": "dcc7c19d01180b4ff86c7d70d6841bf0",
  "FLIP_USER.prompt": "8328d2c1a0b5a5de3cff4425255c128b",
};

function md5(text) {
  return createHash("md5").update(text).digest("hex");
}

test("prompt files are the upstream bytes", () => {
  assert.equal(md5(FLIP_SYSTEM_RAW), UPSTREAM_SHA256["FLIP_SYSTEM.prompt"]);
  assert.equal(md5(FLIP_USER_RAW), UPSTREAM_SHA256["FLIP_USER.prompt"]);
});

test("rendered system prompt unescapes Python format braces only", () => {
  assert.ok(!FLIP_SYSTEM.includes("{{"));
  assert.ok(FLIP_SYSTEM.includes('{"REASONING"'));
  assert.ok(FLIP_SYSTEM.startsWith("### Task Description"));
});

test("user prompt carries the response and asks for JSON", () => {
  const rendered = renderUserPrompt("Implemented the Map refactor.");
  assert.ok(rendered.includes("Implemented the Map refactor."));
  assert.ok(!rendered.includes("{response}"));
  assert.ok(rendered.includes("INFERRED INSTRUCTION"));
});

// The judge definition lives in agents/flip-judge.md; test/agent.test.mjs owns
// the check that its system prompt is FLIP_SYSTEM verbatim.

test("assertNoLeak catches the instruction, and tolerates short needles", () => {
  const instruction = "Refactor the cache lookup to use a Map keyed by tenant id and add an eviction test.";
  assert.throws(() => assertNoLeak(`[task] ${instruction} [response] done`, instruction), /FLIP leak/);
  assert.equal(assertNoLeak("Done. I replaced the scan with a Map.", instruction), true);
  assert.equal(assertNoLeak("anything", "short"), true);
});
