// inputs.ts — resolving a check's declared inputs, and reading them back.
//
// Two halves of one contract:
//   - resolveInputs(def)  runs in the HARNESS (runner.ts). It turns each declared
//     Input into a ResolvedInput by fetching the data the formal kinds describe.
//   - readInputs()        runs inside a CHECK. It parses what the harness delivered
//     via the VERIFIER_INPUTS env var. (Optional convenience — a check may also
//     just JSON.parse(process.env.VERIFIER_INPUTS) itself.)
//
// The harness only knows how to resolve the FORMAL kinds (check, file). `params`
// and `open` are passed through verbatim — their meaning belongs to the check.

import { promises as fs } from "node:fs";
import path from "node:path";
import { getWorkspaceDir } from "./config.js";
import { latestResult } from "./store.js";
import type { Definition, Input, ResolvedInput } from "./types.js";

export async function resolveInputs(def: Definition): Promise<ResolvedInput[]> {
  const out: ResolvedInput[] = [];
  for (const input of def.inputs ?? []) out.push(await resolveOne(input));
  return out;
}

async function resolveOne(input: Input): Promise<ResolvedInput> {
  switch (input.kind) {
    case "check":
      return { ...input, result: await latestResult(input.id) };
    case "file": {
      const full = path.resolve(getWorkspaceDir(), input.path);
      let content: string | null = null;
      try { content = await fs.readFile(full, "utf8"); } catch { content = null; }
      return { ...input, content };
    }
    case "params":
    case "open":
      return input; // delivered verbatim; the check interprets it
  }
}

/** The check-input ids a check depends on — the edges of the supervision DAG.
 *  Used by the scheduler for ordering and the onInputChange trigger. */
export function checkInputIds(def: Definition): string[] {
  return (def.inputs ?? []).filter((i) => i.kind === "check").map((i) => i.id);
}

// ---- check-side helpers (imported by your check scripts, optional) ----------

/** Parse the inputs the harness delivered to this check. */
export function readInputs(): ResolvedInput[] {
  const raw = process.env.VERIFIER_INPUTS;
  if (!raw) return [];
  try { return JSON.parse(raw) as ResolvedInput[]; } catch { return []; }
}

/** Convenience: just the resolved `check` inputs (a supervisor's workers). */
export function workerResults(inputs = readInputs()) {
  return inputs.filter((i): i is Extract<ResolvedInput, { kind: "check" }> => i.kind === "check");
}

/** Convenience: the first `params` input's data (where a rollup rule, thresholds,
 *  etc. typically live). Returns undefined if there is none. */
export function params<T = unknown>(inputs = readInputs()): T | undefined {
  const p = inputs.find((i) => i.kind === "params");
  return p ? ((p as { data: T }).data) : undefined;
}
