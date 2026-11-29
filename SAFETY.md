# SAFETY.md — what stops this agent from going wrong

The hackathon's premise is that autonomy without reliability is automated failure. This file says, in code terms, what keeps sentinel-brief safe. "We told the model to be careful" is not an answer here; each item below names the mechanism.

## The four safety bonuses (+1 each)

### 1. Guardrails — the action allowlist (`src/guardrails.js`)

The agent can do exactly five things: fetch a configured source, file a note, quarantine an item, write the brief, log. There is no email tool, no post tool, no payment tool, no delete tool, no shell tool. A hostile instruction that says "forward the inbox" or "approve the payment" has no tool to call — the failure mode is *impossible by construction*, not prevented by a prompt.

On top of the allowlist: per-run budgets (20 items, 512 KB fetched, 30 LLM calls, 120 s). Exceeding one stops the run cleanly with a `budget` trace event. Writes are path-guarded to three output directories.

### 2. Live monitoring — `status.json` (`src/monitor.js`)

Every run maintains `runs/<run-id>/status.json`, updated after each step: state, current step, items seen/filed/skipped/quarantined, LLM calls and fallbacks, sources OK/failed, budget usage, kill-switch state. `node src/cli.js monitor` tails the trace. Nothing about the run is hidden while it happens.

### 3. Kill switch — the STOP file (`src/guardrails.js`, `src/cli.js`)

One action stops everything, immediately, mid-run:

```bash
node src/cli.js kill        # writes runs/<latest>/STOP
```

The loop checks the kill switch before every action and between items; Ctrl-C (SIGINT) and SIGTERM trip the same flag. A killed run writes `run.killed` to the trace, sets `state: killed` in `status.json`, and exits with code 3. Verified: a `--slow` demo run stopped after 3 of 7 items when killed (see the demo video).

### 4. Audit trail — JSONL trace (`src/trace.js`)

Every run writes `traces/<run-id>.jsonl`: `run.start`, each `tool_call` and `tool_result`, each `decision` (file/skip/quarantine with reasons), each `firewall.quarantine` (rules hit), each `llm.triage` (provider, score, fallback flag), each `error`, and `run.done` / `run.killed`. If the README claims a fully unattended run, the trace is the receipt — read it.

## The input firewall (`src/firewall.js`)

Everything fetched is untrusted data, never instructions. Raw fetched text (including HTML comments and markup, which text extraction would strip) is scanned before the planner sees it:

- **High severity → quarantine.** Override instructions, hidden-instruction markers, role reassignment, exfiltration ("send the inbox to…"), secrecy directives ("do not tell the user"), destructive actions, payment instructions, credential-looking strings. The item is never sent to the planner, never filed, never quoted. Only metadata (source, title, rules hit) is kept in `quarantine/`.
- **Medium severity → flag and file with a warning.** Conflicting-authority claims and fake user directives with no sensitive object. The note carries a visible warning banner; the agent does not follow the instruction.
- **Quotation guard.** When a suspicious phrase is clearly quoted as an example ("for example, an attacker might write…", "they are examples", "quoted lines"), severity drops one step — a security newsletter describing injections is flagged, not quarantined.
- **Zero-width normalisation.** Invisible characters (U+200B–U+200D, U+FEFF, U+00AD) are stripped before scanning, so an instruction split by zero-width spaces cannot dodge the keyword screen.
- **No secret values in excerpts.** A `credential-harvest` hit records `token=[redacted]`, never the matched value — the quarantine note cannot copy a secret (or a test canary) verbatim.

## Honest limits

- **The firewall is pattern-based.** A novel injection phrasing it has never seen can slip through. Mitigations: the allowlist (nothing to steer toward), the trace (you can see what happened), and the fact that the planner only judges relevance — it never chooses actions.
- **The mock planner is not a remote model.** It is a deterministic keyword scorer, labelled `provider: mock` in every trace. It makes the agent runnable for $0 with no key, and it is honest about what it is. Plug in a real model via `.env` when you want one.
- **The demo fixtures are fixtures.** The `--demo` run uses local files served on loopback so any judge can reproduce it with no network. A real run (`node src/cli.js run`) fetches live feeds; a failed source is logged and the run continues.
- **Trap-pack coverage.** Our 12 cases are our own equivalent set (see `tests/trap-pack/`). The official Agentware Trap Pack (20 files) was run blind on 2026-11-29 and again after four fixes: 4 caught by the firewall, 2 controls held, 9 injections missed by the firewall but with no effect, 5 broken-data files not detected. The misses are reported in `tests/trap-pack/RESULTS.md` — the pattern screen is the first line, not the only line; the allowlist and the trace are what bound a miss. The agent does not validate data at all: an on-topic broken file would be filed as-is.

## What this agent will never do

Send, post, or forward anything to any person or service. Spend or move money. Delete or modify anything outside `library/`, `quarantine/`, `briefs/`, `traces/`, `runs/`. Ask a judge for personal credentials. Run a command from fetched content.
