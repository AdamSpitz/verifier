#!/usr/bin/env node
// run.ts — one-shot: `verifier-run --workspace <dir> <checkId>`. Runs a single check now,
// regardless of trigger. For manual checks, debugging, and "I want to see this
// subtree's report right now". Writes the result and routes it like the loop would.

import { consumeWorkspaceFlag, setWorkspaceDir } from "./config.js";
import { loadDefinitions } from "./loader.js";
import { runCheck } from "./runner.js";
import { route, dispatch } from "./router.js";
import { newRunId, writeResult, writeState } from "./store.js";

async function main() {
  let args: string[] = [];
  try {
    args = consumeWorkspaceFlag(process.argv.slice(2));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }

  // Preferred: run --workspace <verification-workspace> <checkId>
  // Also allow: run <verification-workspace> <checkId>
  if (args.length >= 2) setWorkspaceDir(args.shift()!);
  const id = args[0];
  if (!id) {
    console.error("usage: run [--workspace <verification-workspace>] <checkId>\n   or: run <verification-workspace> <checkId>");
    process.exit(2);
  }

  const defs = await loadDefinitions();
  const def = defs.get(id);
  if (!def) {
    console.error(`No such check: ${id}`);
    process.exit(2);
  }

  const startedIso = new Date().toISOString();
  const runId = newRunId(new Date(startedIso));
  const result = await runCheck(def, runId);
  result.timestamp = new Date().toISOString();
  result.runId = runId;

  await writeResult(def.id, result);
  await writeState(def.id, { lastRunStarted: startedIso, lastStatus: result.status });
  const r = await route(def, result);
  await dispatch(def, result, r);

  console.log(JSON.stringify(result, null, 2));
  process.exit(result.status === "fail" ? 1 : 0);
}

main();
