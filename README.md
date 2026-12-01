# pi-flips

A FLIP gate for `pi-subagents`.

FLIP (["Small Reward Models via Backward Inference"](https://arxiv.org/abs/2602.13551), Wang et al., EMNLP 2026) scores a response without a rubric or a reference answer: ask a model to infer **the instruction that would most plausibly have produced this response**, then measure word overlap between that inferred instruction and the real one. If the work followed the task, the task is recoverable from the work. If it drifted, it is not.

This plugin makes that a gate on delegated work: a doer leg runs, a judge leg reconstructs the instruction from the doer's report, the score is computed in code, and a deterministic policy decides — pass, repair with the specific gaps, or fail with evidence.

## The one invariant

**The judge never sees the task.** It sees the response and nothing else.

Measured on this machine (`glm-5.3-flash`, one task, half-done report):

| judge context | F1 vs task |
|---|---|
| response only | **0.42** |
| response + doer context with the task in it | **0.91** |

The leak does not make scores noisy, it makes them *selectively blind*: a partial response scores like a complete one, because the judge reads the missing requirements out of the context instead of inferring them from the work. That is exactly the failure the gate exists to catch, so `flip.js` treats the task text in a judge context as a bug, not a tuning problem. There is no cache trick that gets around it — a prefix cache matches from token 0, and the doer's token 0 sequence contains the task.

## Two modes

| workflow | shape | decides |
|---|---|---|
| `flip.rank` | N candidates on one task, all scored against it, best returned | which attempt is better |
| `flip.gate` | one doer, judge, repair/rerun/fail against a threshold | whether this attempt passes |

**Start with `flip.rank`.** The score is comparable *between candidates on one task*
and not across tasks (see "What the measurements say"), so ranking is where the
number means something and a fixed threshold is where it does not. `flip.rank` also
needs no calibration at all: its only decisions are "is the winner ahead of the
runner-up" (`margin`) and "is the whole field junk" (`floor`).

```jsonc
// settings
"flip": { "rank": { "candidates": 3, "judgeK": 1, "worktree": true, "angles": [] } }

// call
{ "workflow": "flip.rank", "args": { "task": "<the task, verbatim>" } }
```

Returns `{ status, output, winner, score, margin, spread, discriminating, candidates, skipped }`.
`margin` is compared against `noise` (twice the judges' mean sample standard
deviation), so a gap smaller than the measurement's own disagreement is reported as
`discriminating: false` rather than as a win. `discriminating: false` means every
candidate scored the same — the ranking was a
coin flip, and you should not read the winner as better work. `angles` lets each
candidate get a different approach hint (e.g. `["smallest diff", "tests first"]`)
while all of them are still graded against the same task text.

## What it does (gate mode)

```
doer (worker, your model)  ──►  k judge legs (response only)  ──►  F1 in code  ──►  policy
                                                                                    │
                          pass ◄─────────────────────────────────────────────────────┤
                          repair: steer the same child with the missing tokens ◄─────┤
                          rerun / fail with evidence ◄─────────────────────────────┘
```

- **Repair is append-only.** The hint is appended to the same child (`resume`), so the prefix stays warm and the worker keeps its edits. If the harness refuses the resume, it falls back to a fresh child and records that.
- **The hint costs nothing to produce.** Bag-of-words F1 decomposes: `uncovered` = instruction tokens the reconstruction never mentions, `extra` = reconstruction tokens the instruction never mentions. Those two lists *are* the repair instruction, in the worker's own words, with no extra model call.
- **Verdicts never blame the worker for infrastructure.** Unparseable or disagreeing judge output becomes `JUDGE_ERROR` / `UNSTABLE`, which retries the measuring leg or raises `k`.

## Install

Requires Pi 1.6+ and `pi-subagents` (the plugin imports `pi-subagents/agents` and
`pi-subagents/workflow-resources`).

```bash
pi install npm:pi-subagents          # if you don't have it
pi install git:github.com/graphwork/pi-flips
```

Both land in the Pi package directory (`~/.pi/agent/npm`), so the plugin resolves
`pi-subagents` as a sibling. To try it once without touching settings:

```bash
pi -e git:github.com/graphwork/pi-flips
```

**Local development** — `pi install ./pi-flips` loads the directory in place, so
the `pi-subagents` peer has to be reachable from it:

```bash
ln -s ~/.pi/agent/npm/node_modules/pi-subagents ./node_modules/pi-subagents
pi install ./pi-flips
```

If the plugin fails to load with `ERR_MODULE_NOT_FOUND: pi-subagents`, that symlink
is what is missing — the local install cannot see the peer without it.

What registers: the `flip-judge` agent and the `flip.gate` workflow resource, on
`session_start`, per session. Nothing runs unless you call the workflow. Set
`"flip": { "enabled": false }` in settings to load the plugin and register nothing.

## Usage

```jsonc
// ~/.pi/agent/settings.json or <project>/.pi/settings.json
"flip": {
  "agent": "worker",
  "doer":  { "model": "glm-5.3-flash", "thinking": "low" },
  "judge": { "model": "glm-5.3-flash", "thinking": "low", "k": 3 },
  "verdict": { "threshold": 0.5 }
}
```

Then delegate through the gate instead of the bare tool:

```json
{ "workflow": "flip.gate", "args": { "task": "Refactor the cache lookup …" } }
```

The workflow returns `{ status, output, verdict, attempts }`, where `attempts` carries every round: score, reason, action, echo span, uncovered/extra tokens. `status` is `passed`, `failed`, or `error`, and a failure always carries the evidence.


### What comes back

```jsonc
// subagent({ workflow: "flip.gate", args: { task: "…" } })
{
  "status": "failed",
  "failure": "INCOMPLETE",
  "verdict": { "f1": 0.113, "precision": 0.115, "recall": 0.111, "reason": "INCOMPLETE", "pass": false, "echoSpan": 2 },
  "attempts": [
    { "attempt": 1, "launched": "fresh", "verdict": { … }, "action": "repair" },
    { "attempt": 2, "launched": "resume", "verdict": { … }, "action": "fail" }
  ]
}
```

Those numbers are from a real run: a report that said it replaced the scan with a
`Map` but skipped the fallback removal and the test scored `f1=0.113` against
`0.723` for a report that did the whole task. `status: "passed"` — nothing you need
to read. `status: "failed"` — the verdict tells you whether the work drifted
(`INCOMPLETE`, `SCOPE_CREEP`, `OFF_TASK`) or the gate itself could not measure
(`JUDGE_ERROR`, `UNSTABLE`), and `attempts` shows what was already tried.

Defaults: `maxAttempts 4`, `policy.maxRepairs 2`, `maxReruns 1`, `judge.k 3`, `threshold 0.5`. **Calibrate the threshold** — 0.5 is a placeholder, and the right number depends on your task lengths. Nothing in the plugin picks it for you yet.

## Fidelity to the paper

- `prompts/FLIP_SYSTEM.prompt` and `prompts/FLIP_USER.prompt` are byte-identical to upstream (`yikee/FLIP` @ `1f1c235`), checked by hash in `test/prompts.test.mjs`.
- `src/metrics.js` is a port of `metrics.py`. `test/metrics.test.mjs` runs the real Python module on 400 randomized pairs and requires exact agreement on `f1`, `precision`, `recall`.
- The judge agent uses the paper's system prompt verbatim with `systemPromptMode: replace`, no tools, fresh context.

Three deliberate deviations, each a fix for something that would otherwise poison a gate:

1. **Parsing** — the reference escapes newlines before parsing, so fenced multi-line output fails to parse and is scored as raw prose. We try strict JSON, then the first balanced object, then fenced, then the reference's escaped path, then fallback; `parseMode` records which one won.
2. **Untagged samples** — the reference's fallback keeps the junk sample in the score. A gate must not: unparseable samples are counted in `fallbackRate` and excluded from the mean, so a broken judge shows up as `JUDGE_ERROR` instead of a low score.
3. **The taxonomy** (`INCOMPLETE` / `SCOPE_CREEP` / `OFF_TASK`) is ours; the paper only uses the scalar. Pass/fail is the paper's signal (F1 at its lower confidence bound); the taxonomy only chooses the repair hint.

## What the measurements say

Four experiments, all on real runs (`glm-5.3-flash`), same prompts as the paper:

| pair graded | f1 | coverage (recall) |
|---|---|---|
| code-change report, complete | 0.59–0.72 | 0.53–0.83 |
| code-change report, half done | 0.11 | 0.11 |
| correct three-bullet Q&A answer | 0.41 | 0.50 |
| git diff vs its own one-line task | 0.12 | ~1.0 |
| git diff vs a different task | 0.00–0.06 | low |

**Within a task, the signal is strong**: half-done work scores a fifth of complete
work; a diff matches its own task several times better than a neighbour's. **Across
task classes it is not**: a correct Q&A answer (0.41) is indistinguishable from a
half-successful code report (0.59–0.72 range overlaps it), because a terse factual
report carries almost no instruction surface to reconstruct.

That is not a bug in the port. It is what FLIP is: a **relative** reward — the paper
uses it for reranking parallel samples and for GRPO, never as an absolute pass/fail
oracle across unrelated tasks. This plugin's `gate` mode uses it as the latter, so a
single global `threshold` cannot be right, and the failures observed in the first
live runs (a correct answer rejected as `INCOMPLETE`, then as `SCOPE_CREEP`) are that
design error, not a measurement error.

What follows from it:

- `threshold` is only meaningful **per task class**, calibrated from traces. Store
  the class with the threshold; do not average across classes.
- `mode: "rank"` (best-of-N on the same task) is where the measurement is already
  sound, because every candidate is scored against the same instruction and the
  length and echo biases cancel.
- Retrieval-style work ("tell me X about the repo") should not be gated by FLIP at
  all: the deliverable does not encode the ask.

First live `flip.rank` run (3 candidates, 3 judge samples each, one paragraph task):
`winner 3, score 0.152, margin 0.127, noise 0.083, spread 0.14, discriminating true`.
Note the absolute score: 0.152. Short task, long answer — the number is small and
only the *margin* is informative, which is the whole argument for ranking.

`rank.worktree: true` requires a clean git tree; a dirty tree rejects every
candidate at admission (`no-scoreable-candidates`). Commit, or set
`rank.worktree: false` for read-only tasks.

## Measured failure modes

From live runs against `glm-5.3-flash` (not from theory):

| task shape | verdict | correct answer? |
|---|---|---|
| code change report, complete | `f1 0.72`, pass | yes |
| code change report, half done | `f1 0.11`, `INCOMPLETE` | no |
| read-only Q&A, correct three-bullet answer | `f1 0.41`, `INCOMPLETE` | **yes — false negative** |
| correct answer with meta-commentary about the repo | `f1 0.39`, `SCOPE_CREEP` | **yes — false negative** |

The Q&A case is the important one: ask a child three factual questions about the
repo and the judge reconstructs *"port metrics.py to JS and add tests"* — because
that is what a report full of file paths and function names looks like it was
asked. A terse factual report carries almost no instruction surface for the
reconstruction to recover, so the score sits around 0.4 no matter how right the
answer is. **Use the gate on work whose report describes changes**, not on
questions the report answers.

The second row is the same effect through a different door: a report that carries
unrequested commentary gets that commentary read back as part of the inferred
instruction, and with high recall the taxonomy calls it scope creep.

Both are reasons the threshold is per-task-class and why calibrating it is the
next job rather than a nicety.

## What is not built yet

- **Threshold calibration.** `flip-calibrate` should derive `threshold` from recorded traces and report the confusion matrix it implies. Until then the number is a guess.
- **The validity study.** Before trusting the gate on agent work: does FLIP separate faithful from near-miss-drift reports on *your* tasks (AUC), and what is its false-pass rate on reports that restate the brief while doing nothing? The echo detector (`echoSpan`) exists because that second failure mode is real and FLIP cannot see it.
- **`target: report+diff`.** Measured finding: a bare status report is often reconstructed as *"summarize the changes you made…"*, which is a plausible inference from a summary — the score then measures summary-fidelity, not work-fidelity. Including the diff as part of the response is the obvious fix and is not implemented.
- **Chaining into a verifier.** `pass` currently means FLIP-only. For edit-capable doers it should be `flip ∧ tests`, with `require: ["flip","tests"]` in config.
- **Strict mode.** Anything spawned with the plain `subagent` tool bypasses the gate. There is no veto hook on that tool; the supported seam is the named workflow above.

## Caching, measured

`node scripts/probe.mjs` answers "does prefix caching work on this provider, and what breaks it" with four calls. On the gateway used here:

- append-only retries hit — `cached_tokens` 512 of 605, and 1024 of 1190 on a longer prompt, i.e. the gateway caches in 512-token blocks and charges for nothing below that;
- **changing `thinking` between calls is a cache miss** (same bytes, `high` vs `low`, `cached_tokens: 0`) — pin one level per leg family;
- every model reports `cost: 0`, so token reuse buys latency only. Do not build cost arguments on it.

Consequence for the design: the judge leg cannot share the doer's cache, and should not try. The wins are the k samples (identical prompt) and the resume-based repairs (appended hint).

## Layout

```
index.js              Pi entry: registers the extension
src/flip.js           core barrel, no Pi imports
src/metrics.js        normalize_answer / f1 / token_diff / echo span
src/prompts.js        verbatim prompts, render, leak assert
src/verdict.js        judge parsing, aggregation, classification
src/policy.js         escalation decisions and repair hints
src/workflow.js       generates the `flip.gate` script (inlines the pure modules)
src/agent.js          the flip-judge agent definition
src/config.js         defaults and settings loading
test/                 37 tests, no models needed; test:live for the real one
scripts/probe.mjs     caching doctor
```

```bash
npm test            # unit + loop + wiring, no model calls
npm run test:live   # real judge calls against the configured provider
npm run probe       # caching doctor
```
