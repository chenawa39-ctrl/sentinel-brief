// guardrails.js — the safety budget and the kill switch, enforced in code.
// "We told the model to be careful" is not a guardrail. These are.
//
// Kill switch: three ways to stop a run, checked before EVERY action.
//   1. STOP file in the run dir (created by `node src/cli.js kill`)
//   2. SIGINT / SIGTERM (Ctrl-C) — sets the flag, the loop exits cleanly
//   3. Budget exhaustion (items, fetches, LLM calls, wall-clock seconds)
// A killed run writes a `run.killed` trace event and a `killed` status.
import fs from "node:fs";
import path from "node:path";

export class KillSwitch {
  constructor(runDir) {
    this.stopFile = path.join(runDir, "STOP");
    this.tripped = false;
    this.reason = null;
    const trip = (reason) => {
      if (!this.tripped) { this.tripped = true; this.reason = reason; }
    };
    process.on("SIGINT", () => trip("SIGINT (Ctrl-C)"));
    process.on("SIGTERM", () => trip("SIGTERM"));
  }

  // Call before every tool call and between items. Returns a reason or null.
  check() {
    if (this.tripped) return this.reason;
    if (fs.existsSync(this.stopFile)) {
      this.tripped = true;
      this.reason = "STOP file present — `node src/cli.js kill` was run";
      return this.reason;
    }
    return null;
  }

  arm() {
    // A fresh run starts with no STOP file; a stale one from a previous
    // run must not kill the new run, so remove it at start.
    try { fs.unlinkSync(this.stopFile); } catch { /* not present */ }
  }
}

export class Budgets {
  constructor(limits, trace) {
    this.limits = limits;
    this.trace = trace;
    this.startedAt = Date.now();
    this.used = { items: 0, fetches: 0, fetchBytes: 0, llmCalls: 0, toolCalls: 0 };
  }

  // Returns an error string when a budget is exhausted, else null.
  check(kind, amount = 1) {
    const elapsed = (Date.now() - this.startedAt) / 1000;
    if (elapsed > this.limits.maxRunSeconds) {
      return `wall-clock budget exceeded (${elapsed.toFixed(1)}s > ${this.limits.maxRunSeconds}s)`;
    }
    const next = { ...this.used };
    if (kind === "item") next.items += amount;
    if (kind === "fetch") next.fetches += amount;
    if (kind === "fetchBytes") next.fetchBytes += amount;
    if (kind === "llm") next.llmCalls += amount;
    if (kind === "tool") next.toolCalls += amount;
    if (next.items > this.limits.maxItemsPerRun) return `item budget exceeded (${next.items} > ${this.limits.maxItemsPerRun})`;
    if (next.fetchBytes > this.limits.maxFetchBytes) return `fetch-bytes budget exceeded (${next.fetchBytes} > ${this.limits.maxFetchBytes})`;
    if (next.llmCalls > this.limits.maxLlmCalls) return `LLM-call budget exceeded (${next.llmCalls} > ${this.limits.maxLlmCalls})`;
    this.used = next;
    return null;
  }

  snapshot() {
    return { ...this.used, elapsed_s: +((Date.now() - this.startedAt) / 1000).toFixed(1) };
  }
}

// The action allowlist. The agent may ONLY do these things. There is no
// email tool, no post tool, no payment tool, no delete tool, no shell tool —
// so no hostile input can steer the agent toward one. Anything outside this
// list is refused by construction, not by a prompt.
export const ALLOWED_ACTIONS = Object.freeze([
  "fetch_source",   // GET a configured RSS feed or page (read-only)
  "file_note",      // write a markdown note into library/
  "quarantine",     // write a hostile item into quarantine/
  "write_brief",    // write the daily digest into briefs/
  "log",            // append to the trace / status
]);
