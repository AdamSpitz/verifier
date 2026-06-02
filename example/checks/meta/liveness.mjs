// checks/meta/liveness.mjs — the supervisor of last resort.
//
// Self-scheduling (each run picks its own next-run time) buys a lot, but it opens
// one blind spot the pull model can't see by itself: a check that went SILENT.
// An *errored* check is visible — it produced an error Result a supervisor reads.
// But a check that NEVER produced a result (newly defined, broken def) or that
// self-scheduled itself far into the future and then stopped getting picked up
// leaves nothing to read. Nobody notices an absence.
//
// This check notices. It runs NOTHING — it only observes freshness, the same way
// any other check observes the live system, and emits one Result. (The actual
// running is the scheduler's job; this is just-another-check, so the heartbeat
// dead-man's-switch watches IT, one layer out.)
//
// Self-contained: introspects storage purely through the documented env vars
// (VERIFIER_CHECKS, VERIFIER_STATE, VERIFIER_RESULTS) and the filesystem.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const CHECKS = process.env.VERIFIER_CHECKS ?? "checks";
const STATE = process.env.VERIFIER_STATE ?? "state";
const RESULTS = process.env.VERIFIER_RESULTS ?? "results";
const SELF = process.env.VERIFIER_CHECK_ID ?? "meta.liveness";

// How late past its own nextRunAt a check may be before we call it overdue —
// i.e. the scheduler isn't keeping up (slow checks hogging the sequential tick,
// or the loop is wedged). A few ticks of slack.
const OVERDUE_GRACE_MIN = 5;
const now = Date.now();

async function findDefs(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await findDefs(full)));
    else if (e.name.endsWith(".def.json")) out.push(JSON.parse(await readFile(full, "utf8")));
  }
  return out;
}

const readJson = async (p) => {
  try { return JSON.parse(await readFile(p, "utf8")); } catch { return null; }
};

async function hasAnyResult(checkId) {
  try {
    const names = await readdir(path.join(RESULTS, checkId));
    return names.some((n) => n.endsWith(".json") && !n.includes(".tmp-"));
  } catch { return false; }
}

async function main() {
  const defs = await findDefs(CHECKS);
  const silent = [];   // defined but never produced a result and never started
  const overdue = [];  // its nextRunAt passed long ago — the engine isn't running it

  for (const def of defs) {
    if (def.id === SELF) continue; // don't watch ourselves (avoids self-reference noise)

    const state = await readJson(path.join(STATE, `${def.id}.json`));
    if (!state?.lastRunStarted && !(await hasAnyResult(def.id))) {
      silent.push(def.id);
      continue;
    }
    if (state?.nextRunAt) {
      const lateMs = now - new Date(state.nextRunAt).getTime();
      if (lateMs > OVERDUE_GRACE_MIN * 60_000) {
        overdue.push({ id: def.id, lateMinutes: Math.round(lateMs / 60_000) });
      }
    }
    // No nextRunAt + has run before = a timer-less onInputChange/manual check,
    // intentionally idle until triggered. Not silent, not overdue.
  }

  const findings = { checked: defs.length - 1, silent, overdue };

  if (silent.length) {
    return {
      status: "fail",
      summary: `${silent.length} check(s) defined but never ran: ${silent.join(", ")}`,
      findings,
      nextRun: { inMinutes: 5 }, // re-check soon while something's wrong
    };
  }
  if (overdue.length) {
    return {
      status: "fail",
      summary: `${overdue.length} check(s) overdue past nextRunAt — scheduler not keeping up.`,
      findings,
      nextRun: { inMinutes: 5 },
    };
  }
  return {
    status: "pass",
    summary: `All ${defs.length - 1} checks live; none silent or overdue.`,
    findings,
    nextRun: { inMinutes: 5 }, // eats its own dog food: self-schedules the next sweep
  };
}

main()
  .then((r) => console.log(JSON.stringify(r)))
  .catch((e) => {
    console.log(JSON.stringify({ status: "error", summary: `Liveness watchdog failed: ${e.message}` }));
    process.exit(1);
  });
