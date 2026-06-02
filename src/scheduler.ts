#!/usr/bin/env node
// scheduler.ts — the only long-running process. A dumb loop:
//   read definitions + state + clock  ->  what's due?  ->  run it  ->  write result, state, route
// Sequential by default (legible, reproducible). A bounded pool is a later option.
//
// Crash-safety: state is written AFTER the result. If we die mid-run, on restart
// we simply re-run a due check. Checks are read-only and idempotent, so that's safe.

import { consumeWorkspaceFlag, getHeartbeatPath, getStateDir, setWorkspaceDir } from "./config.js";
import { loadDefinitions } from "./loader.js";
import { checkInputIds } from "./inputs.js";
import { runCheck } from "./runner.js";
import { route, dispatch } from "./router.js";
import {
  newRunId, writeResult, writeState, readState, listResultFiles, readResult,
} from "./store.js";
import type { Definition, Result, RunState } from "./types.js";
import { promises as fs } from "node:fs";

const TICK_MS = 30_000;                                   // how often we re-evaluate

// Self-scheduling: each run decides when it next wants to run (Result.nextRun),
// and the harness records that absolute time in state.nextRunAt. So due-ness is,
// at its core, one timestamp compare — the same for cron, adaptive backoff, and
// LLM-judgment cadence alike. `onInputChange` stays as a PUSH optimization on top:
// we never rely on it exclusively (the timer above is the floor), it just lets a
// supervisor react in the same tick a child changes.
const ERROR_RETRY_MINUTES = 5;          // harness-owned retry: a blind spot must never go silent
const MIN_OFFSET_MINUTES = 1;           // clamp self-scheduling so a buggy check can't busy-loop...
const MAX_OFFSET_MINUTES = 60 * 24 * 30; // ...or schedule itself a month+ into silence

async function isDue(def: Definition, state: RunState, now: number): Promise<boolean> {
  // First run: seed everything except manual (manual waits for the one-shot CLI).
  if (!state.lastRunStarted) return def.trigger.type !== "manual";

  // Primary, universal rule: the self-scheduled time has arrived. (A future
  // nextRunAt doesn't end the check — an onInputChange push below may still fire.)
  if (state.nextRunAt && now >= new Date(state.nextRunAt).getTime()) return true;

  // No nextRunAt at all but a timer-based trigger => due. Covers state written
  // before self-scheduling existed (migration); self-heals on the next run.
  if (!state.nextRunAt && def.trigger.type === "cron") return true;

  // Push optimization: a `check` input changed (including a child flipping to
  // error) since we last folded it in, past our debounce. Never the only path.
  if (def.trigger.type === "onInputChange") {
    const since = now - new Date(state.lastRunStarted).getTime();
    if (since < def.trigger.debounceMinutes * 60_000) return false;
    const newest = await newestInputTimestamp(def);
    return !!newest && (!state.lastInputSeen || newest > state.lastInputSeen);
  }
  return false;
}

/** Decide when a check next auto-runs. The check gets a vote (result.nextRun);
 *  the harness has the final say in the one case the check can't be trusted: it
 *  errored, so it never reliably told us when to retry — we retry on our own. */
function computeNextRunAt(def: Definition, result: Result, finishedMs: number): string | undefined {
  if (result.status === "error") {
    return new Date(finishedMs + ERROR_RETRY_MINUTES * 60_000).toISOString();
  }
  const ask = result.nextRun;
  if (ask === "manual") return undefined;
  if (ask) {
    const m = Math.min(MAX_OFFSET_MINUTES, Math.max(MIN_OFFSET_MINUTES, ask.inMinutes));
    return new Date(finishedMs + m * 60_000).toISOString();
  }
  // No vote → fall back to the def's default trigger. cron => its interval;
  // onInputChange/manual are timer-less (driven by input change or by hand).
  if (def.trigger.type === "cron") {
    return new Date(finishedMs + def.trigger.everyMinutes * 60_000).toISOString();
  }
  return undefined;
}

async function newestInputTimestamp(def: Definition): Promise<string | null> {
  let newest: string | null = null;
  for (const inputId of checkInputIds(def)) {
    const files = await listResultFiles(inputId); // newest first
    if (files.length) {
      const r = await readResult(files[0]);
      if (r.timestamp && (!newest || r.timestamp > newest)) newest = r.timestamp;
    }
  }
  return newest;
}

async function runOne(def: Definition): Promise<void> {
  const startedIso = new Date().toISOString();
  const runId = newRunId(new Date(startedIso));
  const result = await runCheck(def, runId);
  result.timestamp = result.timestamp ?? new Date().toISOString();
  result.runId = runId;

  await writeResult(def.id, result);

  const newState: RunState = {
    lastRunStarted: startedIso,
    lastStatus: result.status,
    nextRunAt: computeNextRunAt(def, result, Date.now()),
  };
  if (def.trigger.type === "onInputChange") {
    newState.lastInputSeen = (await newestInputTimestamp(def)) ?? undefined;
  }
  await writeState(def.id, newState);

  const r = await route(def, result);
  await dispatch(def, result, r);
}

export async function tick(): Promise<void> {
  const defs = await loadDefinitions();
  const now = Date.now();
  // Run a check AFTER the checks it consumes, so a supervisor folds in fresh
  // input results within the same tick: topological order over the input DAG.
  const ordered = topoOrder(defs);
  for (const def of ordered) {
    const state = await readState(def.id);
    if (await isDue(def, state, now)) {
      try {
        await runOne(def);
      } catch (err) {
        // The harness itself hiccuped on this check — record it as error, keep going.
        await writeResult(def.id, {
          status: "error",
          summary: `Harness error running check: ${(err as Error).message}`,
          timestamp: new Date().toISOString(),
        });
      }
    }
  }
}

/** Topological sort: every check's inputs come before it. The loader has already
 *  guaranteed there are no cycles, so a simple post-order DFS suffices. */
function topoOrder(defs: Map<string, Definition>): Definition[] {
  const ordered: Definition[] = [];
  const done = new Set<string>();
  const visit = (id: string) => {
    if (done.has(id)) return;
    done.add(id);
    const def = defs.get(id);
    if (!def) return;
    for (const inputId of checkInputIds(def)) visit(inputId);
    ordered.push(def);
  };
  for (const id of defs.keys()) visit(id);
  return ordered;
}

async function main(): Promise<void> {
  let args: string[] = [];
  try {
    args = consumeWorkspaceFlag(process.argv.slice(2));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
  // Preferred: scheduler --workspace <verification-workspace>
  // Also allow: scheduler <verification-workspace>
  if (args[0]) setWorkspaceDir(args[0]);

  // eslint-disable-next-line no-constant-condition
  while (true) {
    await tick();
    await fs.mkdir(getStateDir(), { recursive: true }).catch(() => {});
    await fs.writeFile(getHeartbeatPath(), new Date().toISOString()).catch(() => {});
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

// Run as a process: `tsx src/scheduler.ts`
main().catch((e) => { console.error("Scheduler died:", e); process.exit(1); });
