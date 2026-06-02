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
  writeResult, writeState, readState, listResultFiles, readResult,
} from "./store.js";
import type { Definition, RunState } from "./types.js";
import { promises as fs } from "node:fs";

const TICK_MS = 30_000;                                   // how often we re-evaluate

async function isDue(def: Definition, state: RunState, now: number): Promise<boolean> {
  switch (def.trigger.type) {
    case "manual":
      return false; // only run via the one-shot CLI (run.ts)
    case "cron": {
      if (!state.lastRunStarted) return true;
      const elapsed = now - new Date(state.lastRunStarted).getTime();
      return elapsed >= def.trigger.everyMinutes * 60_000;
    }
    case "onInputChange": {
      // Due if any `check` input has a result newer than what we last folded in,
      // and we're past the debounce since our own last run.
      if (state.lastRunStarted) {
        const since = now - new Date(state.lastRunStarted).getTime();
        if (since < def.trigger.debounceMinutes * 60_000) return false;
      }
      const newest = await newestInputTimestamp(def);
      if (!newest) return false;
      return !state.lastInputSeen || newest > state.lastInputSeen;
    }
  }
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
  const result = await runCheck(def);
  result.timestamp = result.timestamp ?? new Date().toISOString();

  await writeResult(def.id, result);

  const newState: RunState = { lastRunStarted: startedIso, lastStatus: result.status };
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
