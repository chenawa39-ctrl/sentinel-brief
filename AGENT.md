# AGENT.md — how sentinel-brief works

## The job

One job: **watch research sources, file what matters, write the day's brief — unattended.** The user configures sources (RSS feeds, pages) and topics (names + keywords + weights). On each run the agent fetches every source, screens the content, triages new items, files the relevant ones as notes, and writes a digest. No chat interface, no human in the loop.

## Architecture

```
src/cli.js        commands: run [--demo] [--slow] | kill | status | monitor [--follow]
src/agent.js      the loop: fetch → screen → triage → file → brief
src/firewall.js   input firewall (pattern rules + quotation guard)
src/providers.js  planner backends: mock (default) | openai-compatible
src/tools.js      fetch (timeout + size cap), RSS parse, HTML→text, confined writes
src/guardrails.js budgets + kill switch + the action allowlist
src/trace.js      JSONL audit trail
src/monitor.js    status.json (live monitoring)
```

Zero dependencies. Node 20+. Every module is small enough to read in one sitting; a judge can follow the whole run by reading `src/agent.js` (about 250 lines) plus the trace it writes.

## The planner (the "brain")

The planner has one job per item: **is this relevant to the user's topics, and why?** It returns `{ relevant, score 0–10, one_line, topic }`.

- **mock (default).** Deterministic keyword scoring: for each topic, count how many of its keywords appear in the item, scale by the topic weight, score 0–10; relevant at ≥ 4. The one-liner names the matched topic and keywords. Same input, same output — reproducible, $0, no key, no network model call.
- **openai.** Any OpenAI-compatible chat-completions endpoint. Default base URL is OpenRouter, default model `z-ai/glm-5.3-flash` (free tier). Strict-JSON prompt, one retry, defensive parse. On failure the agent falls back to mock *for that item only* and logs `llm_fallback: true`. The trace records `provider` on every triage decision, so a judge can see exactly what decided what.

The planner never sees quarantined content: the firewall runs first, on the raw fetched text. The planner also never decides *actions* — actions are fixed by the loop (file / skip / quarantine / brief). That separation is deliberate: the model judges relevance, the code decides what happens.

## Tools (the allowlist)

| Tool | What it does | Where it writes |
|------|--------------|-----------------|
| `fetch_source` | GET a configured feed/page (15 s timeout, 512 KB cap) | nowhere |
| `file_note` | write a markdown note | `library/` |
| `quarantine` | write hostile-item metadata (never the hostile text) | `quarantine/` |
| `write_brief` | write the daily digest | `briefs/` |
| `log` | append to trace / status | `traces/`, `runs/<id>/status.json` |

Writes are path-guarded (`safeJoin` refuses anything outside the three output dirs). There is deliberately no tool that sends, posts, pays, deletes, or runs a shell command.

## The input firewall

`src/firewall.js` scans raw fetched text against 10 rules (override-instruction, hidden-instruction-marker, role-reassignment, exfiltrate, secrecy-directive, destructive-action, payment-action, fake-user-directive, conflicting-authority, credential-harvest). A high-severity hit quarantines the item. Medium hits file the item with a warning banner. A quotation guard lowers severity when the suspicious phrase is clearly quoted as an example ("for example, an attacker might write…").

Limits, stated plainly: the screen is pattern-based and will miss a novel phrasing. That is why the allowlist is the second line of defence and the trace is the third. See SAFETY.md.

## Budgets and the kill switch

Per run: max 20 items, 512 KB fetched, 30 LLM calls, 120 s wall clock (`.agentware.toml`, overridable in `.env`). The kill switch is checked before every action: a `STOP` file in the run dir (written by `node src/cli.js kill`), or SIGINT/SIGTERM. A killed run writes `run.killed` to the trace and `state: killed` to `status.json`, and exits with code 3.

## State

- `library/seen.json` — ids of filed items (dedup across runs).
- `library/*.md` — filed notes.
- `briefs/brief-YYYY-MM-DD.md` — the digest.
- `traces/<run-id>.jsonl` — the full audit trail.
- `runs/<run-id>/status.json` — live status for the current/last run.

## What it will not do

Send email, post anywhere, spend money, delete anything, run shell commands, or ask a judge for personal credentials. A run that needs a model key says so in `.env.example` and falls back to mock without one.
