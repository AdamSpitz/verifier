// checks/prune.mjs — a CHECK that trims old results per each definition's
// retention policy. It eats the same dog food: scheduled like anything else,
// prints a Result.
//
// Self-contained: it introspects the harness's storage purely through the
// documented env vars (VERIFIER_CHECKS, VERIFIER_RESULTS, VERIFIER_ARTIFACTS)
// and the filesystem — no imports from the verifier repo.
//
// Rule: keep the newest `keep` results, PLUS the newest non-pass (so a transient
// fail/error isn't erased before you've seen it), PLUS drop anything older than
// `keepDays` if set (but never below `keep`).

import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";

const CHECKS = process.env.VERIFIER_CHECKS ?? "checks";
const RESULTS = process.env.VERIFIER_RESULTS ?? "results";
const ARTIFACTS = process.env.VERIFIER_ARTIFACTS ?? "artifacts";

async function findDefs(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await findDefs(full)));
    else if (e.name.endsWith(".def.json")) out.push(JSON.parse(await readFile(full, "utf8")));
  }
  return out;
}

// Result files for a check, newest first (ISO timestamps sort lexically).
async function resultFiles(checkId) {
  const dir = path.join(RESULTS, checkId);
  let names;
  try { names = await readdir(dir); } catch { return []; }
  return names
    .filter((n) => n.endsWith(".json") && !n.includes(".tmp-"))
    .sort().reverse()
    .map((n) => path.join(dir, n));
}

async function main() {
  const defs = await findDefs(CHECKS);
  let deleted = 0, scanned = 0;

  for (const def of defs) {
    const files = await resultFiles(def.id);
    scanned += files.length;

    const keepSet = new Set(files.slice(0, def.retention.keep));
    // Keep the newest non-pass anywhere in the list (failures are stickier).
    for (const f of files) {
      const r = JSON.parse(await readFile(f, "utf8"));
      if (r.status !== "pass") { keepSet.add(f); break; }
    }

    const cutoff = def.retention.keepDays ? Date.now() - def.retention.keepDays * 86_400_000 : null;
    for (const f of files) {
      if (keepSet.has(f)) continue;
      if (cutoff !== null) {
        const r = JSON.parse(await readFile(f, "utf8"));
        if (new Date(r.timestamp).getTime() >= cutoff) continue; // young enough
      } else {
        continue; // no keepDays => only `keep`+sticky-non-pass survive; rest go
      }
      const r = JSON.parse(await readFile(f, "utf8"));
      await rm(f, { force: true });
      if (r.checkId && r.runId) {
        await rm(path.join(ARTIFACTS, r.checkId, r.runId), { recursive: true, force: true });
      }
      deleted++;
    }
  }

  console.log(JSON.stringify({
    status: "pass",
    summary: `Pruned ${deleted} result file(s) across ${defs.length} checks (${scanned} scanned).`,
  }));
}

main().catch((e) => {
  console.log(JSON.stringify({ status: "error", summary: `Pruner failed: ${e.message}` }));
  process.exit(1);
});
