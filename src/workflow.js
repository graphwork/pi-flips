// The `flip.gate` workflow script.
//
// The loop lives in code, not in a model. One doer leg, k judge legs, a
// deterministic verdict, and an escalation decision. The judge legs run fresh
// with only the response in their task message; the repair hint is generated
// locally from the multiset difference, so no leg ever sees the instruction
// when it is producing the score.
//
// The pure modules are inlined (imports stripped, `export` stripped) so the
// sandbox runs the exact same code the tests exercise. `test/workflow.test.mjs`
// checks that the inlined f1 agrees with the imported one.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { FLIP_USER_TEMPLATE } from "./prompts.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE_SOURCES = ["metrics.js", "verdict.js", "policy.js"];
const RANK_SOURCES = ["metrics.js", "verdict.js"];

function inlineModule(fileName) {
  const text = fs.readFileSync(path.join(here, fileName), "utf8");
  return text
    .split("\n")
    .filter((line) => !/^\s*import\s.+from\s+["']\.\//.test(line))
    .map((line) => line.replace(/^export\s+(?=(function|const|let))/u, ""))
    .join("\n");
}

export function buildPrelude(sources = GATE_SOURCES) {
  return sources.map(inlineModule).join("\n\n");
}

// `task` is optional on purpose. pi-subagents deletes `args` from the launch
// params after a named resource resolves (`subagent-executor.js`: it destructures
// `args` away), so a named-resource script never sees `args` at runtime and the
// task must be inlined here. Scripts run directly with `args` (tests, file-path
// workflows) still read `args.task`. Supporting both costs one ternary and keeps
// the two launch paths from diverging.
export function buildFlipScript(config, task) {
  const runtime = {
    agent: config.agent,
    worktree: config.worktree,
    maxAttempts: config.maxAttempts,
    doer: config.doer,
    judge: config.judge,
    verdict: config.verdict,
    policy: config.policy,
  };
  return `const CFG = ${JSON.stringify(runtime, null, 2)};
const USER_TEMPLATE = ${JSON.stringify(FLIP_USER_TEMPLATE)};

${buildPrelude()}

const TASK = ${task === undefined ? "args.task" : JSON.stringify(task)};
const policyCfg = {
  maxRepairs: CFG.policy.maxRepairs,
  maxReruns: CFG.policy.maxReruns,
  maxJudgeRetries: CFG.policy.maxJudgeRetries,
  judge: CFG.judge,
};

function childOptions(extra) {
  const opts = { agent: CFG.agent, worktree: CFG.worktree, ...extra };
  if (CFG.doer.model) opts.model = CFG.doer.model;
  if (CFG.doer.thinking) opts.thinking = CFG.doer.thinking;
  return opts;
}

function judgeOptions(task, index, round) {
  const opts = { agent: CFG.judge.agent, task, context: "fresh" };
  if (CFG.judge.model) opts.model = CFG.judge.model;
  if (CFG.judge.thinking) opts.thinking = CFG.judge.thinking;
  return { key: "judge-" + round + "." + index, ...opts };
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function summarize(verdict) {
  return {
    f1: round3(verdict.f1),
    precision: round3(verdict.precision),
    recall: round3(verdict.recall),
    sd: round3(verdict.sd),
    lowerBound: round3(verdict.lowerBound),
    statistic: verdict.statistic,
    statisticValue: round3(verdict.statisticValue),
    reason: verdict.reason,
    pass: verdict.pass,
    samples: verdict.samples,
    fallbackRate: round3(verdict.fallbackRate),
    echoSpan: verdict.echoSpan,
    uncovered: verdict.uncovered.slice(0, 20),
    extra: verdict.extra.slice(0, 20),
  };
}

const state = initialState(policyCfg);
const log = [];
let k = CFG.judge.k;
let hint = null;
let repairMode = false;
let doer = null;

for (let attempt = 1; attempt <= CFG.maxAttempts; attempt += 1) {
  const task = hint ? TASK + "\\n\\n" + hint : TASK;
  let launched;
  if (repairMode && hint && doer && doer.runId) {
    try {
      doer = await runs.run("doer-" + attempt, { resume: doer.runId, task: hint });
      launched = "resume";
    } catch (error) {
      doer = await runs.run("doer-" + attempt, childOptions({ task }));
      launched = "fresh-after-refused-resume";
    }
  } else {
    doer = await runs.run("doer-" + attempt, childOptions({ task }));
    launched = "fresh";
  }
  if (!doer || doer.ok === false) {
    log.push({ attempt, phase: "doer", launched, ok: false, error: (doer && doer.error) || "doer leg failed" });
    return { status: "error", failure: "doer", attempts: log };
  }

  const judgeTask = USER_TEMPLATE.replace("{response}", doer.output || "");
  let verdict = null;
  let judgeRound = 0;
  while (true) {
    judgeRound += 1;
    const items = [];
    for (let index = 0; index < k; index += 1) items.push(judgeOptions(judgeTask, index, attempt + "." + judgeRound));
    const judged = await runs.all(items);
    const outputs = [];
    let judgeFailure = null;
    for (const result of judged) {
      if (!result || result.ok === false) {
        judgeFailure = (result && result.error) || "judge leg failed";
        break;
      }
      outputs.push(result.output || "");
    }
    if (judgeFailure) {
      log.push({ attempt, phase: "judge", ok: false, error: judgeFailure });
      return { status: "error", failure: "judge", attempts: log };
    }
    verdict = aggregate(outputs, TASK, CFG.verdict);
    const infra = verdict.reason === "JUDGE_ERROR" || verdict.reason === "UNSTABLE";
    if (infra && judgeRound <= policyCfg.maxJudgeRetries) {
      if (verdict.reason === "UNSTABLE") k = Math.min(k + 2, CFG.judge.maxK);
      log.push({ attempt, phase: "judge", round: judgeRound, retry: verdict.reason, k });
      continue;
    }
    break;
  }
  state.judgeRetries += Math.max(0, judgeRound - 1);

  const decision = nextAction(state, verdict, policyCfg);
  log.push({ attempt, launched, verdict: summarize(verdict), action: decision.action });

  if (decision.action === "pass") {
    return {
      status: "passed",
      output: doer.output,
      verdict: summarize(verdict),
      attempts: log,
    };
  }
  if (decision.action === "repair") {
    state.repairs += 1;
    hint = decision.hint;
    repairMode = true;
    continue;
  }
  if (decision.action === "rerun") {
    state.reruns += 1;
    hint = decision.hint;
    repairMode = false;
    continue;
  }
  return {
    status: "failed",
    failure: decision.failure || verdict.reason,
    output: doer.output,
    verdict: summarize(verdict),
    attempts: log,
  };
}

return {
  status: "failed",
  failure: "attempts-exhausted",
  output: doer ? doer.output : null,
  attempts: log,
};`;
}

// Rank mode: no threshold, no repairs. N candidates on the same task, every one
// scored against the same instruction, best returned with the spread.
//
// Why this is the honest use of FLIP: the absolute score is not comparable across
// task classes, but it is comparable between candidates for one task, because the
// length and echo biases are identical for all of them. The only decisions left
// are "is the winner meaningfully ahead" and "is the whole field junk".
export function buildRankScript(config, task) {
  const runtime = {
    agent: config.agent,
    rank: config.rank,
    doer: config.doer,
    judge: config.judge,
    verdict: config.verdict,
  };
  return `const CFG = ${JSON.stringify(runtime, null, 2)};
const USER_TEMPLATE = ${JSON.stringify(FLIP_USER_TEMPLATE)};

${buildPrelude(RANK_SOURCES)}

const TASK = ${task === undefined ? "args.task" : JSON.stringify(task)};

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function doerOptions(index) {
  const angle = CFG.rank.angles && CFG.rank.angles.length > 0
    ? "\\n\\nApproach note: " + CFG.rank.angles[(index - 1) % CFG.rank.angles.length]
    : "";
  const opts = { agent: CFG.agent, task: TASK + angle, worktree: CFG.rank.worktree };
  if (CFG.doer.model) opts.model = CFG.doer.model;
  if (CFG.doer.thinking) opts.thinking = CFG.doer.thinking;
  return { key: "cand-" + index, ...opts };
}

function judgeOptions(index, sample, response) {
  const opts = {
    agent: CFG.judge.agent,
    task: USER_TEMPLATE.replace("{response}", response || ""),
    context: "fresh",
    worktree: false,
  };
  if (CFG.judge.model) opts.model = CFG.judge.model;
  if (CFG.judge.thinking) opts.thinking = CFG.judge.thinking;
  return { key: "judge-" + index + "." + sample, ...opts };
}

const launches = [];
for (let index = 1; index <= CFG.rank.candidates; index += 1) launches.push(doerOptions(index));
const ran = await runs.all(launches);

const candidates = [];
const skipped = [];
for (let index = 0; index < ran.length; index += 1) {
  const result = ran[index];
  if (!result || result.ok === false) {
    skipped.push({ candidate: index + 1, error: (result && result.error) || "candidate failed" });
    continue;
  }
  const items = [];
  for (let sample = 1; sample <= CFG.rank.judgeK; sample += 1) {
    items.push(judgeOptions(index + 1, sample, result.output));
  }
  const judged = await runs.all(items);
  const outputs = [];
  for (const judge of judged) {
    if (!judge || judge.ok === false) {
      skipped.push({ candidate: index + 1, error: "judge leg failed" });
      outputs.length = 0;
      break;
    }
    outputs.push(judge.output || "");
  }
  if (outputs.length === 0) continue;
  const verdict = aggregate(outputs, TASK, CFG.verdict);
  candidates.push({
    candidate: index + 1,
    score: round3(verdict.statisticValue),
    f1: round3(verdict.f1),
    precision: round3(verdict.precision),
    recall: round3(verdict.recall),
    sd: round3(verdict.sd),
    reason: verdict.reason,
    echoSpan: verdict.echoSpan,
    runId: result.runId,
    output: result.output,
  });
}

if (candidates.length === 0) {
  return { mode: "rank", status: "error", failure: "no-scoreable-candidates", skipped };
}

const ranked = candidates.slice().sort((a, b) => {
  if (b.score !== a.score) return b.score - a.score;
  if (b.recall !== a.recall) return b.recall - a.recall;
  return a.candidate - b.candidate;
});
const best = ranked[0];
const runnerUp = ranked.length > 1 ? ranked[1] : null;
const worst = ranked[ranked.length - 1];
const spread = round3(best.score - worst.score);
const margin = runnerUp ? round3(best.score - runnerUp.score) : null;
// A gap smaller than the judges' own disagreement is not a ranking. Compare the
// margin against twice the mean sample standard deviation.
const noise = round3(2 * (ranked.reduce((total, entry) => total + entry.sd, 0) / ranked.length));
const needed = Math.max(CFG.rank.margin, noise);
const discriminating = margin === null ? null : margin > needed;
const passed = best.score >= CFG.rank.floor;

const summary = ranked.map((entry) => ({
  candidate: entry.candidate,
  score: entry.score,
  f1: entry.f1,
  recall: entry.recall,
  precision: entry.precision,
  reason: entry.reason,
  echoSpan: entry.echoSpan,
  runId: entry.runId,
}));

return {
  mode: "rank",
  status: passed ? "passed" : "failed",
  failure: passed ? undefined : "below-floor",
  output: best.output,
  winner: best.candidate,
  score: best.score,
  margin,
  spread,
  discriminating,
  noise,
  marginNeeded: round3(needed),
  candidates: summary,
  skipped,
};`;
}
