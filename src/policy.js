// Escalation policy: what to do with a verdict. Pure data + pure function, no
// imports, inlined into the workflow sandbox.
//
// Every decision here is deterministic. The only place a model's judgement
// enters is the verdict itself.

const MAX_HINT_TOKENS = 40;

function clip(tokens) {
  if (tokens.length <= MAX_HINT_TOKENS) return tokens.join(" ");
  return tokens.slice(0, MAX_HINT_TOKENS).join(" ");
}

export function buildHint(verdict) {
  if (verdict.reason === "INCOMPLETE") {
    const missing = clip(verdict.uncovered);
    if (!missing) return "Your report does not cover the whole task. Finish the parts you skipped.";
    return (
      "You did not address: " + missing + ". " +
      "Finish those parts before reporting done. Do not restate the task; do the work."
    );
  }
  if (verdict.reason === "SCOPE_CREEP") {
    const extra = clip(verdict.extra);
    if (!extra) return "You did more than the task asked. Remove the unrequested changes.";
    return (
      "You added or changed things that were not asked for: " + extra + ". " +
      "Revert those and keep the change to the task. Do not restate the task."
    );
  }
  return null;
}

export function nextAction(state, verdict, cfg) {
  const reason = verdict.reason;
  if (reason === "CONFORMS") return { action: "pass" };

  if (reason === "JUDGE_ERROR" || reason === "UNSTABLE") {
    // The worker is not at fault. Retry the measuring leg; never escalate the
    // doer on an infrastructure verdict.
    if (state.judgeRetries < cfg.maxJudgeRetries) {
      return {
        action: "rejudge",
        k: reason === "UNSTABLE" ? Math.min(cfg.judge.k + 2, cfg.judge.maxK) : state.k,
      };
    }
    return { action: "fail", failure: reason };
  }

  if (reason === "INCOMPLETE" || reason === "SCOPE_CREEP") {
    if (state.repairs < cfg.maxRepairs) {
      return { action: "repair", hint: buildHint(verdict) };
    }
    if (state.reruns < cfg.maxReruns) {
      return { action: "rerun", hint: buildHint(verdict) };
    }
    return { action: "fail", failure: reason };
  }

  if (reason === "OFF_TASK") {
    if (state.reruns < cfg.maxReruns) {
      return { action: "rerun", hint: null };
    }
    return { action: "fail", failure: reason };
  }

  // BELOW_THRESHOLD: conforming shape, score under the bar. One restart at most.
  if (state.reruns < cfg.maxReruns) return { action: "rerun", hint: null };
  return { action: "fail", failure: reason };
}

export function initialState(cfg) {
  return { repairs: 0, reruns: 0, judgeRetries: 0, k: cfg.judge.k };
}
