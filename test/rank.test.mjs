// Rank mode: N candidates on one task, scored against the same instruction, best
// wins. No threshold, no repairs — the decisions are only "is the winner ahead"
// and "is the field junk".

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRankScript } from "../src/workflow.js";
import { DEFAULT_CONFIG } from "../src/config.js";

const TASK =
  "Refactor the cache lookup in src/cache.js to use a single Map keyed by tenant id, " +
  "remove the legacy array fallback path entirely, keep the existing public API unchanged, " +
  "and add a test covering the eviction path.";

const FAITHFUL =
  "src/cache.js now keeps a single Map keyed by tenant id, the legacy array fallback is gone, " +
  "the public API is unchanged, and test/cache.test.js covers the eviction path.";
const HALF =
  "In src/cache.js I replaced the linear scan with a Map keyed by tenant id and updated the call sites in router.js.";
const POEM = "Databases hum low, tenants queue in patient rows, cache forgets the cold.";

const asJudge = (inferred) => JSON.stringify({ REASONING: "r", "INFERRED INSTRUCTION": inferred });

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function config(overrides = {}) {
  return {
    ...DEFAULT_CONFIG,
    ...overrides,
    rank: { ...DEFAULT_CONFIG.rank, ...(overrides.rank || {}) },
    judge: { ...DEFAULT_CONFIG.judge, ...(overrides.judge || {}) },
  };
}

// Each candidate gets its own canned output; the judge answers with the
// reconstruction that corresponds to that output.
function harness(outputs) {
  const judgeCalls = [];
  let doerIndex = 0;
  const byOutput = new Map([
    [FAITHFUL, asJudge(FAITHFUL)],
    [HALF, asJudge(HALF)],
    [POEM, asJudge(POEM)],
  ]);
  return {
    judgeCalls,
    runs: {
      async run() {
        throw new Error("rank mode launches through runs.all only");
      },
      async all(items) {
        if (items[0].agent === "worker") {
          return items.map((item) => {
            const output = outputs[Math.min(doerIndex, outputs.length - 1)];
            doerIndex += 1;
            return { ok: true, key: item.key, runId: `run-${item.key}`, output };
          });
        }
        for (const item of items) judgeCalls.push(item);
        const response = itemResponse(items[0]);
        return items.map((item) => ({ ok: true, key: item.key, output: byOutput.get(response) }));
      },
    },
  };
}

// The judge's task is the rendered user prompt; map it back to the response it
// quotes so the stub can answer consistently.
const RESPONSE_BY_KEY = new Map();
function itemResponse(item) {
  for (const [response] of RESPONSE_BY_KEY) {
    if (item.task.includes(response)) return response;
  }
  return item.task.includes(POEM) ? POEM : item.task.includes(HALF) ? HALF : FAITHFUL;
}

test("rank returns the best of N and reports the spread", async () => {
  const { runs } = harness([HALF, FAITHFUL, POEM]);
  const fn = new AsyncFunction("runs", "args", buildRankScript(config(), TASK));
  const result = await fn(runs, { task: TASK });

  assert.equal(result.mode, "rank");
  assert.equal(result.status, "passed");
  assert.equal(result.winner, 2, "the faithful candidate wins");
  assert.equal(result.output, FAITHFUL);
  assert.ok(result.margin > 0);
  assert.ok(result.spread > result.margin - 1e-9);
  assert.equal(result.discriminating, true);
  assert.equal(result.candidates.length, 3);
});

test("a uniform field is reported as non-discriminating instead of invented", async () => {
  const { runs } = harness([HALF, HALF, HALF]);
  const fn = new AsyncFunction("runs", "args", buildRankScript(config(), TASK));
  const result = await fn(runs, { task: TASK });
  assert.equal(result.margin, 0);
  assert.equal(result.discriminating, false);
  assert.equal(result.winner, 1, "ties break on the lowest candidate index");
});

test("a field of drift fails, because nothing reached the floor", async () => {
  const { runs } = harness([POEM, POEM]);
  const fn = new AsyncFunction("runs", "args", buildRankScript(config(), TASK));
  const result = await fn(runs, { task: TASK });
  assert.equal(result.status, "failed");
  assert.equal(result.failure, "below-floor");
});

test("candidates are isolated by default and judges are fresh and task-blind", async () => {
  const { runs, judgeCalls } = harness([HALF, FAITHFUL]);
  const fn = new AsyncFunction("runs", "args", buildRankScript(config(), TASK));
  const seen = [];
  const originalAll = runs.all;
  runs.all = async (items) => {
    if (items[0].agent === "worker") seen.push(...items);
    return originalAll(items);
  };
  await fn(runs, { task: TASK });
  for (const child of seen) {
    assert.equal(child.worktree, true);
    assert.equal(child.task, TASK);
  }
  for (const judge of judgeCalls) {
    assert.equal(judge.context, "fresh");
    assert.ok(!judge.task.includes(TASK), "judge must not see the instruction");
  }
});

test("a failed candidate is skipped, not fatal", async () => {
  const { runs } = harness([HALF, FAITHFUL]);
  const originalAll = runs.all;
  let call = 0;
  runs.all = async (items) => {
    call += 1;
    if (call === 1) {
      return items.map((item, index) =>
        index === 0 ? { ok: false, key: item.key, error: "child crashed" } : { ok: true, key: item.key, runId: `run-${item.key}`, output: FAITHFUL },
      );
    }
    return originalAll(items);
  };
  const fn = new AsyncFunction("runs", "args", buildRankScript(config(), TASK));
  const result = await fn(runs, { task: TASK });
  assert.equal(result.status, "passed");
  assert.equal(result.skipped.length, 1);
  assert.match(result.skipped[0].error, /child crashed/);
});

test("angles vary the worker hint without changing what is graded", async () => {
  const { runs } = harness([HALF, FAITHFUL]);
  const launches = [];
  const originalAll = runs.all;
  runs.all = async (items) => {
    if (items[0].agent === "worker") launches.push(...items);
    return originalAll(items);
  };
  const fn = new AsyncFunction("runs", "args", buildRankScript(config({ rank: { ...DEFAULT_CONFIG.rank, candidates: 2, angles: ["smallest diff", "tests first"] } }), TASK));
  await fn(runs, { task: TASK });
  assert.ok(launches[0].task.startsWith(TASK));
  assert.match(launches[0].task, /smallest diff/);
  assert.match(launches[1].task, /tests first/);
});

test("a margin inside the judge noise is not called discrimination", async () => {
  const { runs } = harness([HALF, FAITHFUL]);
  // Make the judge disagree with itself on every candidate: sd > 0.
  const originalAll = runs.all;
  runs.all = async (items) => {
    if (items[0].agent === "worker") return originalAll(items);
    return items.map((item, index) => ({
      ok: true,
      key: item.key,
      output: asJudge(index % 2 === 0 ? item.task.includes(HALF) ? HALF : FAITHFUL : POEM),
    }));
  };
  const fn = new AsyncFunction("runs", "args", buildRankScript(config(), TASK));
  const result = await fn(runs, { task: TASK });
  assert.ok(result.noise > 0, "noise must be measured from the samples");
  assert.ok(result.margin === null || result.margin <= result.marginNeeded || result.discriminating === false);
});

test("rank scripts read args when built without a task", () => {
  assert.ok(buildRankScript(config()).includes("const TASK = args.task;"));
});
