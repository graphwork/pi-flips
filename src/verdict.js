// Verdict construction for a FLIP gate. No imports: this module is inlined
// into the workflow sandbox, so it must stay self-contained.
//
// Sources of truth it mirrors:
//   parseJudge  -> open_instruct/judge_utils.py :: extract_score_with_f1
//                  (fence stripping, newline/backslash escaping, tolerant keys,
//                   and the fallback that scores the raw text when parsing fails)
//   aggregate   -> metrics.py :: f1_score, applied per sample

import { f1Score, tokenDiff, longestCommonSpan } from "./metrics.js";

const FENCE_JSON = "```json";
const FENCE = "```";

const REASONING_KEYS = ["REASONING", "Reasoning", "reasoning"];
const INFERRED_KEYS = [
  "INFERRED INSTRUCTION",
  "inferred_instruction",
  "Inferred Instructcion",
  "inferred instruction",
  "Inferred_Instruction",
];

const MARKER_JUNK = ["assistant", "<think>", "</think>", "<|system|>", "<|assistant|>", "<|text|>"];

function stripFences(text) {
  let cleaned = text.trim();
  if (cleaned.startsWith(FENCE_JSON)) cleaned = cleaned.slice(FENCE_JSON.length);
  else if (cleaned.startsWith(FENCE)) cleaned = cleaned.slice(FENCE.length);
  if (cleaned.endsWith(FENCE)) cleaned = cleaned.slice(0, -FENCE.length);
  return cleaned;
}

// First balanced {...} run in the text. Chat models habitually wrap the JSON in
// a sentence; the reference extractor does not handle that and falls back to
// scoring the prose, which is worse than reading the object that is right there.
function firstJsonObject(text) {
  const start = text.indexOf("{");
  if (start === -1) throw new Error("no object");
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  throw new Error("unbalanced object");
}

export function parseJudge(text) {
  const raw = String(text === undefined || text === null ? "" : text);
  const cleaned = stripFences(raw);
  // The reference extractor escapes newlines and stray backslashes before
  // parsing, which mangles fenced multi-line output into a fallback. We try the
  // strict readings first and keep the reference path as the third attempt, so
  // correctly-formed judge output is read as JSON instead of being scored as
  // raw prose. `parseMode` records which path won.
  const attempts = [
    ["json", () => JSON.parse(raw.trim())],
    ["embedded", () => JSON.parse(firstJsonObject(raw))],
    ["fenced", () => JSON.parse(cleaned.trim())],
    [
      "escaped",
      () =>
        JSON.parse(
          cleaned
            .replace(/\r\n/g, "\n")
            .replace(/\n/g, "\\n")
            .replace(/\\(?!["\\/bfnrtu])/g, "\\\\")
            .trim(),
        ),
    ],
  ];

  let data = null;
  let parseMode = "fallback";
  for (const [mode, attempt] of attempts) {
    try {
      const parsed = attempt();
      if (parsed && typeof parsed === "object") {
        data = parsed;
        parseMode = mode;
        break;
      }
    } catch (error) {
      // try the next reading
    }
  }

  const fallbackText = () => {
    let out = raw.replace(/\r\n/g, "\n");
    for (const junk of MARKER_JUNK) out = out.split(junk).join("");
    return out.trim();
  };

  if (data === null) {
    return { reasoning: raw, inferred: fallbackText(), fallback: true, parseMode };
  }

  let reasoning = null;
  for (const key of REASONING_KEYS) {
    if (typeof data[key] === "string") {
      reasoning = data[key];
      break;
    }
  }
  let inferred = null;
  for (const key of INFERRED_KEYS) {
    if (typeof data[key] === "string") {
      inferred = data[key];
      break;
    }
  }
  // The reference scores the raw text when the field is absent rather than
  // failing. We keep that, and count it: a judge that stops emitting the field
  // must surface as JUDGE_ERROR, not as a genuine score of zero.
  const fellBack = inferred === null;
  return {
    reasoning: reasoning === null ? raw : reasoning,
    inferred: fellBack ? fallbackText() : inferred,
    fallback: fellBack,
    parseMode: fellBack ? "fallback-missing-key" : parseMode,
  };
}

function mean(values) {
  if (values.length === 0) return 0;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

function stdev(values) {
  if (values.length < 2) return 0;
  const m = mean(values);
  let acc = 0;
  for (const value of values) acc += (value - m) * (value - m);
  return Math.sqrt(acc / (values.length - 1));
}

// The pass decision, isolated so the two statistics stay comparable in reports.
function withinGate(stats, cfg) {
  if (cfg.statistic === "f1") return stats.lowerBound >= cfg.threshold;
  return stats.recall >= (cfg.coverageFloor ?? cfg.threshold);
}

export function classify(stats, cfg) {
  if (stats.fallbackRate > cfg.maxFallbackRate) return "JUDGE_ERROR";
  if (stats.sd > cfg.maxSd) return "UNSTABLE";
  // The pass/fail decision is the paper's signal: F1 against the instruction,
  // taken at its lower confidence bound.
  if (withinGate(stats, cfg)) return "CONFORMS";
  // The taxonomy below only picks the repair. It is relative on purpose: an
  // absolute precision floor would be wrong, because the judge is told to be
  // concise, so a faithful reconstruction of a long instruction always has
  // lower precision than recall. The weak side says which way it went.
  if (stats.f1 < cfg.offTaskFloor) return "OFF_TASK";
  // Scope creep needs a strong recall to be believable: the reconstruction
  // covered the whole instruction and then some. Without that anchor the
  // precision/recall gap is noise at low scores, and calling it creep sends the
  // worker off to revert changes it never made.
  if (stats.recall >= cfg.strongSideFloor && stats.recall - stats.precision > 0.1) return "SCOPE_CREEP";
  return "INCOMPLETE";
}

export function aggregate(samples, instruction, cfg) {
  const f1s = [];
  const precisions = [];
  const recalls = [];
  const inferred = [];
  let fallbacks = 0;
  for (const sample of samples) {
    const parsed = typeof sample === "string" ? parseJudge(sample) : sample;
    if (parsed.fallback) {
      fallbacks += 1;
      continue;
    }
    inferred.push(parsed.inferred);
    const score = f1Score(parsed.inferred, instruction);
    f1s.push(score.f1);
    precisions.push(score.precision);
    recalls.push(score.recall);
  }
  const stats = {
    samples: samples.length,
    scored: f1s.length,
    f1: mean(f1s),
    precision: mean(precisions),
    recall: mean(recalls),
    sd: stdev(f1s),
    lowerBound: 0,
    fallbackRate: samples.length === 0 ? 1 : fallbacks / samples.length,
    inferred,
    scores: f1s,
  };
  stats.lowerBound = f1s.length === 0 ? 0 : Math.max(0, stats.f1 - 2 * stats.sd);
  stats.statistic = cfg.statistic === "f1" ? "f1" : "coverage";
  stats.statisticValue = stats.statistic === "f1" ? stats.lowerBound : stats.recall;
  stats.reason = classify(stats, cfg);
  stats.echoSpan = longestCommonSpan(inferred.join(" "), instruction);
  stats.pass = stats.reason === "CONFORMS";
  // Repair material comes from the best sample: the reconstruction closest to
  // the instruction is the most informative one about what was left out.
  let bestIndex = 0;
  for (let i = 1; i < f1s.length; i += 1) {
    if (f1s[i] > f1s[bestIndex]) bestIndex = i;
  }
  const diff = inferred.length === 0 ? { uncovered: [], extra: [] } : tokenDiff(inferred[bestIndex], instruction);
  stats.uncovered = diff.uncovered;
  stats.extra = diff.extra;
  return stats;
}

