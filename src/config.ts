// config.ts — resolves the per-project verifier workspace.
//
// The harness code can live anywhere (installed in PATH, checked out in its own
// repo, etc.). The workspace is the project-specific directory that contains:
//   checks/   definitions and check scripts
//   results/   append-only result history
//   artifacts/ bulky per-run files referenced by results
//   state/     mutable run state + heartbeat

import path from "node:path";

let workspaceDir = process.env.VERIFIER_WORKSPACE
  ? path.resolve(process.env.VERIFIER_WORKSPACE)
  : process.cwd();

export function setWorkspaceDir(dir: string): void {
  workspaceDir = path.resolve(dir);
  process.env.VERIFIER_WORKSPACE = workspaceDir;
}

export function getWorkspaceDir(): string {
  return workspaceDir;
}

export function workspacePath(...parts: string[]): string {
  return path.join(workspaceDir, ...parts);
}

export function getChecksDir(): string {
  return process.env.VERIFIER_CHECKS
    ? path.resolve(process.env.VERIFIER_CHECKS)
    : workspacePath("checks");
}

export function getResultsDir(): string {
  return process.env.VERIFIER_RESULTS
    ? path.resolve(process.env.VERIFIER_RESULTS)
    : workspacePath("results");
}

export function getArtifactsDir(): string {
  return process.env.VERIFIER_ARTIFACTS
    ? path.resolve(process.env.VERIFIER_ARTIFACTS)
    : workspacePath("artifacts");
}

export function getStateDir(): string {
  return process.env.VERIFIER_STATE
    ? path.resolve(process.env.VERIFIER_STATE)
    : workspacePath("state");
}

export function getHeartbeatPath(): string {
  return process.env.VERIFIER_HEARTBEAT
    ? path.resolve(process.env.VERIFIER_HEARTBEAT)
    : workspacePath("state", "heartbeat");
}

export function consumeWorkspaceFlag(argv: string[]): string[] {
  const out = [...argv];
  const i = out.findIndex((arg) => arg === "--workspace" || arg === "-w");
  if (i === -1) return out;
  const value = out[i + 1];
  if (!value) throw new Error("--workspace requires a directory argument");
  setWorkspaceDir(value);
  out.splice(i, 2);
  return out;
}
