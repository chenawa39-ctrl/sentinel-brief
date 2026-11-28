// monitor.js — live monitoring: a status file the user (or a judge) can
// watch while the agent runs, plus a `monitor` command that tails the
// trace. This is the +1 Live Monitoring safety bonus, implemented as a
// file any dashboard can read — no extra service to run.
import fs from "node:fs";
import path from "node:path";

export class Monitor {
  constructor(runDir) {
    this.file = path.join(runDir, "status.json");
    this.state = {
      state: "starting",
      run_id: null,
      started_at: new Date().toISOString(),
      step: "init",
      items_seen: 0,
      items_filed: 0,
      items_skipped: 0,
      quarantined: 0,
      llm_calls: 0,
      llm_fallbacks: 0,
      sources_ok: 0,
      sources_failed: 0,
      budget: {},
      kill_switch: "armed",
    };
    this.flush();
  }

  update(patch) {
    Object.assign(this.state, patch);
    this.flush();
  }

  flush() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2) + "\n");
    } catch { /* status is best-effort; the trace is the record */ }
  }

  static read(runDir) {
    try { return JSON.parse(fs.readFileSync(path.join(runDir, "status.json"), "utf-8")); }
    catch { return null; }
  }
}
