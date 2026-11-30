---
description: Delegate a task through the FLIP gate — the child's result is graded against the task before it comes back, and repaired or failed with evidence
---

Apply the FLIP gate to the task in this request.

Call the `flip.gate` workflow with the task as written:

```json
{ "workflow": "flip.gate", "args": { "task": "<the task, verbatim>" }, "async": false }
```

Keep the task text as the user gave it. Do not summarise it into a shorter brief and do not add acceptance criteria of your own — the gate compares the child's work against exactly this text, so rewording it changes what "passing" means.

Use `async: false` when the answer is needed to continue in this turn. Use `async: true` for long implementation work, then read the result when it completes.

Reading the result:

- `status: "passed"` — report the child's `output`. The `verdict` is evidence, not a finding; do not re-review the work because the gate passed.
- `status: "failed"` — report `failure`, the `verdict` numbers, and what `attempts` already tried. `INCOMPLETE` / `SCOPE_CREEP` / `OFF_TASK` mean the work drifted and the loop could not recover it. `JUDGE_ERROR` / `UNSTABLE` mean the gate could not measure; that says nothing about the child's work, so do not present it as a quality failure.
- `status: "error"` — a leg failed to launch (child, judge, or config). Report the leg and the error.

Do not edit the work yourself between attempts. The gate repairs the same child; a parent edit concurrent with a child edit breaks the one-writer rule.

If the user asks to change the gate itself — threshold, judge model, attempt budgets — those live under the `flip` key in settings, not in the workflow args.
