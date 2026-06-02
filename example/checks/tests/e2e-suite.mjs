// checks/tests/e2e-suite.mjs — EXAMPLE wrapper turning an existing test suite
// into a check. This is how your unit/integration/e2e tests join the system
// WITHOUT being rewritten: just translate exit code -> status.
//
// Self-contained: the only import is a Node builtin (node:child_process), never
// the verifier repo.

import { spawn } from "node:child_process";

function runSuite() {
  return new Promise((resolve) => {
    // Replace with your real command, e.g. ["vitest", "run", "--reporter=dot", "e2e"]
    const child = spawn("vitest", ["run", "e2e"], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) =>
      resolve({ status: "error", summary: `Could not launch test runner: ${e.message}` }),
    );
    child.on("close", (code) => {
      if (code === 0) resolve({ status: "pass", summary: "e2e suite passed." });
      else resolve({
        status: "fail",
        summary: `e2e suite failed (exit ${code}).`,
        findings: { tail: (out + err).slice(-3000) },
      });
    });
  });
}

runSuite().then((r) => console.log(JSON.stringify(r)));
