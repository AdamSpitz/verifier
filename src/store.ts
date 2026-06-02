// store.ts — all file I/O. Directory-as-index: no mutable index file to corrupt.
//
// Layout:
//   results/<checkId>/<runId>.json      one self-contained Result each
//   artifacts/<checkId>/<runId>/...     bulky files referenced by that Result
//   state/<checkId>.json                one RunState each (mutable)
//
// Results are append-by-default; the pruner trims them per retention policy.
// State files are tiny and rewritten atomically (write temp, rename).

import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { getArtifactsDir, getResultsDir, getStateDir } from "./config.js";
import type { Result, RunState } from "./types.js";

/** ISO timestamps contain ':' which is illegal in some filenames; swap for '-'.
 *  Still lexically sortable, still human-readable. */
function tsToRunId(iso: string): string {
  return iso.replace(/:/g, "-");
}

export function newRunId(date = new Date()): string {
  return `${tsToRunId(date.toISOString())}-${randomBytes(4).toString("hex")}`;
}

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

/** Atomic write: temp file + rename. Rename is atomic on POSIX, so a crash
 *  never leaves a half-written file that the next read would choke on. */
async function writeAtomic(file: string, data: string): Promise<void> {
  const tmp = file + `.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, data, "utf8");
  await fs.rename(tmp, file);
}

export async function writeResult(checkId: string, result: Result): Promise<void> {
  const dir = path.join(getResultsDir(), checkId);
  await ensureDir(dir);
  const ts = result.timestamp ?? new Date().toISOString();
  const runId = result.runId ?? newRunId(new Date(ts));
  const file = path.join(dir, runId + ".json");
  // Self-contained: every field needed to interpret this result is inside it.
  await writeAtomic(file, JSON.stringify({ ...result, checkId, runId, timestamp: ts }, null, 2));
}

/** List a check's result files, newest first. The directory IS the index. */
export async function listResultFiles(checkId: string): Promise<string[]> {
  const dir = path.join(getResultsDir(), checkId);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return []; // never run yet
  }
  return names
    .filter((n) => n.endsWith(".json") && !n.includes(".tmp-"))
    .sort()        // lexical sort == chronological, because ISO timestamps
    .reverse()     // newest first
    .map((n) => path.join(dir, n));
}

export async function readResult(file: string): Promise<Result> {
  return JSON.parse(await fs.readFile(file, "utf8")) as Result;
}

/** Latest result for a check, or null if never run. */
export async function latestResult(checkId: string): Promise<Result | null> {
  const files = await listResultFiles(checkId);
  return files.length ? readResult(files[0]) : null;
}

export async function deleteResult(file: string): Promise<void> {
  const result = await readResult(file).catch(() => null);
  await fs.rm(file, { force: true });
  if (result?.checkId && result.runId) {
    await fs.rm(path.join(getArtifactsDir(), result.checkId, result.runId), { recursive: true, force: true });
  }
}

export async function readState(checkId: string): Promise<RunState> {
  try {
    return JSON.parse(await fs.readFile(path.join(getStateDir(), checkId + ".json"), "utf8"));
  } catch {
    return {}; // no state yet == never run
  }
}

export async function writeState(checkId: string, state: RunState): Promise<void> {
  const stateDir = getStateDir();
  await ensureDir(stateDir);
  await writeAtomic(path.join(stateDir, checkId + ".json"), JSON.stringify(state, null, 2));
}
