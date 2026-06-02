# verifier

A small harness for ongoing verification of a complex system. **It is a script, not a project.** The machinery is ~6 tiny modules you write once and freeze; all your real work is in `checks/`, which grows forever.

## The one idea

Everything is a **check**: a command that prints one `Result` JSON and exits. The harness never knows what a check *does* — only what it needs to run (its `inputs`), how to run it, and how to route its result.

There is no separate "supervisor" type. A supervisor is just a check whose **inputs include the outputs of other checks**. A leaf's inputs are the live system; a supervisor's inputs are its workers' latest results (plus whatever else it declares). The hierarchy — which manager summarizes which workers — *emerges* from those check-inputs; it's a DAG, so one worker can feed more than one supervisor. The whole thing is a graph of stateless evaluations, not an agent society.

## Layout

### Code

    src/            the harness (write once, ~freeze)
      types.ts        the Result/Input/Definition contract — read this first
      config.ts       resolves the per-project verification workspace
      inputs.ts       resolves a check's declared inputs; check-side readInputs()
      loader.ts       reads checks/*.def.json, validates the input graph
      runner.ts       resolves inputs, spawns one check, enforces timeout, manufactures `error`
      store.ts        directory-as-index JSON storage + run state
      router.ts       pass=ignore fail=alert uncertain=queue error=queue→alert-if-stale
      scheduler.ts    the only long-running process: due? -> run -> store -> route
      run.ts          one-shot CLI: `verifier-run --workspace <dir> <checkId>`
    heartbeat-check.sh   dead-man's-switch — runs from REAL OS cron, outside all this

### Per-project verification workspace

Call the project-specific directory the **verification workspace**: it is not the
harness and not necessarily the project root; it is the workspace where this
project's checks, result history, and mutable state live.

Layout:

    checks/         YOUR checks (grows forever) — logic + *.def.json definitions
      supervisor.mjs  one generic supervisor (folds inputs by a rule); reuse it,
                      or write a bespoke supervisor script when you need richer judgment
      prune.mjs       retention enforcement — itself a check
    results/        results/<checkId>/<ISO-timestamp>.json   (rolling, pruned)
    state/          state/<checkId>.json + heartbeat          (mutable)

Checks are **independent programs** that live in YOUR project, not in this repo.
They take everything they need from environment variables (see Inputs) and print
one Result JSON to stdout — so a check imports NOTHING from the harness and can be
written in any language. The examples are plain `.mjs` run with `node` (no build
step, no `tsx`); a bash or Python script that prints the Result shape is equally valid.


## The Result contract

A check prints exactly one JSON object then exits 0:

    { "status": "pass"|"fail"|"uncertain"|"error", "summary": "...", "findings": ... }

- **pass** — ran fine, healthy. Ignored.
- **fail** — ran fine, the *system* is wrong. Pages you.
- **uncertain** — ran fine, judgment is ambiguous; wants a smarter/wider look. Queued.
- **error** — the *check* couldn't run. A blind spot. Queued; escalates if it persists.

Exit non-zero, time out, or print garbage → the harness records `error` for you. A check cannot hide by crashing.

## Inputs

A check declares what it reads in `inputs` (omit it for a pure leaf that looks at
the live system directly). The harness resolves each input *before* spawning and
delivers them all as JSON in the `VERIFIER_INPUTS` env var; `inputs.readInputs()`
parses it. Four kinds, increasingly general:

- `{ "kind": "check", "id": "money.supply" }` — another check's latest Result. These are also the edges of the supervision DAG (they drive `onInputChange` and ordering).
- `{ "kind": "file", "path": "contracts/Token.sol" }` — a file in the workspace, delivered as `content`.
- `{ "kind": "params", "data": { ... } }` — static config the check needs (a rollup rule, thresholds, an endpoint).
- `{ "kind": "open", ... }` — the escape hatch. Passed through verbatim; the check decides what it means. Use a formal kind when one fits.

A supervisor is just a check with `check` inputs. How it folds them — fixed code,
a rule from a `params` input, or an LLM reading the child summaries — is the
supervisor's own business. Keep the *status* deterministic and let any LLM enrich
only the *summary*, so the model can't talk a fail into a pass.

## Adding a check

1. Write `checks/<area>/<name>.mjs` that prints a Result (copy an example). Any language works.
2. Write `checks/<area>/<name>.def.json` with id, trigger, retention, command, inputs, timeout.
3. Add a `{ "kind": "check", "id": "<name>" }` input to whichever supervisor should roll it up. Done — no harness change.

Triggers: prefer `onInputChange`/event/deploy over `cron`. Cron is the fallback for drift you can't event-trigger. Let the data retune frequency: a check that hasn't changed state in months is running too often.

## Running

From this repo during development:

    npm run build
    node dist/scheduler.js --workspace /path/to/verification-workspace
    node dist/run.js --workspace /path/to/verification-workspace root
    node dist/run.js /path/to/verification-workspace <checkId>   # positional shorthand

Installed on PATH:

    verifier-scheduler --workspace /path/to/verification-workspace
    verifier-run --workspace /path/to/verification-workspace root
    heartbeat-check.sh /path/to/verification-workspace

The workspace can also be supplied with `VERIFIER_WORKSPACE`. The harness then
uses `$VERIFIER_WORKSPACE/checks`, `$VERIFIER_WORKSPACE/results`, and
`$VERIFIER_WORKSPACE/state` by default. You can still override individual paths
with `VERIFIER_CHECKS`, `VERIFIER_RESULTS`, `VERIFIER_STATE`, or
`VERIFIER_HEARTBEAT`.

## Three things to deliberately NOT build

- a database (you chose readable JSON; recent-history doesn't need queryability)
- a web dashboard (`run.ts root` IS your dashboard — a one-shot rollup report)
- a plugin/agent framework (the subprocess-emits-JSON contract is the whole API)

If a fresh reader can't understand the harness top-to-bottom in an afternoon, it's drifting toward a project — stop and cut.

## Not yet wired (intentionally — they're yours to fill in)

- `router.dispatch` — point `alert` at your real pager/webhook.
- the LLM call in `checks/docs/copy-makes-sense.mjs` — your Anthropic client.
- the onchain reads in `checks/money/supply-conservation.mjs` — your viem code.
- **seed known-bad cases**: keep a few deliberately-broken inputs and assert the checks catch them. This is how you verify the verifier; almost nobody does it.
