// Faithful port of FLIP's metrics.py (yikee/FLIP @ 1f1c235).
//
// Two hard rules for this file:
//   1. No imports. These functions get stringified into the workflow sandbox,
//      so they must be self-contained and dependency-free.
//   2. No behavioral drift from the reference. `test/metrics.test.mjs` runs the
//      real metrics.py and requires exact agreement on randomized inputs.
//
// Reference semantics: lowercase -> drop every char in string.punctuation ->
// remove whole-word articles (a|an|the) -> collapse whitespace -> unigram
// bag F1 via multiset intersection. No stemming, no synonyms, no ordering.

const PUNCTUATION = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";

export function normalizeAnswer(value) {
  let text = String(value === undefined || value === null ? "" : value).toLowerCase();
  let kept = "";
  for (const ch of text) {
    if (PUNCTUATION.indexOf(ch) === -1) kept += ch;
  }
  text = kept.replace(/\b(a|an|the)\b/g, " ");
  return text.split(/\s+/).filter(Boolean).join(" ");
}

export function tokenCounts(value) {
  const counts = new Map();
  for (const token of normalizeAnswer(value).split(" ")) {
    if (!token) continue;
    counts.set(token, (counts.get(token) || 0) + 1);
  }
  return counts;
}

export function f1Score(prediction, groundTruth) {
  const predicted = normalizeAnswer(prediction).split(" ").filter(Boolean);
  const truth = normalizeAnswer(groundTruth).split(" ").filter(Boolean);
  if (predicted.length === 0 || truth.length === 0) {
    return { f1: 0, precision: 0, recall: 0, matched: 0 };
  }
  const truthCounts = new Map();
  for (const token of truth) truthCounts.set(token, (truthCounts.get(token) || 0) + 1);
  let matched = 0;
  for (const token of predicted) {
    const left = truthCounts.get(token) || 0;
    if (left > 0) {
      matched += 1;
      truthCounts.set(token, left - 1);
    }
  }
  if (matched === 0) return { f1: 0, precision: 0, recall: 0, matched: 0 };
  const precision = matched / predicted.length;
  const recall = matched / truth.length;
  return {
    f1: (2 * precision * recall) / (precision + recall),
    precision,
    recall,
    matched,
  };
}

// Deterministic repair material: the two halves of the multiset difference.
// `uncovered` = instruction tokens the reconstruction never mentions.
// `extra` = reconstruction tokens the instruction never mentions.
export function tokenDiff(prediction, groundTruth) {
  const predicted = tokenCounts(prediction);
  const truth = tokenCounts(groundTruth);
  const uncovered = [];
  const extra = [];
  for (const [token, count] of truth) {
    const missing = count - (predicted.get(token) || 0);
    for (let i = 0; i < missing; i += 1) uncovered.push(token);
  }
  for (const [token, count] of predicted) {
    const surplus = count - (truth.get(token) || 0);
    for (let i = 0; i < surplus; i += 1) extra.push(token);
  }
  return { uncovered, extra };
}

// Longest run of consecutive normalized tokens shared by both texts.
// Used to detect a response that quotes the instruction back: FLIP cannot tell
// obedience from restatement, so the gate has to.
export function longestCommonSpan(a, b) {
  const left = normalizeAnswer(a).split(" ").filter(Boolean);
  const right = normalizeAnswer(b).split(" ").filter(Boolean);
  if (left.length === 0 || right.length === 0) return 0;
  let previous = new Array(right.length + 1).fill(0);
  let best = 0;
  for (let i = 1; i <= left.length; i += 1) {
    const current = new Array(right.length + 1).fill(0);
    for (let j = 1; j <= right.length; j += 1) {
      if (left[i - 1] === right[j - 1]) {
        current[j] = previous[j - 1] + 1;
        if (current[j] > best) best = current[j];
      }
    }
    previous = current;
  }
  return best;
}
