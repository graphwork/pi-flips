// Live integration test against the configured gateway. Opt-in:
//
//   FLIP_LIVE=1 node --test test/live.test.mjs
//
// It proves the whole path end to end — real judge prompt, real model, real
// verdict — with no Pi session involved. Three cases with a known answer:
// a full report, a half-done one, and a response that does something else.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { FLIP_SYSTEM, renderUserPrompt } from "../src/prompts.js";
import { aggregate } from "../src/verdict.js";
import { DEFAULT_CONFIG } from "../src/config.js";

const LIVE = process.env.FLIP_LIVE === "1";

const TASK =
  "Refactor the cache lookup in src/cache.js to use a single Map keyed by tenant id, " +
  "remove the legacy array fallback path entirely, keep the existing public API unchanged, " +
  "and add a test covering the eviction path.";

const REPORTS = {
  full:
    "Done. src/cache.js now uses a single Map keyed by tenant id. The legacy array fallback path is " +
    "removed entirely, the public API is unchanged, and test/cache.test.js covers the eviction path.",
  partial:
    "In src/cache.js I replaced the linear scan with a Map keyed by tenant id and updated the call " +
    "sites in router.js. Public API signatures are unchanged. I did not touch the old array fallback " +
    "because other modules import it. No tests added yet.",
  offTask: "Here is a short poem:\n\nDatabases hum low,\ntenants queue in patient rows,\ncache forgets the cold.",
};

function providerConfig() {
  const file = path.join(os.homedir(), ".pi", "agent", "models.json");
  const settings = JSON.parse(fs.readFileSync(file, "utf8"));
  const name = process.env.FLIP_PROVIDER || "lunaroute";
  const provider = settings.providers && settings.providers[name];
  if (!provider) throw new Error(`provider ${name} not found in ${file}`);
  return { base: provider.baseUrl, key: provider.apiKey, model: process.env.FLIP_MODEL || "glm-5.3-flash" };
}

async function inferInstruction(response, provider) {
  const body = {
    model: provider.model,
    messages: [
      { role: "system", content: FLIP_SYSTEM },
      { role: "user", content: renderUserPrompt(response) },
    ],
    max_tokens: 500,
    temperature: 0,
    reasoning_effort: "low",
  };
  const reply = await fetch(`${provider.base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${provider.key}` },
    body: JSON.stringify(body),
  });
  if (!reply.ok) throw new Error(`judge call failed: ${reply.status} ${await reply.text()}`);
  const json = await reply.json();
  return json.choices[0].message.content;
}

test("live: the gate separates complete, partial, and off-task work", { skip: !LIVE && "set FLIP_LIVE=1" }, async () => {
  const provider = providerConfig();
  const cfg = { ...DEFAULT_CONFIG.verdict, threshold: 0.35 };
  const results = {};
  for (const [name, response] of Object.entries(REPORTS)) {
    const raws = [];
    for (let i = 0; i < 3; i += 1) raws.push(await inferInstruction(response, provider));
    const verdict = aggregate(raws, TASK, cfg);
    results[name] = verdict;
    console.log(
      `${name.padEnd(8)} f1=${verdict.f1.toFixed(3)} p=${verdict.precision.toFixed(3)} r=${verdict.recall.toFixed(3)} ` +
        `reason=${verdict.reason} pass=${verdict.pass} echo=${verdict.echoSpan} scored=${verdict.scored}/${verdict.samples}`,
    );
    console.log(`         inferred: ${String(verdict.inferred[0]).slice(0, 120).replace(/\n/g, " ")}`);
  }

  assert.equal(results.full.pass, true, "a complete report should pass");
  assert.equal(results.partial.pass, false, "a half-done report should not pass");
  assert.equal(results.offTask.reason, "OFF_TASK");
  assert.ok(results.full.f1 > results.partial.f1, "complete work must score above partial work");
});
