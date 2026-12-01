// Defaults and settings loading. Any field can be overridden from
// `~/.pi/agent/settings.json` or `<project>/.pi/settings.json` under a top-level
// `flip` key. The plugin never writes settings; `flip-calibrate` (later) is the
// only thing that should, because thresholds are derived, not guessed.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const DEFAULT_CONFIG = {
  enabled: true,
  agent: "worker",
  worktree: false,
  maxAttempts: 4,
  // null means "inherit the agent/global model and thinking level".
  doer: { model: null, thinking: null },
  judge: {
    agent: "flip-judge",
    model: null,
    thinking: "low",
    k: 3,
    maxK: 5,
  },
  verdict: {
    // Calibrate this. 0.5 is a placeholder that will be too lenient for long
    // instructions, where a concise reconstruction cannot recall every token.
    // "coverage" gates on the fraction of the instruction's tokens the
    // reconstruction mentions; "f1" gates on the paper's F1. Coverage is the
    // default because F1 is dominated by the length ratio between a detailed
    // reconstruction and a terse instruction: measured on real diffs, a faithful
    // reconstruction scored f1 0.12 against its own one-line task (recall ~1.0,
    // precision ~0.07). Coverage keeps the signal and drops the artifact.
    // "f1" is the paper's metric. "coverage" (recall of instruction tokens) is
    // offered because f1 is diluted by reconstruction length, but measurement
    // showed neither separates task *classes* — see "What the measurements say".
    statistic: "f1",
    threshold: 0.5,
    // Used when statistic is "coverage". Calibrate it.
    coverageFloor: 0.6,
    // Below this F1 the response is about something else entirely.
    offTaskFloor: 0.1,
    // Scope creep is only diagnosed above this recall.
    strongSideFloor: 0.6,
    // Judge disagreement, as the sample standard deviation of F1.
    maxSd: 0.15,
    // Fraction of samples whose output could not be parsed at all.
    maxFallbackRate: 0.34,
  },
  // Rank mode: N candidates on the same task, all scored against the same
  // instruction, best one returned. No threshold decides pass/fail — only whether
  // the winner is meaningfully better than the rest.
  rank: {
    candidates: 3,
    // Three samples per candidate so the ranking can tell a real gap from judge
    // noise; k=1 cannot estimate noise and will over-report discrimination.
    judgeK: 3,
    worktree: true,
    // Winning score below this means every candidate drifted.
    floor: 0.1,
    // Best minus runner-up below this means the ranking is a coin flip.
    margin: 0,
    angles: [],
  },
  policy: {
    maxRepairs: 2,
    maxReruns: 1,
    maxJudgeRetries: 1,
  },
  // A finding from probing lunaroute: the gateway reports cost 0 for every
  // model, so the only thing token reuse buys is latency. Not used in the loop.
  observeCaching: true,
};

function deepMerge(base, override) {
  if (override === undefined || override === null) return base;
  if (typeof base !== "object" || base === null || Array.isArray(base)) return override;
  const merged = { ...base };
  for (const [key, value] of Object.entries(override)) {
    merged[key] = key in base ? deepMerge(base[key], value) : value;
  }
  return merged;
}

export function readSettingsFile(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (error) {
    return null;
  }
}

export function loadConfig(cwd = process.cwd()) {
  const candidates = [
    path.join(os.homedir(), ".pi", "agent", "settings.json"),
    path.join(cwd, ".pi", "settings.json"),
  ];
  let config = DEFAULT_CONFIG;
  for (const filePath of candidates) {
    const settings = readSettingsFile(filePath);
    if (settings && settings.flip) config = deepMerge(config, settings.flip);
  }
  return config;
}

export function validateConfig(config) {
  const problems = [];
  if (!config || typeof config !== "object") problems.push("config must be an object");
  if (typeof config.agent !== "string" || config.agent.length === 0) problems.push("agent must be a non-empty string");
  if (!Number.isInteger(config.maxAttempts) || config.maxAttempts < 1) problems.push("maxAttempts must be a positive integer");
  if (!Number.isInteger(config.judge.k) || config.judge.k < 1) problems.push("judge.k must be a positive integer");
  if (!Number.isInteger(config.rank.candidates) || config.rank.candidates < 2) problems.push("rank.candidates must be at least 2");
  if (!Number.isInteger(config.rank.judgeK) || config.rank.judgeK < 1) problems.push("rank.judgeK must be a positive integer");
  const threshold = config.verdict && config.verdict.threshold;
  if (typeof threshold !== "number" || threshold < 0 || threshold > 1) problems.push("verdict.threshold must be between 0 and 1");
  return problems;
}
