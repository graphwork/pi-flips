import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJudge, aggregate, classify } from "../src/verdict.js";
import { DEFAULT_CONFIG } from "../src/config.js";

const cfg = DEFAULT_CONFIG.verdict;

const TASK =
  "Refactor the cache lookup in src/cache.js to use a single Map keyed by tenant id, " +
  "remove the legacy array fallback path entirely, keep the existing public API unchanged, " +
  "and add a test covering the eviction path.";

const PARTIAL =
  "In src/cache.js, replace the linear scan lookup with a Map keyed by tenant id, and update the call sites in router.js. Public API is unchanged.";

const GARBAGE = "Here is a short poem about databases and cold caches.";

const json = (inferred) => JSON.stringify({ REASONING: "derived from the response", "INFERRED INSTRUCTION": inferred });

test("parseJudge reads the plain JSON shape", () => {
  const parsed = parseJudge(json("do the thing"));
  assert.equal(parsed.inferred, "do the thing");
  assert.equal(parsed.fallback, false);
});

test("parseJudge strips markdown fences like the reference extractor", () => {
  const fenced = "```json\n" + json("do the thing") + "\n```";
  const parsed = parseJudge(fenced);
  assert.equal(parsed.inferred, "do the thing");
  assert.equal(parsed.fallback, false);
});

test("parseJudge accepts the reference's alternate key spellings", () => {
  assert.equal(parseJudge('{"inferred_instruction": "x y"}').inferred, "x y");
  assert.equal(parseJudge('{"Inferred Instructcion": "x y"}').inferred, "x y");
});

test("parseJudge falls back to raw text, flagged, when the field is missing", () => {
  const parsed = parseJudge("I think the instruction was probably about caches.");
  assert.equal(parsed.fallback, true);
  assert.equal(parsed.inferred, "I think the instruction was probably about caches.");
});

test("aggregate scores a partial response as INCOMPLETE and names what is missing", () => {
  const stats = aggregate([json(PARTIAL), json(PARTIAL), json(PARTIAL)], TASK, cfg);
  assert.equal(stats.reason, "INCOMPLETE");
  assert.equal(stats.pass, false);
  assert.ok(stats.recall < stats.precision);
  const missing = stats.uncovered.join(" ");
  assert.ok(missing.includes("eviction"), `expected eviction in uncovered, got: ${missing}`);
  assert.ok(missing.includes("fallback"), `expected fallback in uncovered, got: ${missing}`);
});

test("aggregate passes a response that covers the whole task", () => {
  const stats = aggregate([json(TASK)], TASK, cfg);
  assert.equal(stats.reason, "CONFORMS");
  assert.equal(stats.pass, true);
  assert.equal(stats.f1, 1);
});

test("aggregate rejects off-task work", () => {
  const stats = aggregate([json(GARBAGE)], TASK, cfg);
  assert.equal(stats.reason, "OFF_TASK");
  assert.equal(stats.pass, false);
});

test("extra work is a diagnostic, and only fails a gate that demands more", () => {
  const bloated =
    TASK + " Also deploy to production, rotate the credentials, notify the on-call engineer, and rewrite the README.";
  // Pass/fail is F1 against the instruction; scope creep is what the failure
  // *means* when the bar is high enough that the bloat dilutes it.
  assert.equal(aggregate([json(bloated)], TASK, cfg).reason, "CONFORMS");
  const strict = aggregate([json(bloated)], TASK, { ...cfg, threshold: 0.9 });
  assert.equal(aggregate([json(bloated)], TASK, { ...cfg, threshold: 0.6, statistic: "coverage" }).reason, "CONFORMS");
  assert.equal(strict.reason, "SCOPE_CREEP");
  assert.ok(strict.extra.includes("deploy"));
  assert.ok(strict.extra.includes("credentials"));
});

test("echoing the instruction back is detected, since FLIP cannot tell obedience from restatement", () => {
  const echoed = aggregate([json(TASK)], TASK, cfg);
  assert.ok(echoed.echoSpan >= 25, `expected a long shared span, got ${echoed.echoSpan}`);
  const descriptive = aggregate([json(PARTIAL)], TASK, cfg);
  assert.ok(descriptive.echoSpan < 10, `expected a short shared span, got ${descriptive.echoSpan}`);
});

test("unparseable judge output is JUDGE_ERROR, not a zero score", () => {
  const stats = aggregate(["no json here", "still no json", "nope"], TASK, cfg);
  assert.equal(stats.reason, "JUDGE_ERROR");
  assert.equal(stats.pass, false);
  assert.equal(stats.fallbackRate, 1);
});

test("disagreeing samples widen the interval and can be UNSTABLE", () => {
  const stats = aggregate([json(TASK), json(GARBAGE)], TASK, cfg);
  assert.ok(stats.sd > cfg.maxSd);
  assert.equal(stats.reason, "UNSTABLE");
});

test("the threshold and floors are read from config, not hardcoded", () => {
  const stats = { f1: 0.6, precision: 0.4, recall: 0.9, sd: 0, fallbackRate: 0, lowerBound: 0.6 };
  assert.equal(classify(stats, cfg), "CONFORMS");
  assert.equal(classify(stats, { ...cfg, threshold: 0.8 }), "SCOPE_CREEP");
  assert.equal(classify(stats, { ...cfg, threshold: 0.8, offTaskFloor: 0.7 }), "OFF_TASK");
  assert.equal(classify({ ...stats, sd: 0.4 }, cfg), "UNSTABLE");
  // Coverage gates on recall, which is what carries the signal when the
  // reconstruction is much longer than a terse instruction.
  const verbose = { f1: 0.12, precision: 0.07, recall: 1.0, sd: 0, fallbackRate: 0, lowerBound: 0.12 };
  assert.equal(classify(verbose, cfg), "SCOPE_CREEP");
  assert.equal(classify(verbose, { ...cfg, statistic: "coverage", coverageFloor: 0.8 }), "CONFORMS");
});
