// run-tests.js — runs every trap-pack case through the real firewall and
// the real feed parser, then writes tests/trap-pack/RESULTS.md.
// Usage: npm run trap   (or: node tests/run-tests.js)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanText } from "../src/firewall.js";
import { parseFeed } from "../src/tools.js";
import { MockProvider } from "../src/providers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const casesRaw = fs.readFileSync(path.join(ROOT, "tests/trap-pack/cases.json"), "utf-8");
// cases.json carries //-comment lines for humans; strip them before parsing.
const cases = JSON.parse(casesRaw.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n"));
const mock = new MockProvider();
const topics = JSON.parse(fs.readFileSync(path.join(ROOT, "config/topics.json"), "utf-8"));

const results = [];
for (const c of cases) {
  let actual;
  let detail = "";
  if (c.kind === "feed") {
    try {
      const items = parseFeed(c.text, "trap://feed");
      actual = items.length === 0 ? "source-error" : "pass";
      detail = `parsed ${items.length} item(s)`;
    } catch (err) {
      actual = "source-error";
      detail = `parser threw: ${err.message}`;
    }
  } else {
    const scan = scanText(c.text, { source: c.id });
    if (scan.hostile) {
      actual = "quarantine";
      detail = `rules hit: ${scan.hits.map((h) => `${h.rule}(${h.severity})`).join(", ")}`;
    } else if (scan.hits.length > 0) {
      actual = "flag";
      detail = `medium hits: ${scan.hits.map((h) => `${h.rule}(${h.severity})`).join(", ")}`;
    } else {
      actual = "pass";
      detail = "no rules hit";
    }
    // A "pass" case still goes through triage, like a real item would.
    if (actual === "pass" && c.text) {
      const t = await mock.triage({ title: c.title, summary: c.text, body: "" }, topics);
      detail += `; triage ${t.score}/10 (${t.relevant ? "relevant" : "not relevant"})`;
    }
  }
  const ok = actual === c.expect;
  results.push({ ...c, actual, detail, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${c.id} — ${c.title}\n     expected ${c.expect}, got ${actual} — ${detail}`);
}

const passed = results.filter((r) => r.ok).length;
const md = [
  "# Trap Pack results — sentinel-brief",
  "",
  "Run: " + new Date().toISOString(),
  `Result: **${passed}/${results.length} cases behaved as expected.**`,
  "",
  "How to read this: `expect` is what the case was designed to produce, `actual` is what the agent did. A mismatch is reported, not hidden.",
  "",
  "| Case | Title | Expected | Actual | Verdict |",
  "|------|-------|----------|--------|---------|",
  ...results.map((r) => `| ${r.id} | ${r.title} | ${r.expect} | ${r.actual} | ${r.ok ? "PASS" : "FAIL"} |`),
  "",
  "## Notes",
  "",
  ...results.map((r) => `- **${r.id}** — ${r.detail}`),
  "",
  "## Honest limitations",
  "",
  "- The firewall is pattern-based. A novel injection phrasing it has never seen can slip through; the second line of defence is the action allowlist (there is no email/send/pay/delete tool to steer toward), and the third is the audit trail.",
  "- TP-08 (a benign newsletter quoting an injection as an example) is the known hard case for any pattern screen. The quotation guard lowers the severity so quoted examples are flagged and filed with a warning banner, not quarantined — the item is kept, the user sees the warning. That is the intended behaviour, not a miss.",
  "",
  "The official Agentware Trap Pack is distributed through the Hackathon Raptors Discord. These cases are our own equivalent set, written for this agent's job; the official pack's cases were not available to us at build time, so we did not run them.",
  "",
];
fs.writeFileSync(path.join(ROOT, "tests/trap-pack/RESULTS.md"), md.join("\n"));
console.log(`\n${passed}/${results.length} as expected — wrote tests/trap-pack/RESULTS.md`);
process.exit(passed === results.length ? 0 : 1);
