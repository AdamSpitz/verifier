// types.ts — the contract shared by the harness and every check.
//
// The harness knows NOTHING about what a check does internally. It knows only:
//   - how to decide a check is due (Definition.trigger)
//   - what the check needs in order to run (Definition.inputs) and how to resolve it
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
export interface Artifact {
  /** Stable label for humans and supervisors, e.g. "screenshot" or "trace". */
  name: string;
  /** Workspace-relative path to the file, normally artifacts/<checkId>/<runId>/<file>. */
  path: string;
  /** Optional media type for viewers or downstream tooling. */
  mimeType?: string;
  /** Optional human explanation of what this file shows. */
  description?: string;
}

export interface Result {
  status: Status;
  /** One-line human-readable summary. Required — even a pass should say what it checked. */
  summary: string;
  /** Optional structured findings: anything the check wants to record or that a
   *  supervisor will read. Free-form on purpose. */
  findings?: unknown;
  /** Optional bulky/debuggable evidence files produced by this run. Checks should
   *  write them inside VERIFIER_ARTIFACTS_DIR and report workspace-relative paths. */
  artifacts?: Artifact[];
  /** Filled in by the harness: unique per-check run id, also the artifacts subdir. */
  runId?: string;
  /** The run's own opinion about when it should next auto-run. The harness
   *  computes the absolute time as runFinished + inMinutes, so a manual run
   *  between now and then naturally pushes the deadline back to "inMinutes from
   *  THEN". Omit to fall back to the def's `trigger` default; "manual" means
   *  "don't auto-run me, I'll be triggered by hand or by an input change".
   *  Ignored when status is `error` — a check that couldn't run can't be trusted
   *  to schedule its own retry, so the harness owns that (see scheduler). */
  nextRun?: { inMinutes: number } | "manual";
  /** Filled in by the harness, not the check. Checks may omit these. */
  checkId?: string;
  timestamp?: string;   // ISO 8601, when the harness recorded it
  durationMs?: number;  // wall-clock run time
}

/** When a check should run. Triggers are evaluated by the scheduler.
 *  Prefer event/deploy triggers over cron; cron is the fallback for drift. */
export type Trigger =
  | { type: "cron"; everyMinutes: number }
  | { type: "onInputChange"; debounceMinutes: number } // re-run when a `check` input is newer
  | { type: "manual" };                                 // only run when asked

/** What a check consumes in order to run. This is the heart of the model:
 *  a check — leaf OR supervisor — is just a function of its declared inputs.
 *
 *  There is no separate "supervisor" type. A supervisor is simply a check whose
 *  inputs include the outputs of OTHER checks (`kind: "check"`). The hierarchy
 *  (which manager summarizes which workers) emerges from those check-inputs; it
 *  is a DAG, so one worker may feed more than one supervisor.
 *
 *  Three categories, increasingly general:
 *   - `check`  : a formally-resolved read of another check's latest Result.
 *   - `file`   : a formally-resolved read of a file in the workspace.
 *   - `params` : static configuration data the check needs, carried in the def.
 *   - `open`   : the escape hatch. The harness passes it through verbatim and the
 *                check decides what it means (e.g. "go read this URL yourself").
 *                Use a formal kind when one fits; reach for `open` when none does.
 */
export type Input = CheckInput | FileInput | ParamsInput | OpenInput;

export interface CheckInput {
  kind: "check";
  id: string;          // another check whose latest Result becomes this input
  role?: string;       // optional label for the consuming check's own use
}
export interface FileInput {
  kind: "file";
  path: string;        // relative to the workspace
  as?: string;         // optional label
}
export interface ParamsInput {
  kind: "params";
  data: unknown;       // static config (e.g. a rollup rule, thresholds, an endpoint)
}
export interface OpenInput {
  kind: "open";
  /** Anything. The harness does not interpret it; it is delivered verbatim. */
  [key: string]: unknown;
}

/** Inputs after the harness has resolved them, as delivered to the check
 *  (JSON in the VERIFIER_INPUTS env var). Formal kinds gain their fetched data;
 *  `params` and `open` pass through unchanged. */
export type ResolvedInput =
  | (CheckInput & { result: Result | null })
  | (FileInput & { content: string | null })
  | ParamsInput
  | OpenInput;

/** Retention policy, enforced by the pruner (which is itself just a check).
 *  Default keeps the latest result PLUS the latest non-pass within the window,
 *  so a transient failure doesn't vanish before you see it. */
export interface Retention {
  keep: number;       // how many recent results to keep regardless of status
  keepDays?: number;  // also drop anything older than this many days
}

export interface Definition {
  id: string;                 // unique, also the results subdir name. No slashes.
  description: string;
  trigger: Trigger;
  retention: Retention;
  /** The command the harness spawns. Argv form (no shell) to avoid quoting hazards.
   *  A check is any program that prints one Result JSON and exits — language-agnostic.
   *  e.g. ["node", "checks/money/supply-conservation.mjs"] or ["python3", "..."] */
  command: string[];
  /** What this check reads. Empty/omitted for a pure leaf that looks at the live
   *  system directly. A supervisor lists its workers here as `kind: "check"`. */
  inputs?: Input[];
  /** Hard ceilings. Exceeding timeoutMs => the harness kills it and records `error`. */
  timeoutMs: number;
}

/** Dynamic state, kept separate from definitions so it can mutate without
 *  touching version-controlled config, and so a crash mid-run is recoverable. */
export interface RunState {
  lastRunStarted?: string;  // ISO 8601
  lastStatus?: Status;
  /** When this check is next due to auto-run, computed by the harness after each
   *  run from the Result's `nextRun` (or the def's `trigger` as fallback). Cadence
   *  is emergent under self-scheduling, so this is the single inspectable answer to
   *  "when will this run next" — read it to debug "why didn't this run?".
   *  Undefined means "no timer" (manual, or an onInputChange check with no fallback);
   *  such checks run only on input change or by hand. */
  nextRunAt?: string;       // ISO 8601
  /** For onInputChange checks: timestamp of the newest `check`-input result we've
   *  already folded in, so we only re-run when an input is actually newer. */
  lastInputSeen?: string;
}
