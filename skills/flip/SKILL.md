---
name: flip
description: Grade delegated work against the task with FLIP before accepting it. Use when the user asks for work to pass a check before returning, to gate a delegation, to escalate or repair a child's output, or invokes /flip.
---

# FLIP gate

FLIP evaluates a response without a rubric or a reference answer: a judge model is asked to infer **the instruction that would most plausibly have produced this response**, and the inferred instruction is compared to the real one with token F1. Work that followed the task is recoverable from the work; drifted work is not.

This package exposes two uses, and they are not interchangeable:

| workflow | what it does | use it when |
|---|---|---|
| `flip.rank` | N candidates on the same task, all scored against that task, best one returned with the spread | you want the best of several attempts, or a hard or open-ended task with no reference answer |
| `flip.gate` | doer, judge, pass/repair/fail against a fixed threshold | the task class has a calibrated threshold, i.e. you have measured it |

Prefer `flip.rank`. FLIP's score is comparable between candidates on one task and
**not** comparable across different tasks, so ranking is where the measurement is
sound and a threshold is where it is not.

```json
{ "workflow": "flip.rank", "args": { "task": "<the task, verbatim>" } }
```

## When to use it

- The user asks for the result to be checked against the task before it comes back ("gate this", "make sure it did what I asked", "don't return until it passes").
- A delegation is long or expensive enough that a half-done result is costly to discover later.
- You are about to accept a child's summary as proof of work and cannot cheaply verify it otherwise.

## When not to use it

- Correctness matters and tests exist. FLIP measures **adherence**, not correctness: it cannot tell whether the code works, only whether the work pursued the task. For edit-capable work it belongs beside a verifier, not instead of one.
- The task is a one-liner whose result you can read in a second. The judge leg costs a model call.
- The user asked for speed, or the answer is advisory.

## Invariants you must not break

- **Pass the task verbatim.** The score is measured against that text; rewording it silently redefines success.
- **Do not show the child's task to the judge.** The plugin enforces freshness, but if you build your own workflow, remember: a judge that can see the instruction reconstructs it from the context instead of the work, and half-done work then scores like complete work.
- **One writer.** The gate repairs the same child. Do not edit concurrently.

## Reading the outcome

`passed` — the child's output is the answer. `failed` — the `verdict.reason` distinguishes drift (`INCOMPLETE`, `SCOPE_CREEP`, `OFF_TASK`) from a gate that could not measure (`JUDGE_ERROR`, `UNSTABLE`); `attempts` lists what was already tried, and `verdict.uncovered` / `verdict.extra` are the tokens the repair loop used.

`verdict.echoSpan` is the longest run of words shared by the response and the task. A high value means the child restated the brief; FLIP cannot distinguish that from obedience, so treat a high `echoSpan` as "unverified" rather than "verified".
