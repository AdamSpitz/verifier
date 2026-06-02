// runner.ts — run ONE check. Spawns its command, enforces a timeout, parses
// the single Result it prints. This is the only place the harness touches a
// check, and it never branches on what the check does. A check that hangs,
// crashes, or prints garbage becomes a clean `error` Result — it cannot hide.

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { getArtifactsDir, getChecksDir, getResultsDir, getStateDir, getWorkspaceDir } from "./config.js";
import { resolveInputs } from "./inputs.js";
import type { Definition, Result } from "./types.js";

export async function runCheck(def: Definition, runId: string): Promise<Result> {
  const started = Date.now();
  const [cmd, ...args] = def.command;

  const artifactsRoot = getArtifactsDir();
  const artifactsDir = path.join(artifactsRoot, def.id, runId);
  await fs.mkdir(artifactsDir, { recursive: true });

  // Resolve declared inputs (read child results, files, etc.) BEFORE spawning,
  // so the check receives its inputs as data and needs no harness imports.
  const inputs = await resolveInputs(def);

  return await new Promise<Result>((resolve) => {
    const child = spawn(cmd, args, {
      // Run check commands from the project-specific workspace so definitions can
      // use simple relative paths like ["tsx", "checks/foo.ts"]. Pass identity +
      // resolved directories + resolved inputs via env so checks need no arg-parsing.
      cwd: getWorkspaceDir(),
      env: {
        ...process.env,
        VERIFIER_WORKSPACE: getWorkspaceDir(),
        VERIFIER_CHECKS: getChecksDir(),
        VERIFIER_RESULTS: getResultsDir(),
        VERIFIER_ARTIFACTS: artifactsRoot,
        VERIFIER_ARTIFACTS_DIR: artifactsDir,
        VERIFIER_STATE: getStateDir(),
        VERIFIER_CHECK_ID: def.id,
        VERIFIER_RUN_ID: runId,
        VERIFIER_INPUTS: JSON.stringify(inputs),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (r: Result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...r, runId, durationMs: Date.now() - started });
    };

    // Hard ceiling. A confused LLM check can't burn the wallet forever.
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({
        status: "error",
        summary: `Check timed out after ${def.timeoutMs}ms and was killed.`,
        findings: { stderrTail: stderr.slice(-2000) },
      });
    }, def.timeoutMs);

    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));

    child.on("error", (err) =>
      finish({ status: "error", summary: `Could not spawn check: ${err.message}` }),
    );

    child.on("close", (code) => {
      if (settled) return;
      if (code !== 0) {
        return finish({
          status: "error",
          summary: `Check exited with code ${code}.`,
          findings: { stderrTail: stderr.slice(-2000) },
        });
      }
      const parsed = parseResult(stdout);
      finish(
        parsed ?? {
          status: "error",
          summary: "Check exited 0 but did not print a valid Result JSON.",
          findings: { stdoutTail: stdout.slice(-2000) },
        },
      );
    });
  });
}

/** Accept the last JSON object printed (lets checks log freely to stdout before
 *  the result, though stderr is the better place for logs). Returns null if no
 *  valid Result with a known status is found. */
function parseResult(stdout: string): Result | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  // Try whole-stdout first (the clean case), then fall back to last line.
  for (const candidate of [trimmed, trimmed.split("\n").at(-1) ?? ""]) {
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj.status === "string" &&
          ["pass", "fail", "uncertain", "error"].includes(obj.status) &&
          typeof obj.summary === "string") {
        return obj as Result;
      }
    } catch { /* try next */ }
  }
  return null;
}
