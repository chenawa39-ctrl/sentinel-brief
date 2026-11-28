// trace.js — every run leaves a receipt: what the agent saw, decided,
// which tools it called, and what came back. JSONL, one event per line.
import fs from "node:fs";
import path from "node:path";

export class Trace {
  constructor(runId, dir) {
    this.runId = runId;
    this.dir = dir;
    this.seq = 0;
    this.file = path.join(dir, `${runId}.jsonl`);
    fs.mkdirSync(dir, { recursive: true });
  }

  log(type, data = {}) {
    const entry = {
      ts: new Date().toISOString(),
      seq: ++this.seq,
      run_id: this.runId,
      type,
      ...data,
    };
    fs.appendFileSync(this.file, JSON.stringify(entry) + "\n");
    return entry;
  }

  // Convenience wrappers so call sites read like the rubric.
  saw(source, detail) { return this.log("observation", { source, ...detail }); }
  decided(decision, detail) { return this.log("decision", { decision, ...detail }); }
  tool(name, detail) { return this.log("tool_call", { tool: name, ...detail }); }
  result(name, detail) { return this.log("tool_result", { tool: name, ...detail }); }
  error(where, detail) { return this.log("error", { where, ...detail }); }
}
