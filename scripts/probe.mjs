#!/usr/bin/env node
// Caching doctor. Answers "does prefix caching work on this provider, and what
// breaks it?" with four calls, instead of assuming.
//
//   node scripts/probe.mjs [--provider lunaroute] [--model glm-5.3-flash]
//
// What it measures:
//   1. cold call, no cache entry
//   2. same prefix plus an appended suffix  -> does append-only hit?
//   3. same bytes, different thinking level -> does effort change the cache key?
//   4. same bytes, same effort, repeated    -> do k samples share?
//
// Run once per provider before believing any token-reuse claim.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const providerName = arg("provider", "lunaroute");
const model = arg("model", "glm-5.3-flash");

const settingsPath = path.join(os.homedir(), ".pi", "agent", "models.json");
const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
const provider = settings.providers[providerName];
if (!provider) {
  console.error(`provider ${providerName} not found in ${settingsPath}`);
  process.exit(1);
}

// >1024 tokens of stable filler: prefix caches tend to work in 1024-token blocks.
const FILLER =
  "The quarterly reconciliation packet includes ledger extracts, variance notes, and an appendix of " +
  "unresolved line items. Each section is numbered and cross-referenced. ".repeat(40);

const PROMPT = `${FILLER}\n\nReply with exactly one word: alpha`;
const APPENDED = `${PROMPT}\n\nCorrection: reply with exactly one word: beta`;

async function call(prompt, effort) {
  const body = { model, messages: [{ role: "user", content: prompt }], max_tokens: 16, temperature: 0 };
  if (effort) body.reasoning_effort = effort;
  const reply = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${provider.apiKey}` },
    body: JSON.stringify(body),
  });
  if (!reply.ok) return { error: `${reply.status} ${(await reply.text()).slice(0, 120)}` };
  const json = await reply.json();
  const usage = json.usage || {};
  return {
    prompt: usage.prompt_tokens,
    cached: (usage.prompt_tokens_details || {}).cached_tokens,
    reasoning: usage.reasoning_tokens,
  };
}

const rows = [
  ["cold prefix", await call(PROMPT, "low")],
  ["prefix + suffix (append-only)", await call(APPENDED, "low")],
  ["same bytes, effort high", await call(APPENDED, "high")],
  ["same bytes, effort low again", await call(APPENDED, "low")],
];

for (const [label, result] of rows) {
  if (result.error) console.log(`${label.padEnd(30)} ERROR ${result.error}`);
  else
    console.log(
      `${label.padEnd(30)} prompt=${result.prompt} cached=${result.cached} reasoning=${result.reasoning}`,
    );
}

console.log(`
Reading the result:
  cached > 0 on the append row        -> prefix caching works; append-only retries are cheap
  cached = 0 on the effort-change row -> thinking level is part of the cache key; pin one level per leg
  cached = 0 everywhere               -> this provider/gateway has no usable prefix cache; stop optimizing for it`);
