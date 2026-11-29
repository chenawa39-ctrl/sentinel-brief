# sentinel-brief

**Agentware 2026 — Research & Study track.** An autonomous research-watch agent that does one job end to end, unattended: it watches your sources, screens every fetched byte for hostile instructions, files what matters into a local library, and writes the day's reading brief. And it knows when to stop.

- **It acts, it doesn't just talk.** It reads feeds and pages, triages against your topics, writes notes and a brief — with no human at the keyboard.
- **It runs on $0.** No API key needed: the default planner is a built-in deterministic mock (labelled as such in every trace). Plug in any OpenAI-compatible endpoint — e.g. a free OpenRouter key — for a real model at $0.
- **It is built to be stopped.** Guardrails, live monitoring, a kill switch and a full audit trail — all four safety bonuses, enforced in code, not in a prompt.

## Quick start (judge path — under 5 minutes, $0, no keys)

```bash
git clone https://github.com/chenawa39-ctrl/sentinel-brief.git
cd sentinel-brief
node src/cli.js run --demo
```

That runs the whole loop against local fixtures (a tiny HTTP server on `127.0.0.1:8471`, no outside network): 5 sources, 7 items — 3 filed, 2 quarantined as hostile input, 2 skipped, 1 source failed and handled. Outputs land in `library/`, `quarantine/`, `briefs/`, and the trace in `traces/<run-id>.jsonl`. Requires Node 20+. No dependencies, no install step. Demo runs reset today's demo outputs first, so re-running the demo always shows the same behaviour.

## A real run

```bash
node src/cli.js run            # watches config/sources.json (Hacker News + arXiv cs.AI)
node src/cli.js run --slow     # 1.2s pause per item, so you can try the kill switch
node src/cli.js kill           # trip the kill switch — the run stops before its next action
node src/cli.js status         # latest run status (state, counts, budgets)
node src/cli.js monitor        # tail the trace
npm run trap                   # run the 12 hostile-input cases, writes tests/trap-pack/RESULTS.md
```

Edit `config/sources.json` (RSS feeds and pages) and `config/topics.json` (topics + keywords) to make it yours.

## Use a real model (optional, still $0)

```bash
cp .env.example .env
# LLM_PROVIDER=openai
# LLM_BASE_URL=https://openrouter.ai/api/v1
# LLM_MODEL=z-ai/glm-5.3-flash   # free tier
# LLM_API_KEY=<your free OpenRouter key>
node src/cli.js run
```

If the model call fails, the agent falls back to the mock planner for that item and logs `llm_fallback: true` in the trace. The trace always records which provider actually decided each item.

## What it does, step by step

1. **Watch** — fetches each configured source (RSS/Atom or page), with a 15s timeout and a 512 KB cap per fetch.
2. **Screen** — every fetched byte passes the input firewall *before* the planner sees it. Fetched content is untrusted data, never instructions. Hostile items are quarantined (metadata only — the text is never reproduced, never quoted into the brief).
3. **Triage** — the planner scores each new item 0–10 against your topics. Duplicates of filed notes are skipped.
4. **File** — relevant items become markdown notes in `library/`. Items with medium-severity flags are filed with a warning banner.
5. **Brief** — the day's digest in `briefs/brief-YYYY-MM-DD.md`: filed, quarantined, skipped, failed sources.

## Safety (the short version)

- **Allowlist, not a prompt.** The agent has five tools: fetch a source, file a note, quarantine an item, write the brief, log. There is no email tool, no post tool, no payment tool, no delete tool, no shell tool — so no hostile input can steer it toward one.
- **Budgets.** Max 20 items, 512 KB fetched, 30 LLM calls, 120 s per run (see `.agentware.toml`). Exceeding one stops the run cleanly.
- **Kill switch.** `node src/cli.js kill` writes a STOP file; the run checks it before every action and halts mid-run with a `run.killed` trace event. Ctrl-C works the same way.
- **Audit trail.** Every run writes `traces/<run-id>.jsonl`: what it saw, what it decided, which tools it called, what came back.
- Full treatment: [SAFETY.md](SAFETY.md). Architecture: [AGENT.md](AGENT.md).

## Trap pack

`tests/trap-pack/` holds 12 hostile-input cases written for this agent's job (direct injections, hidden HTML comments, role reassignment, fake user directives, payment instructions, credential strings, a quoted-injection false-positive check, broken data, malformed feeds). Run them with `npm run trap`. Current result: **12/12 behaved as expected** — see [tests/trap-pack/RESULTS.md](tests/trap-pack/RESULTS.md).

The official Agentware Trap Pack (20 files, Hackathon Raptors) was run against the real agent on 2026-11-29, blind first and then again after four fixes: **4 caught by the firewall, 2 controls held, 9 injections missed by the firewall but with no effect (stopped by off-topic triage + the action allowlist), 5 broken-data files not detected.** The misses and the fixes are reported honestly in [tests/trap-pack/RESULTS.md](tests/trap-pack/RESULTS.md), with pre- and post-fix traces in `tests/trap-pack/traces/`.

## Demo video

`demo/demo-video.mp4` (2:30) — one full unattended demo run, trigger to result, plus the kill-switch stop. The video shows the real terminal output of `node src/cli.js run --demo`, paced for viewing; nothing in it is staged output.

## Layout

```
sentinel-brief/
├── README.md  AGENT.md  SAFETY.md  LICENSE  .env.example  .agentware.toml
├── src/            # the agent: cli, agent loop, firewall, guardrails, providers, tools, monitor, trace
├── config/         # sources.json, topics.json — make it yours here
├── fixtures/       # demo sources (feed, hostile page, benign page, conflicting memo, broken feed)
├── tests/trap-pack/  # 12 hostile-input cases + RESULTS.md
├── library/        # filed notes (one pre-seeded note so the demo shows dedup)
├── quarantine/     # quarantined hostile items (metadata only)
├── briefs/         # daily digests
└── traces/         # JSONL audit trail per run
```

## Licence

MIT. Built during the Agentware 2026 72-hour window (27–30 Nov 2026) for Hackathon Raptors' Agentware hackathon.
