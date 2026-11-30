#!/usr/bin/env node
// Generate agents/flip-judge.md from prompts/FLIP_SYSTEM.prompt so the judge's
// system prompt can never drift from the pinned upstream bytes.
// test/agent.test.mjs fails if the generated file is stale.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { FLIP_SYSTEM, UPSTREAM_COMMIT } from "../src/prompts.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const target = path.join(here, "..", "agents", "flip-judge.md");

const frontmatter = `---
name: flip-judge
description: FLIP instruction reconstructor. Reads a response and infers the instruction that most plausibly produced it. No knowledge of the real task.
tools: read
acceptanceRole: read-only
thinking: low
systemPromptMode: replace
inheritProjectContext: false
inheritGlobalContext: false
inheritSkills: false
defaultContext: fresh
defaultProgress: false
---`;

const body = `
<!--
Generated from prompts/FLIP_SYSTEM.prompt (yikee/FLIP @ ${UPSTREAM_COMMIT}).
Do not edit by hand: run \`node scripts/sync-agent.mjs\`.
-->

${FLIP_SYSTEM}
`;

fs.writeFileSync(target, `${frontmatter}\n${body}`);
console.log(`wrote ${target}`);
