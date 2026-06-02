// checks/supervisor.ts — EXAMPLE supervisor. A supervisor is just a check whose
// INPUT is its children's latest results (not the live system). It applies the
// rollup rule for status and (optionally) an LLM call for a human-readable summary.
//
// Reused for EVERY supervisor — which one it is comes from env (set by the harness):
//   VERIFIER_CHECK_ID, VERIFIER_CHILD_IDS
// So you point many supervisor definitions at this same file.

import { loadDefinitions } from "../src/loader.js";
import { latestResult } from "../src/store.js";
import type { Result, RollupRule, Status } from "../src/types.js";

function rollup(rule: RollupRule, childStatuses: Status[]): Status {
  if (childStatuses.includes("error")) {
    // A blind child means the subtree's health is partly unknown.
    if (rule.type === "anyFail") return childStatuses.includes("fail") ? "fail" : "uncertain";
  }
  switch (rule.type) {
    case "anyFail":
      if (childStatuses.includes("fail")) return "fail";
      if (childStatuses.includes("uncertain")) return "uncertain";
      return "pass";
    case "fractionUncertain": {
      const soft = childStatuses.filter((s) => s === "uncertain" || s === "error").length;
      const frac = childStatuses.length ? soft / childStatuses.length : 0;
      if (childStatuses.includes("fail")) return "fail";
      return frac > rule.threshold ? "uncertain" : "pass";
    }
  }
}

async function main(): Promise<Result> {
  const myId = process.env.VERIFIER_CHECK_ID!;
  const childIds = (process.env.VERIFIER_CHILD_IDS ?? "").split(",").filter(Boolean);

  const defs = await loadDefinitions();
  const rule = defs.get(myId)!.rollup!;

  const childResults: { id: string; result: Result | null }[] = [];
  for (const id of childIds) childResults.push({ id, result: await latestResult(id) });

  const statuses: Status[] = childResults.map((c) => c.result?.status ?? "error");
  const status = rollup(rule, statuses);

  // Deterministic summary by default. For a richer narrative, pass the child
  // summaries to an LLM here — but the STATUS stays deterministic (the rollup
  // rule decides it, not the model), so the model can't talk a fail into a pass.
  const counts = statuses.reduce<Record<string, number>>((a, s) => ((a[s] = (a[s] ?? 0) + 1), a), {});
  const summary = `${myId}: ${status.toUpperCase()} — ` +
    Object.entries(counts).map(([s, n]) => `${n} ${s}`).join(", ");

  return {
    status,
    summary,
    findings: childResults.map((c) => ({ id: c.id, status: c.result?.status ?? "error", summary: c.result?.summary })),
  };
}

main()
  .then((r) => console.log(JSON.stringify(r)))
  .catch((e) => console.log(JSON.stringify({ status: "error", summary: `Supervisor failed: ${e.message}` })));
