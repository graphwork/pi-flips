// Pi extension entry points: register the judge agent and the `flip.gate`
// workflow resource for the lifetime of a session.

import { registerAgent } from "pi-subagents/agents";
import { registerWorkflowResource } from "pi-subagents/workflow-resources";
import { FLIP_JUDGE_AGENT, FLIP_JUDGE_NAME } from "./agent.js";
import { loadConfig, validateConfig } from "./config.js";
import { buildFlipScript } from "./workflow.js";

export const WORKFLOW_NAME = "flip.gate";

const MAX_TASK_CHARS = 16_000;

export function resolveFlipArgs(args, config) {
  const keys = Object.keys(args ?? {});
  for (const key of keys) {
    if (key !== "task") return { error: `Unsupported arg: ${key}. Only "task" is accepted.` };
  }
  const task = args && args.task;
  if (typeof task !== "string") return { error: "task must be a string." };
  if (task.trim().length === 0) return { error: "task must not be empty." };
  if (task.length > MAX_TASK_CHARS) return { error: `task must be at most ${MAX_TASK_CHARS} characters.` };
  const problems = validateConfig(config);
  if (problems.length > 0) return { error: `flip settings rejected: ${problems.join("; ")}` };
  return { script: buildFlipScript(config) };
}

export function registerFlip(pi, options = {}) {
  const disposables = [];
  let cwdForConfig = options.cwd;

  pi.on("session_start", (event, ctx) => {
    for (const disposable of disposables.splice(0)) disposable.dispose();

    const cwd = cwdForConfig ?? (ctx && ctx.cwd) ?? process.cwd();
    const config = loadConfig(cwd);
    if (!config.enabled) return;

    disposables.push(registerAgent({ pi, name: FLIP_JUDGE_NAME, definition: FLIP_JUDGE_AGENT }));

    const sessionId = ctx.sessionManager.getSessionId();
    disposables.push(
      registerWorkflowResource({
        sessionId,
        definition: {
          name: WORKFLOW_NAME,
          version: 1,
          resolve(args) {
            return resolveFlipArgs(args, config);
          },
        },
      }),
    );
  });

  pi.on("session_shutdown", () => {
    for (const disposable of disposables.splice(0)) disposable.dispose();
  });

  return () => {
    for (const disposable of disposables.splice(0)) disposable.dispose();
  };
}

export default registerFlip;
