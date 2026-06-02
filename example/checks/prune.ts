// prune.ts — a CHECK that trims old results per each definition's retention.
// It eats the same dog food: scheduled like anything else, prints a Result.
//
// Rule: keep the newest `keep` results, PLUS the newest non-pass within the
// window (so a transient fail/error isn't erased before you've seen it),
// PLUS drop anything older than `keepDays` if set (but never below `keep`).

import { loadDefinitions } from "../src/loader.js";
import { listResultFiles, readResult, deleteResult } from "../src/store.js";
import type { Result } from "../src/types.js";

async function main() {
  const defs = await loadDefinitions();
  let deleted = 0, scanned = 0;

  for (const def of defs.values()) {
    const files = await listResultFiles(def.id); // newest first
    scanned += files.length;

    const keepSet = new Set<string>(files.slice(0, def.retention.keep));

    // Keep the newest non-pass anywhere in the list (failures are stickier).
    for (const f of files) {
      const r: Result = await readResult(f);
      if (r.status !== "pass") { keepSet.add(f); break; }
    }

    const cutoff = def.retention.keepDays
      ? Date.now() - def.retention.keepDays * 86_400_000
      : null;

    for (const f of files) {
      if (keepSet.has(f)) continue;
      if (cutoff !== null) {
        const r: Result = await readResult(f);
        const age = new Date(r.timestamp!).getTime();
        if (age >= cutoff) continue; // young enough to keep
      } else {
        continue; // no keepDays => only `keep`+sticky-non-pass survive; rest go
      }
      await deleteResult(f);
      deleted++;
    }
  }

  const result: Result = {
    status: "pass",
    summary: `Pruned ${deleted} result file(s) across ${defs.size} checks (${scanned} scanned).`,
  };
  console.log(JSON.stringify(result));
}

main().catch((e) => {
  console.log(JSON.stringify({ status: "error", summary: `Pruner failed: ${e.message}` }));
  process.exit(1);
});
