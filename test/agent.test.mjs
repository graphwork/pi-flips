// The judge agent ships as a markdown definition discovered from this package
// (`pi.subagents.agents` in package.json), because a runtime-registered agent is
// not visible to workflow child launches.
//
// This test is the anti-drift guard: the file is generated from
// prompts/FLIP_SYSTEM.prompt, so if either side changes the build fails instead
// of silently grading against a different prompt than the paper's.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { FLIP_SYSTEM } from "../src/prompts.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const agentFile = path.join(root, "agents", "flip-judge.md");

const raw = fs.readFileSync(agentFile, "utf8");
const [, frontmatter, ...rest] = raw.split("---");

function field(name) {
  const match = frontmatter.match(new RegExp(`^${name}:\\s*(.+)$`, "m"));
  return match ? match[1].trim() : null;
}

test("the agent file is registered in the package manifest", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.deepEqual(pkg.pi.subagents.agents, ["./agents"]);
});

test("the judge agent's system prompt is the paper's, verbatim", () => {
  assert.equal(field("name"), "flip-judge");
  assert.equal(field("systemPromptMode"), "replace");
  // Everything after the generated-file comment must be exactly FLIP_SYSTEM.
  const body = rest.join("---").replace(/^[\s\S]*?-->\n/, "");
  assert.equal(body.trim(), FLIP_SYSTEM.trim());
});

test("the judge is tool-poor and cannot mutate", () => {
  assert.equal(field("tools"), "read");
  assert.equal(field("acceptanceRole"), "read-only");
  assert.equal(field("inheritProjectContext"), "false");
  assert.equal(field("defaultContext"), "fresh");
});

test("thinking is pinned low so judge legs do not drift by effort", () => {
  assert.equal(field("thinking"), "low");
});
