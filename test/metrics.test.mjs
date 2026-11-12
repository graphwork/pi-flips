// Differential test: our JS port must agree with the reference metrics.py on
// randomized inputs. If this test is green, every number the gate produces is a
// number FLIP's own implementation would produce.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { f1Score, normalizeAnswer } from "../src/metrics.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const REFERENCE = path.join(here, "..", "vendor", "flip_metrics_reference.py");

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  "the", "a", "an", "cache", "Map", "tenant", "id", "refactor", "SRC/CACHE.JS",
  "remove", "legacy", "array", "fallback", "entirely", "keep", "public", "API",
  "unchanged", "add", "test", "covering", "eviction", "path", "don't", "naïve",
  "co-op", "end-to-end", "x", "3.5", "[" , "]", "{", "}", "it's", "U.S.A.",
];

function randomText(rng, maxTokens) {
  const count = Math.floor(rng() * maxTokens);
  const parts = [];
  for (let i = 0; i < count; i += 1) parts.push(WORDS[Math.floor(rng() * WORDS.length)]);
  return parts.join(rng() < 0.2 ? "  \n" : " ");
}

function pythonScores(pairs) {
  const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("ref", ${JSON.stringify(REFERENCE)})
ref = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ref)
pairs = json.load(sys.stdin)
out = []
for pred, truth in pairs:
    out.append(ref.f1_score(pred, truth))
print(json.dumps(out))
`;
  const stdout = execFileSync("python3", ["-c", script], {
    input: JSON.stringify(pairs),
    encoding: "utf8",
  });
  return JSON.parse(stdout);
}

test("normalizeAnswer matches the reference transform", () => {
  assert.equal(normalizeAnswer("The Quick, Brown Fox!"), "quick brown fox");
  assert.equal(normalizeAnswer("a  b\tc\nd"), "b c d");
  assert.equal(normalizeAnswer("THE the The"), "");
  assert.equal(normalizeAnswer(""), "");
});

test("f1Score agrees with metrics.py on randomized inputs", () => {
  const rng = mulberry32(20260214);
  const pairs = [];
  for (let i = 0; i < 400; i += 1) {
    pairs.push([randomText(rng, 40), randomText(rng, 40)]);
  }
  pairs.push(["", ""], ["", "a b"], ["a b", ""], ["the a an", "the a an"]);
  const expected = pythonScores(pairs);
  for (let i = 0; i < pairs.length; i += 1) {
    const actual = f1Score(pairs[i][0], pairs[i][1]);
    const want = expected[i];
    for (const key of ["f1", "precision", "recall"]) {
      assert.ok(
        Math.abs(actual[key] - want[key]) < 1e-12,
        `pair ${i} ${key}: got ${actual[key]} want ${want[key]} for ${JSON.stringify(pairs[i])}`,
      );
    }
  }
});

test("multiset semantics are preserved (duplicates count twice)", () => {
  const score = f1Score("map map map", "map map");
  assert.equal(score.matched, 2);
  assert.equal(score.precision, 2 / 3);
  assert.equal(score.recall, 1);
});
