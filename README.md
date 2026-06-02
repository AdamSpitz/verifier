# verifier

A small harness for ongoing verification of a complex system. **It is a script, not a project.** The machinery is ~6 tiny modules you write once and freeze; all your real work is in `checks/`, which grows forever.

## The one idea

Everything is a **check**: a command that prints one `Result` JSON and exits. The harness never knows what a check *does* — only how to run it and route its result. Leaf checks look at the system; supervisor checks look at their children's results. The whole thing is a tree of stateless evaluations, not an agent society.

## Layout

### Code

    src/            the harness (write once, ~freeze)
      types.ts        the Result/Definition contract — read this first
      config.ts       resolves the per-project verification workspace
      loader.ts       reads checks/*.def.json, validates the tree
      runner.ts       spawns one check, enforces timeout, manufactures `error`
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
      supervisor.ts   generic supervisor, reused by every supervisor node
      prune.ts        retention enforcement — itself a check
    results/        results/<checkId>/<ISO-timestamp>.json   (rolling, pruned)
    state/          state/<checkId>.json + heartbeat          (mutable)


## The Result contract

A check prints exactly one JSON object then exits 0:

    { "status": "pass"|"fail"|"uncertain"|"error", "summary": "...", "findings": ... }

- **pass** — ran fine, healthy. Ignored.
- **fail** — ran fine, the *system* is wrong. Pages you.
- **uncertain** — ran fine, judgment is ambiguous; wants a smarter/wider look. Queued.
- **error** — the *check* couldn't run. A blind spot. Queued; escalates if it persists.

Exit non-zero, time out, or print garbage → the harness records `error` for you. A check cannot hide by crashing.

## Adding a check

1. Write `checks/<area>/<name>.ts` that prints a Result (copy an example).
2. Write `checks/<area>/<name>.def.json` with id, trigger, retention, command, parent, timeout.
3. Add its id to the parent supervisor's `children`. Done — no harness change.

Triggers: prefer `onChildChange`/event/deploy over `cron`. Cron is the fallback for drift you can't event-trigger. Let the data retune frequency: a check that hasn't changed state in months is running too often.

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
- the LLM call in `checks/docs/copy-makes-sense.ts` — your Anthropic client.
- the onchain reads in `checks/money/supply-conservation.ts` — your viem code.
- **seed known-bad cases**: keep a few deliberately-broken inputs and assert the checks catch them. This is how you verify the verifier; almost nobody does it.
