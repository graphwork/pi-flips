// The loop, executed for real with mocked child legs.
//
// This is the test that matters most: it runs the generated workflow script in
// the same way the sandbox does, and asserts the properties we care about —
// the escalation path, the budget, and above all that the judge never sees the
// instruction.

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFlipScript } from "../src/workflow.js";
import { DEFAULT_CONFIG } from "../src/config.js";
import { f1Score } from "../src/metrics.js";

const TASK =
  "Refactor the cache lookup in src/cache.js to use a single Map keyed by tenant id, " +
  "remove the legacy array fallback path entirely, keep the existing public API unchanged, " +
  "and add a test covering the eviction path.";

const PARTIAL = "In src/cache.js I replaced the linear scan with a Map keyed by tenant id and updated the call sites in router.js.";
const FULL =
  "Done. src/cache.js now keeps a single Map keyed by tenant id, the legacy array fallback is gone, " +
  "the public API is unchanged, and test/cache.test.js covers the eviction path.";
const POEM = "Databases hum low, tenants queue in patient rows, cache forgets the cold.";

const asJudge = (inferred) => JSON.stringify({ REASONING: "inferred from the response", "INFERRED INSTRUCTION": inferred });

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function config(overrides = {}) {
  return {
    ...DEFAULT_CONFIG,
    ...overrides,
    judge: { ...DEFAULT_CONFIG.judge, ...(overrides.judge || {}) },
    verdict: { ...DEFAULT_CONFIG.verdict, ...(overrides.verdict || {}) },
    policy: { ...DEFAULT_CONFIG.policy, ...(overrides.policy || {}) },
  };
}

// doer: sequence of outputs (last one repeats); judge: sequence of outputs
// per judge round (last one repeats).
function harness({ doer, judge }) {
  const doerCalls = [];
  const judgeCalls = [];
  let doerIndex = 0;
  let judgeIndex = 0;
  return {
    doerCalls,
    judgeCalls,
    runs: {
      async run(key, options) {
        doerCalls.push({ key, options });
        const output = doer[Math.min(doerIndex, doer.length - 1)];
        doerIndex += 1;
        return { ok: true, key, runId: `run-${key}`, output };
      },
      async all(items) {
        for (const item of items) judgeCalls.push(item);
        const output = judge[Math.min(judgeIndex, judge.length - 1)];
        judgeIndex += 1;
        return items.map((item) => ({ ok: true, key: item.key, output }));
      },
    },
  };
}

async function runScript(script, args, runs) {
  const fn = new AsyncFunction("runs", "args", script);
  return fn(runs, args);
}

test("a partial response is repaired, then passes", async () => {
  const { runs, doerCalls, judgeCalls } = harness({
    doer: [PARTIAL, FULL],
    judge: [asJudge(PARTIAL), asJudge(FULL)],
  });
  const result = await runScript(buildFlipScript(config(), TASK), { task: TASK }, runs);

  assert.equal(result.status, "passed");
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].verdict.reason, "INCOMPLETE");
  assert.equal(result.attempts[0].action, "repair");
  assert.equal(result.attempts[1].action, "pass");

  // The repair is a resume of the same child, carrying the missing tokens.
  assert.equal(doerCalls.length, 2);
  assert.equal(doerCalls[0].options.resume, undefined);
  assert.equal(doerCalls[1].options.resume, "run-doer-1");
  assert.ok(doerCalls[1].options.task.includes("eviction"));
  assert.ok(doerCalls[1].options.task.includes("fallback"));

  // Every judge leg is fresh and sees only the response.
  assert.ok(judgeCalls.length >= 2);
  for (const call of judgeCalls) {
    assert.equal(call.context, "fresh");
    assert.ok(!call.task.includes(TASK), "judge task must not contain the instruction");
    assert.ok(!call.task.includes("Refactor the cache lookup"));
  }
});

test("the judge never sees the instruction, even on the repair round", async () => {
  const { runs, judgeCalls } = harness({
    doer: [PARTIAL, PARTIAL, PARTIAL],
    judge: [asJudge(PARTIAL)],
  });
  await runScript(buildFlipScript(config(), TASK), { task: TASK }, runs);
  for (const call of judgeCalls) {
    assert.ok(!call.task.includes(TASK));
  }
});

test("off-task work reruns once, then fails with evidence", async () => {
  const { runs, doerCalls } = harness({ doer: [POEM], judge: [asJudge(POEM)] });
  const result = await runScript(buildFlipScript(config(), TASK), { task: TASK }, runs);
  assert.equal(result.status, "failed");
  assert.equal(result.failure, "OFF_TASK");
  assert.equal(doerCalls.length, 2, "one original plus one rerun");
  assert.equal(result.verdict.reason, "OFF_TASK");
});

test("an unparseable judge is retried and never blames the worker", async () => {
  const { runs, doerCalls } = harness({ doer: [PARTIAL], judge: ["no json at all"] });
  const result = await runScript(buildFlipScript(config(), TASK), { task: TASK }, runs);
  assert.equal(result.status, "failed");
  assert.equal(result.failure, "JUDGE_ERROR");
  assert.equal(doerCalls.length, 1, "the worker ran once; the measuring leg was retried");
  assert.ok(result.attempts.some((entry) => entry.phase === "judge" && entry.retry === "JUDGE_ERROR"));
});

test("budgets stop the loop instead of spinning", async () => {
  const { runs, doerCalls } = harness({ doer: [PARTIAL], judge: [asJudge(PARTIAL)] });
  const result = await runScript(
    buildFlipScript(
      config({ maxAttempts: 10, policy: { maxRepairs: 1, maxReruns: 1, maxJudgeRetries: 0 } }),
      TASK,
    ),
    { task: TASK },
    runs,
  );
  assert.equal(result.status, "failed");
  assert.equal(doerCalls.length, 3, "original, one repair, one rerun");
  assert.deepEqual(
    result.attempts.map((entry) => entry.action),
    ["repair", "rerun", "fail"],
  );
});

test("a refused resume falls back to a fresh child", async () => {
  const { runs } = harness({ doer: [PARTIAL, FULL], judge: [asJudge(PARTIAL), asJudge(FULL)] });
  const originalRun = runs.run;
  let calls = 0;
  runs.run = async (key, options) => {
    calls += 1;
    if (options.resume) throw new Error("run is not resumable");
    return originalRun(key, options);
  };
  const result = await runScript(buildFlipScript(config(), TASK), { task: TASK }, runs);
  assert.equal(result.status, "passed");
  assert.equal(result.attempts[1].launched, "fresh-after-refused-resume");
  assert.equal(calls, 3);
});

test("the inlined metric agrees with the imported one", async () => {
  const { runs, judgeCalls } = harness({ doer: [FULL], judge: [asJudge(FULL)] });
  const result = await runScript(buildFlipScript(config({ judge: { ...DEFAULT_CONFIG.judge, k: 1 } }), TASK), { task: TASK }, runs);
  assert.equal(judgeCalls.length, 1);
  assert.equal(result.status, "passed");
  assert.equal(result.verdict.f1, Math.round(f1Score(FULL, TASK).f1 * 1000) / 1000);
});

test("the task is inlined when the resolver supplies it, because named resources lose args", () => {
  const script = buildFlipScript(config(), "Do the specific thing.");
  assert.ok(script.includes('const TASK = "Do the specific thing.";'), "task must be a literal in the script");
  assert.ok(!script.includes("args.task"), "a named-resource script must not depend on args");
});

test("a script built without a task still reads args", () => {
  assert.ok(buildFlipScript(config()).includes("const TASK = args.task;"));
});

test("the script is valid JavaScript in an async body", () => {
  assert.doesNotThrow(() => new AsyncFunction("runs", "args", buildFlipScript(config(), TASK)));
});
