// Pi extension package entry. This is the only file that touches Pi or
// pi-subagents; the core is importable without either (`pi-flips/core`).

export { default } from "./src/extension.js";
export { registerFlip, resolveFlipArgs, WORKFLOW_NAME, RANK_WORKFLOW_NAME } from "./src/extension.js";
