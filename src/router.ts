// router.ts — decide what (if anything) happens because of a Result.
// Routing is by "who needs to act", and crucially: an `error` that PERSISTS is
// a blind spot, so it escalates like a fail. A one-off error is just noise.

import { listResultFiles, readResult } from "./store.js";
import type { Definition, Result } from "./types.js";

/** How long a check may sit in `error` before we treat it as a real alert. */
const STALE_ERROR_MS = 60 * 60 * 1000; // 1h; tune per your cadence

export type Route = "ignore" | "queue" | "alert";

export async function route(def: Definition, result: Result): Promise<Route> {
  switch (result.status) {
    case "pass":
      return "ignore";
    case "fail":
      return "alert";
    case "uncertain":
      return "queue"; // quiet queue for a smarter look, not a page
    case "error":
      return (await hasBeenErroringFor(def.id, STALE_ERROR_MS)) ? "alert" : "queue";
  }
}

/** True if every result within the window is an error AND the oldest such error
 *  is older than `ms` — i.e. the check has been blind for a while, not a blip. */
async function hasBeenErroringFor(checkId: string, ms: number): Promise<boolean> {
  const files = await listResultFiles(checkId); // newest first
  if (!files.length) return false;
  let oldestErrorTs: number | null = null;
  for (const f of files) {
    const r = await readResult(f);
    if (r.status !== "error") break; // a non-error broke the streak
    oldestErrorTs = new Date(r.timestamp!).getTime();
  }
  return oldestErrorTs !== null && Date.now() - oldestErrorTs >= ms;
}

/** Replace the body with your real alerting (run a command, hit a webhook, etc).
 *  Kept dead-simple on purpose: alerting is itself just "do a side effect". */
export async function dispatch(def: Definition, result: Result, r: Route): Promise<void> {
  if (r === "ignore") return;
  const line = `[${r.toUpperCase()}] ${def.id}: ${result.summary}`;
  if (r === "alert") console.error(line);   // wire to your pager
  else console.warn(line);                  // wire to your quiet queue
}
