// run.ts — one-shot: `tsx src/run.ts <checkId>`. Runs a single check now,
// regardless of trigger. For manual checks, debugging, and "I want to see this
// subtree's report right now". Writes the result and routes it like the loop would.

import { loadDefinitions } from "./loader.js";
import { runCheck } from "./runner.js";
import { route, dispatch } from "./router.js";
import { writeResult, writeState } from "./store.js";

async function main() {
  const id = process.argv[2];
  if (!id) { console.error("usage: run <checkId>"); process.exit(2); }

  const defs = await loadDefinitions();
  const def = defs.get(id);
  if (!def) { console.error(`No such check: ${id}`); process.exit(2); }

  const startedIso = new Date().toISOString();
  const result = await runCheck(def);
  result.timestamp = new Date().toISOString();

  await writeResult(def.id, result);
  await writeState(def.id, { lastRunStarted: startedIso, lastStatus: result.status });
  const r = await route(def, result);
  await dispatch(def, result, r);

  console.log(JSON.stringify(result, null, 2));
  process.exit(result.status === "fail" ? 1 : 0);
}

main();
