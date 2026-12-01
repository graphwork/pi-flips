// Pi extension entry point: register the `flip.gate` workflow resource for the
// lifetime of a session.
//
// The judge agent is NOT registered here. It ships as agents/flip-judge.md and is
// discovered from this package (`pi.subagents.agents` in package.json), because a
// runtime-registered agent is filed under this extension's `pi` and is not visible
// to workflow child launches — the first live run failed with "Unknown agent:
// flip-judge" for exactly that reason.

import { registerWorkflowResource } from "pi-subagents/workflow-resources";
import { loadConfig, validateConfig } from "./config.js";
import { buildFlipScript, buildRankScript } from "./workflow.js";

export const WORKFLOW_NAME = "flip.gate";
export const RANK_WORKFLOW_NAME = "flip.rank";

const MAX_TASK_CHARS = 16_000;

export function resolveFlipArgs(args, config, mode = "gate") {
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
  return { script: mode === "rank" ? buildRankScript(config, task) : buildFlipScript(config, task) };
}

export function registerFlip(pi, options = {}) {
  const disposables = [];
  let cwdForConfig = options.cwd;

  pi.on("session_start", (event, ctx) => {
    for (const disposable of disposables.splice(0)) disposable.dispose();

    const cwd = cwdForConfig ?? (ctx && ctx.cwd) ?? process.cwd();
    const config = loadConfig(cwd);
    if (!config.enabled) return;

    const sessionId = ctx.sessionManager.getSessionId();
    const resources = [
      [WORKFLOW_NAME, "gate"],
      [RANK_WORKFLOW_NAME, "rank"],
    ];
    for (const [name, mode] of resources) {
      disposables.push(
        registerWorkflowResource({
          sessionId,
          definition: {
            name,
            version: 1,
            resolve(args) {
              return resolveFlipArgs(args, config, mode);
            },
          },
        }),
      );
    }
  });

  pi.on("session_shutdown", () => {
    for (const disposable of disposables.splice(0)) disposable.dispose();
  });

  return () => {
    for (const disposable of disposables.splice(0)) disposable.dispose();
  };
}

export default registerFlip;
