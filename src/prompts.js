// FLIP prompt templates, copied byte-for-byte from yikee/FLIP @ 1f1c235.
//
// The upstream files are Python format templates, so they escape literal JSON
// braces as `{{` / `}}`. `renderUserPrompt` unescapes them; nothing else about
// the text changes. `test/prompts.test.mjs` checks both the on-disk bytes and
// the rendering.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const promptsDir = path.join(here, "..", "prompts");

export const UPSTREAM_COMMIT = "1f1c235e0cb4a935eca9365e44cdc1586ab775de";

export function readPromptFile(name) {
  return fs.readFileSync(path.join(promptsDir, name), "utf8");
}

export const FLIP_SYSTEM_RAW = readPromptFile("FLIP_SYSTEM.prompt");
export const FLIP_USER_RAW = readPromptFile("FLIP_USER.prompt");

function unescapeBraces(text) {
  return text.replace(/\{\{/g, "{").replace(/\}\}/g, "}");
}

export const FLIP_SYSTEM = unescapeBraces(FLIP_SYSTEM_RAW);
export const FLIP_USER_TEMPLATE = unescapeBraces(FLIP_USER_RAW);

// The judge sees the response and nothing else. This is the invariant that
// makes the score mean anything: if the original instruction reaches the judge,
// it reads the answer off the context instead of inferring it, and partial work
// starts scoring like complete work.
export function renderUserPrompt(response) {
  return FLIP_USER_TEMPLATE.replace("{response}", String(response ?? ""));
}

export function assertNoLeak(judgeContext, instruction) {
  const context = String(judgeContext ?? "");
  const needles = [String(instruction ?? "").trim()].filter((needle) => needle.length >= 24);
  for (const needle of needles) {
    if (context.includes(needle)) {
      throw new Error(
        "FLIP leak: the original instruction is present in the judge context. " +
          "The judge would reconstruct it from the context instead of from the response, " +
          "which makes partial work look complete. Pass only the response.",
      );
    }
  }
  return true;
}
