// types.ts — the contract shared by the harness and every check.
//
// The harness knows NOTHING about what a check does internally. It knows only:
//   - how to decide a check is due (Definition)
//   - how to run it (spawn `command`, read one Result JSON from stdout)
//   - how to route the Result (by `status`)
//
// All domain knowledge lives in checks/, never here.

/** Four-valued status. The distinction is "who needs to act":
 *  - pass:      ran fine, system is healthy. Ignore.
 *  - fail:      ran fine, the SYSTEM UNDER TEST is wrong. Page someone.
 *  - uncertain: ran fine, judgment is genuinely ambiguous. Queue for a smarter look.
 *  - error:     the CHECK ITSELF could not execute. A blind spot. Escalates if it persists.
 */
export type Status = "pass" | "fail" | "uncertain" | "error";

/** What a check prints to stdout. Exactly one of these, then exit 0.
 *  If a check exits non-zero, times out, or prints non-JSON, the harness
 *  manufactures an `error` Result on its behalf — a check can't hide by crashing. */
export interface Result {
  status: Status;
  /** One-line human-readable summary. Required — even a pass should say what it checked. */
  summary: string;
  /** Optional structured findings: anything the check wants to record or that a
   *  supervisor will read. Free-form on purpose. */
  findings?: unknown;
  /** Filled in by the harness, not the check. Checks may omit these. */
  checkId?: string;
  timestamp?: string;   // ISO 8601, when the harness recorded it
  durationMs?: number;  // wall-clock run time
}

/** When a check should run. Triggers are evaluated by the scheduler.
 *  Prefer event/deploy triggers over cron; cron is the fallback for drift. */
export type Trigger =
  | { type: "cron"; everyMinutes: number }
  | { type: "onChildChange"; debounceMinutes: number } // for supervisors
  | { type: "manual" };                                 // only run when asked

/** Retention policy, enforced by the pruner (which is itself just a check).
 *  Default keeps the latest result PLUS the latest non-pass within the window,
 *  so a transient failure doesn't vanish before you see it. */
export interface Retention {
  keep: number;       // how many recent results to keep regardless of status
  keepDays?: number;  // also drop anything older than this many days
}

/** How a supervisor rolls its children's statuses into its own.
 *  Declared per-supervisor because aggregation is domain-specific:
 *  money invariants use "anyFail"; doc-quality might use "fractionUncertain". */
export type RollupRule =
  | { type: "anyFail" }                              // one child fail => subtree fail
  | { type: "fractionUncertain"; threshold: number }; // > threshold uncertain => subtree uncertain

export interface Definition {
  id: string;                 // unique, also the results subdir name. No slashes.
  description: string;
  trigger: Trigger;
  retention: Retention;
  /** The command the harness spawns. Argv form (no shell) to avoid quoting hazards.
   *  e.g. ["tsx", "checks/money/supply-conservation.ts"] */
  command: string[];
  /** Parent supervisor id, or null for a top-level node. Forms the tree. */
  parent: string | null;
  /** Present iff this node is a supervisor. The harness passes the child ids
   *  to the supervisor command via env so the supervisor can read their results. */
  children?: string[];
  rollup?: RollupRule;
  /** Hard ceilings. Exceeding timeoutMs => the harness kills it and records `error`. */
  timeoutMs: number;
}

/** Dynamic state, kept separate from definitions so it can mutate without
 *  touching version-controlled config, and so a crash mid-run is recoverable. */
export interface RunState {
  lastRunStarted?: string;  // ISO 8601
  lastStatus?: Status;
  /** For onChildChange supervisors: timestamp of the newest child result we've
   *  already folded in, so we only re-run when a child is actually newer. */
  lastChildSeen?: string;
}
