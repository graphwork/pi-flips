// Wiring test: the extension registers the judge agent and the workflow
// resource on session_start, disposes on shutdown, and refuses bad args.
// It runs against a fake Pi API, so it proves the calls and the lifetimes
// without needing a live session.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerFlip, resolveFlipArgs, WORKFLOW_NAME, RANK_WORKFLOW_NAME } from "../src/extension.js";
import { loadConfig } from "../src/config.js";

function fakePi() {
  const handlers = new Map();
  const events = [];
  return {
    events,
    on(name, handler) {
      handlers.set(name, handler);
      events.push(["on", name]);
    },
    // pi-subagents validates these before accepting a runtime agent.
    registerTool() {},
    emit(name, payload) {
      const handler = handlers.get(name);
      if (handler) handler(payload, this.ctx);
    },
    ctx: { cwd: process.cwd(), sessionManager: { getSessionId: () => "session-1" } },
  };
}

test("registers on session_start and disposes on shutdown", () => {
  const pi = fakePi();
  const dispose = registerFlip(pi);
  assert.deepEqual(pi.events.map((entry) => entry[1]), ["session_start", "session_shutdown"]);

  // No throw means registerAgent and registerWorkflowResource accepted the input.
  pi.emit("session_start", {});
  pi.emit("session_shutdown", {});
  assert.doesNotThrow(() => dispose());
});

test("rejects args it does not own", () => {
  const config = loadConfig(process.cwd());
  assert.match(resolveFlipArgs({ task: "x", model: "y" }, config).error, /Unsupported arg/);
  assert.match(resolveFlipArgs({}, config).error, /task must be a string/);
  assert.match(resolveFlipArgs({ task: "   " }, config).error, /must not be empty/);
  assert.match(resolveFlipArgs({ task: "a".repeat(20_000) }, config).error, /at most/);
});

test("resolves a script for a valid task", () => {
  const config = loadConfig(process.cwd());
  const resolved = resolveFlipArgs({ task: "Do the thing." }, config);
  assert.equal(resolved.error, undefined);
  assert.ok(resolved.script.includes("CFG"));
  assert.ok(resolved.script.includes("INFERRED INSTRUCTION"));
  // Named resources are resolved before launch and lose their args, so the task
  // has to be in the resolved script itself.
  assert.ok(resolved.script.includes('const TASK = "Do the thing.";'));
  assert.ok(!resolved.script.includes("args.task"));
});

test("a broken config is rejected before any child launches", () => {
  const config = loadConfig(process.cwd());
  const broken = { ...config, judge: { ...config.judge, k: 0 } };
  assert.match(resolveFlipArgs({ task: "x" }, broken).error, /judge\.k/);
});

test("both resources are named as documented", () => {
  assert.equal(WORKFLOW_NAME, "flip.gate");
  assert.equal(RANK_WORKFLOW_NAME, "flip.rank");
});

test("rank mode resolves a rank script, gate mode a gate script", () => {
  const config = loadConfig(process.cwd());
  const gate = resolveFlipArgs({ task: "Do it." }, config, "gate").script;
  const rank = resolveFlipArgs({ task: "Do it." }, config, "rank").script;
  assert.ok(gate.includes("initialState("), "gate script runs the escalation policy");
  assert.ok(!rank.includes("initialState("), "rank script carries no escalation policy");
  assert.ok(rank.includes("discriminating"));
});
