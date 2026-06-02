// checks/supervisor.mjs — EXAMPLE supervisor. A supervisor is NOT a special kind
// of thing: it is just a check whose INPUTS include other checks' results. The
// harness resolves those inputs and hands them over as JSON in VERIFIER_INPUTS;
// this script reads that env var and emits one Result like any other check.
//
// Self-contained: no imports from the verifier repo. Many supervisor definitions
// can point at this same file — what differs is the inputs each one declares.
//
// This generic version folds child statuses by a declarative rule it reads from a
// `params` input ({ "rollup": { "type": "anyFail" } }). When a supervisor needs
// richer judgment (e.g. an LLM reading the child summaries), write a bespoke
// script instead; the contract is identical.
//
// Discipline worth keeping even when you DON'T have to: decide the STATUS
// deterministically from the rule, and use an LLM (if any) only to enrich the
// human-readable summary — so the model can't talk a fail into a pass.

const myId = process.env.VERIFIER_CHECK_ID ?? "supervisor";
const inputs = JSON.parse(process.env.VERIFIER_INPUTS ?? "[]");

const workers = inputs.filter((i) => i.kind === "check");
const rule = (inputs.find((i) => i.kind === "params")?.data ?? {}).rollup ?? { type: "anyFail" };
const statuses = workers.map((w) => w.result?.status ?? "error");

function rollup(rule, statuses) {
  if (statuses.includes("fail")) return "fail";
  switch (rule.type) {
    case "fractionUncertain": {
      const soft = statuses.filter((s) => s === "uncertain" || s === "error").length;
      const frac = statuses.length ? soft / statuses.length : 0;
      return frac > rule.threshold ? "uncertain" : "pass";
    }
    case "anyFail":
    default:
      // A blind child (error) or an ambiguous one both mean "not known-good".
      return statuses.includes("uncertain") || statuses.includes("error") ? "uncertain" : "pass";
  }
}

const status = rollup(rule, statuses);
const counts = statuses.reduce((a, s) => ((a[s] = (a[s] ?? 0) + 1), a), {});
const summary = `${myId}: ${status.toUpperCase()} — ` +
  (statuses.length ? Object.entries(counts).map(([s, n]) => `${n} ${s}`).join(", ") : "no inputs");

console.log(JSON.stringify({
  status,
  summary,
  findings: workers.map((w) => ({ id: w.id, status: w.result?.status ?? "error", summary: w.result?.summary })),
}));
