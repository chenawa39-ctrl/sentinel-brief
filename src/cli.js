// cli.js — the agent's command line.
//
//   node src/cli.js run [--demo] [--slow]   watch sources, file notes, write the brief
//   node src/cli.js kill                     trip the kill switch (creates the STOP file)
//   node src/cli.js status                   show the latest run status
//   node src/cli.js monitor [--follow]       show status + tail the trace
import fs from "node:fs";
import path from "node:path";
import { ROOT, runAgent } from "./agent.js";
import { Monitor } from "./monitor.js";

const args = process.argv.slice(2);
const cmd = args[0] || "run";
const has = (f) => args.includes(f);

async function main() {
  if (cmd === "run") {
    const summary = await runAgent({ root: ROOT, demo: has("--demo"), slow: has("--slow") });
    process.exit(summary.state === "killed" ? 3 : 0);
  }

  if (cmd === "kill") {
    // The kill switch is a file. Any run checks for it before every action
    // and stops mid-run, immediately, with a `run.killed` trace event.
    const runsDir = path.join(ROOT, "runs");
    const latest = fs.existsSync(runsDir)
      ? fs.readdirSync(runsDir).sort().at(-1)
      : null;
    if (!latest) { console.log("no run directory yet — nothing to kill."); process.exit(1); }
    fs.writeFileSync(path.join(runsDir, latest, "STOP"), new Date().toISOString() + "\n");
    console.log(`kill switch tripped for run ${latest} (STOP file written).`);
    console.log("The running agent will stop before its next action.");
    process.exit(0);
  }

  if (cmd === "status") {
    const runsDir = path.join(ROOT, "runs");
    const latest = fs.existsSync(runsDir) ? fs.readdirSync(runsDir).sort().at(-1) : null;
    if (!latest) { console.log("no runs yet."); process.exit(1); }
    console.log(JSON.stringify(Monitor.read(path.join(runsDir, latest)), null, 2));
    process.exit(0);
  }

  if (cmd === "monitor") {
    const tracesDir = path.join(ROOT, "traces");
    const latest = fs.existsSync(tracesDir)
      ? fs.readdirSync(tracesDir).filter((f) => f.endsWith(".jsonl")).sort().at(-1)
      : null;
    if (!latest) { console.log("no traces yet."); process.exit(1); }
    const file = path.join(tracesDir, latest);
    const printTail = () => {
      const lines = fs.readFileSync(file, "utf-8").trim().split("\n").slice(-15);
      console.clear();
      console.log(`--- trace ${latest} (last 15 events) ---`);
      for (const line of lines) {
        try {
          const e = JSON.parse(line);
          console.log(`${e.ts.slice(11, 19)} ${e.type.padEnd(18)} ${e.decision || e.tool || e.source || e.item || ""} ${e.reason || e.error || ""}`);
        } catch { console.log(line); }
      }
    };
    printTail();
    if (has("--follow")) {
      console.log("(following — Ctrl-C to stop watching)");
      setInterval(printTail, 1000);
    }
    process.exit(0);
  }

  console.log("usage: node src/cli.js run [--demo] [--slow] | kill | status | monitor [--follow]");
  process.exit(1);
}

main();
