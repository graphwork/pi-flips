import { test } from "node:test";
import assert from "node:assert/strict";
import { nextAction, buildHint, initialState } from "../src/policy.js";
import { DEFAULT_CONFIG } from "../src/config.js";

const policyCfg = { ...DEFAULT_CONFIG.policy, judge: DEFAULT_CONFIG.judge };

const verdict = (reason, extra = {}) => ({
  reason,
  pass: false,
  f1: 0.4,
  precision: 0.7,
  recall: 0.3,
  sd: 0.02,
  lowerBound: 0.36,
  fallbackRate: 0,
  uncovered: ["eviction", "fallback"],
  extra: ["deploy"],
  ...extra,
});

test("CONFORMS passes", () => {
  assert.deepEqual(nextAction(initialState(policyCfg), verdict("CONFORMS"), policyCfg), { action: "pass" });
});

test("INCOMPLETE repairs with the missing tokens in the hint", () => {
  const decision = nextAction(initialState(policyCfg), verdict("INCOMPLETE"), policyCfg);
  assert.equal(decision.action, "repair");
  assert.ok(decision.hint.includes("eviction"));
  assert.ok(decision.hint.includes("fallback"));
  assert.ok(decision.hint.includes("Do not restate the task"));
});

test("SCOPE_CREEP repairs with the surplus tokens", () => {
  const decision = nextAction(initialState(policyCfg), verdict("SCOPE_CREEP"), policyCfg);
  assert.equal(decision.action, "repair");
  assert.ok(decision.hint.includes("deploy"));
});

test("JUDGE_ERROR never penalizes the worker: rejudge first, then fail", () => {
  const fresh = nextAction(initialState(policyCfg), verdict("JUDGE_ERROR"), policyCfg);
  assert.equal(fresh.action, "rejudge");
  const spent = nextAction({ ...initialState(policyCfg), judgeRetries: policyCfg.maxJudgeRetries }, verdict("JUDGE_ERROR"), policyCfg);
  assert.equal(spent.action, "fail");
  assert.equal(spent.failure, "JUDGE_ERROR");
});

test("UNSTABLE raises k instead of escalating the doer", () => {
  const decision = nextAction(initialState(policyCfg), verdict("UNSTABLE"), policyCfg);
  assert.equal(decision.action, "rejudge");
  assert.ok(decision.k > DEFAULT_CONFIG.judge.k);
  assert.ok(decision.k <= DEFAULT_CONFIG.judge.maxK);
});

test("repairs have a budget, then reruns, then failure", () => {
  const state = initialState(policyCfg);
  assert.equal(nextAction(state, verdict("INCOMPLETE"), policyCfg).action, "repair");
  assert.equal(nextAction({ ...state, repairs: policyCfg.maxRepairs }, verdict("INCOMPLETE"), policyCfg).action, "rerun");
  assert.equal(
    nextAction({ ...state, repairs: policyCfg.maxRepairs, reruns: policyCfg.maxReruns }, verdict("INCOMPLETE"), policyCfg).action,
    "fail",
  );
});

test("OFF_TASK reruns once, then fails", () => {
  assert.equal(nextAction(initialState(policyCfg), verdict("OFF_TASK"), policyCfg).action, "rerun");
  const decision = nextAction({ ...initialState(policyCfg), reruns: policyCfg.maxReruns }, verdict("OFF_TASK"), policyCfg);
  assert.equal(decision.action, "fail");
  assert.equal(decision.failure, "OFF_TASK");
});

test("hints are bounded", () => {
  const many = Array.from({ length: 200 }, (_, i) => `token${i}`);
  const hint = buildHint({ reason: "INCOMPLETE", uncovered: many, extra: [] });
  assert.ok(hint.split(" ").length < 60, "hint should be clipped");
});
