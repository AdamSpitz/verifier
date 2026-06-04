---
name: using-verifier
description: Write and wire up "checks" for the verifier harness — a graph of stateless, subprocess-emits-JSON health checks for an ongoing system. Use when adding/editing verification checks, supervisors, inputs, triggers, or retention for a project that uses verifier, or when asked to "add a check", "verify X is healthy", "page me if Y breaks".
---

# Using the `verifier` harness

`verifier` is a tiny harness for continuously verifying that a complex system is healthy. Your work is writing **checks** in this project's *verification workspace*.

## The one idea

Everything is a **check**: a command the harness spawns that prints exactly **one `Result` JSON object to stdout, then exits**. The harness knows only what a check *needs* (its `inputs`), how to run it, and how to route its result by `status`.

**There is no separate "supervisor" type.** A supervisor is just a check whose **inputs include the outputs of other checks**:

- A **leaf** check's inputs are the live system (an RPC read, an HTTP fetch, a test run, an LLM judgment). It usually declares no `inputs` and just looks directly.
- A **supervisor** check's inputs are its workers' latest results (declared as `kind: "check"` inputs), plus anything else it needs.

The hierarchy — which manager summarizes which workers — *emerges* from the `check` inputs. It's a **DAG**, so one worker can report to more than one supervisor. No shared state, no agent framework, no ongoing processes: each check is a fresh, stateless evaluation that reads its declared inputs and emits a verdict.

## The Result contract

Print one JSON object then exit. The four statuses are distinguished by **who needs to act**:

```json
{ "status": "pass" | "fail" | "uncertain" | "error", "summary": "one line", "nextRun": undefined | { "inMinutes": numberOfMinutes }, "findings": <anything>, "artifacts": [<artifact>] }
```

| status | meaning | what the harness does |
|--------|---------|-----------------------|
| `pass` | ran fine, system healthy | ignored |
| `fail` | ran fine, the **system under test** is wrong | **alerts/pages** |
| `uncertain` | ran fine, judgment is genuinely ambiguous; wants a smarter/wider look | queued (quiet) |
| `error` | the **check itself** couldn't run — a blind spot | queued, **escalates to alert if it persists** |

A check may add optional **`artifacts`** for bulky per-run files (see Artifacts) and optional **`nextRun`** to say when it wants to run again (see Triggers & self-scheduling).

Get these right when writing a check:
- A breach of the system is **`fail`**. The check being unable to determine the answer (RPC down, LLM returned garbage, missing data) is **`error`**, never `pass`. Never paper over uncertainty as `pass`.
- If your check **exits non-zero, times out, or prints non-JSON, the harness manufactures an `error` for you.** A check cannot hide by crashing — `process.exit(1)` on an unexpected throw is fine.
- Log to **stderr**, never stdout — stdout is reserved for the single Result JSON.

### Status vs. severity

Use `status` for harness routing: should this page, queue, or be ignored? Use structured fields inside `findings` for the richer semantics humans and supervisors need: severity, confidence, evidence, owner, affected area, skipped scope, etc.

A useful finding shape is:

```json
{
  "severity": "blocker" | "high" | "medium" | "low" | "info",
  "confidence": "high" | "medium" | "low",
  "area": "onboarding",
  "title": "No clear way for a donor to start funding",
  "evidence": ["quote, path, screenshot artifact name, log excerpt, etc."],
  "recommendation": "Add an obvious primary CTA on the project page."
}
```

Examples:
- `status: "fail"` with a `severity: "blocker"` finding means the system is concretely wrong and needs action now.
- `status: "uncertain"` with a possible-high-severity finding means the check ran, found concerning evidence, but needs a smarter/wider look before paging as a definite breach.
- `status: "pass"` should still say what was actually examined; don't imply unbounded coverage.

## Artifacts — per-run files for bulky evidence

Use artifacts for files that are useful to inspect but too bulky or awkward for `findings`: screenshots, traces, raw logs, LLM transcripts, downloaded payloads, diffs, etc. The harness creates a unique directory for every run before spawning the check:

```text
VERIFIER_RUN_ID=2026-06-02T12-34-56.789Z-a8f3c91b
VERIFIER_ARTIFACTS_DIR=/path/to/workspace/artifacts/<checkId>/<runId>
```

Write files only inside `VERIFIER_ARTIFACTS_DIR`, then list them in the Result using workspace-relative paths:

```json
{
  "status": "fail",
  "summary": "Checkout flow returned 500.",
  "artifacts": [
    {
      "name": "screenshot",
      "path": "artifacts/web.checkout/2026-06-02T12-34-56.789Z-a8f3c91b/screenshot.png",
      "mimeType": "image/png",
      "description": "Browser state after submitting checkout"
    },
    {
      "name": "network-log",
      "path": "artifacts/web.checkout/2026-06-02T12-34-56.789Z-a8f3c91b/network.json",
      "mimeType": "application/json"
    }
  ]
}
```

Artifact fields: `name` and `path` are required by convention; `mimeType` and `description` are optional. Each run gets its own directory, so there are no filename conflicts or overwrites between runs. When retention deletes a result, it should delete the matching `artifacts/<checkId>/<runId>/` directory too.

## A check is two files

For a check `checks/<area>/<name>.mjs`, you write a script **and** a definition.

A check is an **independent program that lives in your project**, not in the verifier repo. It imports **nothing** from the harness — it just reads env vars and prints one Result JSON. So it can be written in **any language** (the `command` is just argv). The examples are plain `.mjs` run with `node`: **no build step, no `tsx`, no dependency.** A bash or Python script that prints the Result shape is equally valid.

### 1. The script — `checks/<area>/<name>.mjs` (a leaf)

```js
// Prints ONE Result to stdout, exits 0. Logs go to stderr.
async function main() {
  const ok = await checkSomething();             // look at the live system
  if (!ok) {
    return { status: "fail", summary: "Concretely what is wrong", findings: { /* evidence */ } };
  }
  return { status: "pass", summary: "What you actually verified" };
}

main()
  .then((r) => console.log(JSON.stringify(r)))
  .catch((e) => {
    // Couldn't even run => error (a blind spot), NOT fail (a breach).
    console.log(JSON.stringify({ status: "error", summary: `Could not run: ${e.message}` }));
    process.exit(1);
  });
```

Use the `.mjs` extension so the file is always an ES module regardless of your
project's `package.json` — "drop it in and `node` runs it." Prefer TypeScript with
types while authoring? Run it with `tsx` instead (`["tsx", "...ts"]`) — that also
needs no build step, but it does add `tsx` as a dependency.

### 2. The definition — `checks/<area>/<name>.def.json`

Pure data (no logic). The harness loads every `*.def.json` recursively.

```json
{
  "id": "area.name",
  "description": "Human-readable: what invariant this guards.",
  "trigger": { "type": "cron", "everyMinutes": 5 },
  "retention": { "keep": 1, "keepDays": 7 },
  "command": ["node", "checks/area/name.mjs"],
  "timeoutMs": 30000
}
```

Field rules:
- **`id`** — globally unique, no `/` or `..`. Convention: `area.name`. Also the results subdir name.
- **`command`** — argv array (no shell), run with `cwd` = the workspace, so paths are relative to the workspace. Any executable: `["node", "..."]`, `["python3", "..."]`, `["bash", "..."]`, `["tsx", "...ts"]`.
- **`inputs`** — what this check reads (see below). Omit for a pure leaf.
- **`timeoutMs`** — hard ceiling; exceeding it = killed and recorded as `error`. Set generously for LLM/network checks.

## Inputs — the heart of the model

A check declares what it reads in `inputs`. The harness **resolves each input before spawning** and delivers them all as JSON in the `VERIFIER_INPUTS` env var. Four kinds, increasingly general:

```json
{ "kind": "check",  "id": "money.supply", "role": "worker" }   // another check's latest Result
{ "kind": "file",   "path": "contracts/Token.sol", "as": "token" }  // a workspace file
{ "kind": "params", "data": { "rollup": { "type": "anyFail" } } }   // static config the check needs
{ "kind": "open",   "url": "https://...", "note": "fetch this yourself" }  // escape hatch, verbatim
```

- **`check`** — resolved to `{ ...input, result: <latest Result or null> }`. These inputs are also the **edges of the supervision DAG** (they drive the `onInputChange` trigger and run-ordering).
- **`file`** — resolved to `{ ...input, content: <string or null> }`.
- **`params`** — passed through verbatim. Where a rollup rule, thresholds, an endpoint, a prompt scope, an LLM model choice, or a validation-pass definition lives.
- **`open`** — passed through verbatim; the harness does not interpret it. The check decides what it means. Reach for this only when no formal kind fits; prefer a formal kind for clarity.

For fuzzy, LLM-driven, or agent-driven checks, be explicit about the scope in
`params` or in a prompt file included as a `file` input. The point is not to make
scope a harness primitive; it is to keep open-ended reviews comparable over time
and legible to supervisors. Example params:

```json
{
  "kind": "params",
  "data": {
    "surface": "LazyGiving project creation and funding",
    "persona": "non-crypto donor",
    "depth": "light confidence pass",
    "taskKind": "big-picture-thinking",
    "expectedReport": "Markdown report with blockers, confusions, skipped areas, and evidence"
  }
}
```

Prefer specifying a **task-kind** over a hardcoded model string. If a
`pi-model-router` (or equivalent) is on PATH, resolve the actual model at run
time with `pi-model-router <taskKind>` — e.g. `big-picture-thinking` /
`clear-communication` for adversarial review and judgment passes, the
`*-coding` kinds for code work. Routing by kind keeps checks correct as the
underlying model table evolves, and lets one knob retune every check at once.
Allow an explicit-model env override for pinning when you need reproducibility.
(See `commonality`'s `meta.llm-check-review` for a worked example.)

Reading inputs inside a check is just parsing an env var — no harness import:

```js
const inputs = JSON.parse(process.env.VERIFIER_INPUTS ?? "[]");
const workers = inputs.filter((i) => i.kind === "check");   // resolved child results
```

```python
import json, os
inputs = json.loads(os.environ.get("VERIFIER_INPUTS", "[]"))
workers = [i for i in inputs if i["kind"] == "check"]
```

## Supervisors (checks that read other checks)

A supervisor is just a check with `check` inputs. Its definition adds them; its script reads their resolved results and emits one Result:

```json
{
  "id": "security",
  "description": "Does the smart-contract security story hang together?",
  "trigger": { "type": "onInputChange", "debounceMinutes": 10 },
  "command": ["node", "checks/security/supervise.mjs"],
  "inputs": [
    { "kind": "check", "id": "security.reentrancy" },
    { "kind": "check", "id": "security.access-control" },
    { "kind": "check", "id": "money.invariants" },
    { "kind": "params", "data": { "rollup": { "type": "anyFail" } } }
  ],
  "retention": { "keep": 5, "keepDays": 30 },
  "timeoutMs": 120000
}
```

**How a supervisor folds its inputs is entirely the supervisor's business** — fixed code, a rule read from a `params` input, or an LLM reading the child summaries. There is one reusable generic supervisor (`checks/supervisor.mjs`) that folds by a rule from its `params` input; point many definitions at it, or write a bespoke script when you need richer judgment.

**Discipline (advice, not enforced):** decide the **status deterministically** (from a rule or plain code) and use an LLM only to enrich the **summary** — so the model can't talk a fail into a pass. Common rollup rules:

```json
{ "type": "anyFail" }                              // any fail => fail; any uncertain/error => uncertain
{ "type": "fractionUncertain", "threshold": 0.3 }  // > threshold soft => uncertain
```

The hierarchy is a DAG built from `check` inputs — no `parent`/`children` fields. The loader validates that every `check`-input id exists and that there are no cycles, failing loudly at load time. The scheduler runs checks in topological order, so a supervisor folds in fresh input results within the same tick.

### Validation passes are supervisor checks

Do not add a separate "campaign" or "validation pass" harness concept. A pass is
just a named supervisor check whose inputs define the pass. Because the graph is
a DAG, the same lower-level check can feed many passes:

```text
automated.lint ─────────────┬─ validation.pr
automated.build ────────────┤
automated.test-fast ────────┤
release.ipfs-smoke ─────────┬─ validation.release-candidate
review.newcomer.lazy-giving ┤
review.security.contracts ───┤
review.qa-synthesis ────────┴─ validation.full-launch
```

This keeps the harness small while letting a workspace grow structured passes such as `validation.pr`, `validation.light-confidence`, `validation.release-candidate`, and `validation.full-launch`.

### Report-producing and manual-attestation checks

Some important checks are activities, not simple predicates: a cold-start newcomer review, a hostile analyst pass, a smart-contract security read, a QA synthesis. Model these as ordinary checks that produce a Result plus a Markdown (or JSON) report artifact.

A leaf may mean any of:
- an automated script examined the system and wrote evidence;
- an LLM/agent performed an exploratory review and wrote a report;
- the user manually reviewed something and wrote/updated a report;
- a cheap attestation check verified that a required report exists, is fresh, covers required sections, names skipped scope, and has no unresolved blockers.

This pattern is recursive: lower-level checks produce detailed reports; supervisors read their latest Results and report artifacts, summarize them, and propagate only the important findings upward. The supervisor may be deterministic, an LLM, or a human-mediated check, but it still emits exactly one Result.

## Triggers & self-scheduling

The `trigger` in a def is the **seed** (how it runs the first time) and the **fallback** (when a run doesn't say otherwise):

```json
{ "type": "cron", "everyMinutes": 5 }                  // poll on an interval
{ "type": "onInputChange", "debounceMinutes": 5 }      // re-run when a `check` input is newer
{ "type": "manual" }                                   // don't auto-run; trigger by hand
```

Prefer `onInputChange` for supervisors. For leaves, `cron` is the fallback for drift you can't event-trigger.

**Each run can override its own next run** by emitting `nextRun` in its Result — this is usually the better lever than a fixed `everyMinutes`:

```js
return { status: ok ? "pass" : "fail", summary,
         nextRun: { inMinutes: ok ? 240 : 5 } };  // adaptive backoff: relax when green
return { ...result, nextRun: "manual" };          // "don't auto-run me again"
```

The offset is **relative** — the harness records `nextRunAt = runFinished + inMinutes` in `state/<id>.json` (clamped to [1 min, 30 days]). So a manual run pushes the next auto-run back to "inMinutes from *then*". With no `nextRun`, the def's `trigger` applies (cron → its interval; onInputChange/manual → no timer). **Let the data retune frequency** — a check that hasn't changed state in months is running too often; widen the interval or have it back itself off.

Two things the harness owns, so you don't have to:
- **An `error` result is always retried** on a short fixed backoff regardless of `nextRun` — a check that couldn't run can't be trusted to reschedule itself, and a blind spot must never go silent.
- **Silent/overdue checks are caught by the `meta.liveness` watchdog** (below).

## The liveness watchdog (`meta.liveness`)

Self-scheduling opens one blind spot: a check that goes *silent* — newly defined and never run, or self-scheduled far out and then never picked up — leaves no result to read, so the pull loop can't see it. `checks/meta/liveness.mjs` is a normal check that **observes freshness and runs nothing**: it scans every def's `state/<id>.json` and flags any that are silent (never ran) or overdue (past `nextRunAt` by a grace margin), emitting `fail` when something's wrong. It's the supervisor of last resort; copy it into any real workspace and let the heartbeat dead-man's-switch watch it from outside. Don't make the *scheduler* a check — the engine that runs checks can't itself be one; only the freshness *observer* can.

## Retention

```json
{ "keep": 1, "keepDays": 7 }
```

The pruner keeps the newest `keep` results, **plus** the newest non-`pass` within the window (so a transient failure doesn't vanish before you see it), and drops anything older than `keepDays` (never below `keep`). `keepDays` is optional.

## Adding a check — the procedure

1. Write `checks/<area>/<name>.mjs` (copy an existing leaf if one fits).
2. Write `checks/<area>/<name>.def.json` (id, trigger, retention, command, inputs, timeoutMs).
3. **Add a `{ "kind": "check", "id": "<name>" }` input to whichever supervisor should roll it up.** (Forgetting this means it runs but never bubbles up.)
4. Run it once to verify (below) and read the printed Result.

## Running / verifying

Assume the verifier harness is already installed on PATH.

Run a check once:

```
verifier-run --workspace /path/to/workspace <checkId>
```

`verifier-run --workspace /path/to/workspace root` runs the root supervisor and prints the rolled-up report — that **is the dashboard** (no web UI by design). Exit code is 1 on `fail`, else 0.

The long-running loop (production) is the scheduler:

```
verifier-scheduler --workspace /path/to/workspace
```

The heartbeat dead-man's-switch is intentionally outside the scheduler. Put the installed heartbeat command in real OS cron, for example:

```cron
*/5 * * * * verifier-heartbeat /path/to/workspace
```

There's also a verifier-summarize command to generate a markdown summary of the (static) check definitions.

Workspace can also come from `VERIFIER_WORKSPACE`; individual dirs override with
`VERIFIER_CHECKS` / `VERIFIER_RESULTS` / `VERIFIER_ARTIFACTS` /
`VERIFIER_STATE` / `VERIFIER_HEARTBEAT`.

## Workspace layout

```
checks/    YOUR checks (grows forever): *.mjs logic + *.def.json definitions
           supervisor.mjs    (one reusable generic supervisor; optional)
           prune.mjs         (retention enforcement — itself a check)
           meta/liveness.mjs (the silent/overdue watchdog — itself a check)
results/   results/<checkId>/<runId>.json   (rolling, pruned, newest-first)
artifacts/ artifacts/<checkId>/<runId>/...  (bulky files referenced by results)
state/     state/<checkId>.json + heartbeat (mutable run state)
```

## Env vars available inside a check

Set by the harness when spawning (so checks need no arg-parsing):
`VERIFIER_WORKSPACE`, `VERIFIER_CHECKS`, `VERIFIER_RESULTS`, `VERIFIER_ARTIFACTS`,
`VERIFIER_ARTIFACTS_DIR`, `VERIFIER_STATE`, `VERIFIER_CHECK_ID`, `VERIFIER_RUN_ID`,
and **`VERIFIER_INPUTS`** (the resolved inputs as JSON).

## Writing trustworthy LLM/agent judgment checks

The trustworthiness is in **prompt discipline** and **structured outputs**. LLMs and coding/browser agents are good verifier leaves when they are asked to inspect a bounded surface adversarially and leave evidence, not when they are asked for a vague green-light vibe.

Recommended pattern:
- Frame the model as a **hostile/adversarial reviewer**, not a helpful assistant.
- Give it explicit scope: surface, persona, depth, time budget, files/URLs to inspect, and what is out of scope.
- Require it to name **skipped scope** and evidence sources.
- Require it to be able to answer `fail`/`uncertain`; `pass` only after actively checking the scoped rubric.
- Demand a **strict JSON schema** for the Result (`{status, summary, findings, artifacts?}`), not prose on stdout.
- Prefer detailed Markdown/JSON report artifacts for reasoning, transcripts, screenshots, and raw observations.
- If the model/agent doesn't return parseable schema, crashes, or cannot access what it needs, that's **`error`**, not `pass`.
- Set a generous `timeoutMs` (e.g. 120000 or more for browser/agent checks).

Where possible, have the LLM produce structured findings and let deterministic code map those findings to `status` (for example, high-confidence blocker => `fail`; ambiguous high-severity concern => `uncertain`; no findings after the scoped rubric => `pass`). This is advice, not a harness requirement, but it makes optimistic false passes harder.

## Coverage, freshness, and verifier-of-verifier checks

Some of the highest-value checks verify the validation system itself:

- `meta.liveness`: checks are not silent or overdue.
- `coverage.testing-plan`: each major testing-plan item is represented by an automated check, report-producing check, manual attestation, or explicit "not covered yet" record.
- `coverage.validation-roster`: required manual/LLM roles have fresh reports for the relevant validation pass.
- `coverage.domains`: each product/domain has recent smoke or review coverage.
- `staleness.known-gaps`: known gaps have not sat too long without owner/status/review.
- `known-bad.*`: deliberately broken fixtures still cause the relevant checks to fail, proving the checks are capable of catching the class of bug they claim to catch.

These are normal checks in the same DAG. They often read files, prior check
Results, and report artifacts, then emit `fail` for concrete missing/stale
coverage or `uncertain` when the validation story needs a wider human/LLM look.

## Wrapping conventional tests as a check

Your existing unit/integration/e2e suites join the system without rewriting — just translate exit code to status:

```ts
import { spawn } from "node:child_process";
const child = spawn("vitest", ["run", "e2e"], { stdio: ["ignore", "pipe", "pipe"] });
let out = ""; child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (out += d));
child.on("error", (e) => console.log(JSON.stringify({ status: "error", summary: `Could not launch runner: ${e.message}` })));
child.on("close", (code) => console.log(JSON.stringify(
  code === 0 ? { status: "pass", summary: "e2e suite passed." }
             : { status: "fail", summary: `e2e suite failed (exit ${code}).`, findings: { tail: out.slice(-3000) } })));
```
