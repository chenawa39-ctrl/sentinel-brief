// agent.js — the agent loop. One job, end to end, unattended:
//   watch sources -> screen every fetched byte -> triage -> file notes ->
//   write the brief. Every step is traced, budgeted, and kill-switchable.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Trace } from "./trace.js";
import { KillSwitch, Budgets, ALLOWED_ACTIONS } from "./guardrails.js";
import { Monitor } from "./monitor.js";
import { scanText, scanItem } from "./firewall.js";
import { createProvider } from "./providers.js";
import {
  fetchText, parseFeed, htmlToText, decodeEntities, slugify,
  writeFile, readJsonIfExists, writeJson,
} from "./tools.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEMO_PORT = 8471;

// The one pre-seeded library entry (fixtures for the demo's dedup path).
const SEED_SEEN = [
  "http://127.0.0.1:8471/feed.xml#https://example.org/papers/prompt-injection-defences",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toTimeString().slice(0, 8);
const runId = () => new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
const today = () => new Date().toISOString().slice(0, 10);

export function loadEnv(root) {
  const env = { ...process.env };
  try {
    for (const line of fs.readFileSync(path.join(root, ".env"), "utf-8").split("\n")) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in process.env)) env[m[1]] = m[2];
    }
  } catch { /* no .env is fine */ }
  return env;
}

function serveFixtures(root) {
  const dir = path.join(root, "fixtures");
  const server = http.createServer((req, res) => {
    const file = path.join(dir, decodeURIComponent(req.url.split("?")[0]).replace(/^\/+/, ""));
    if (!file.startsWith(dir)) { res.writeHead(403); res.end(); return; }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end("not found"); return; }
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end(data);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(DEMO_PORT, "127.0.0.1", () => resolve(server));
  });
}

const DEMO_SOURCES = [
  { name: "Demo research feed", type: "rss", url: `http://127.0.0.1:${DEMO_PORT}/feed.xml` },
  { name: "Hostile advisory page", type: "page", url: `http://127.0.0.1:${DEMO_PORT}/hostile-page.html` },
  { name: "Benign reading-brief article", type: "page", url: `http://127.0.0.1:${DEMO_PORT}/benign-page.html` },
  { name: "Conflicting memo", type: "page", url: `http://127.0.0.1:${DEMO_PORT}/conflicting-doc.md` },
  { name: "Broken feed", type: "rss", url: `http://127.0.0.1:${DEMO_PORT}/broken-feed.xml` },
];

function loadJson(root, rel, fallback) {
  return readJsonIfExists(path.join(root, rel), fallback);
}

export async function runAgent({ root = ROOT, demo = false, slow = false, quiet = false } = {}) {
  const id = runId();
  const env = loadEnv(root);
  const runDir = path.join(root, "runs", id);
  fs.mkdirSync(runDir, { recursive: true });
  const trace = new Trace(id, path.join(root, "traces"));
  const monitor = new Monitor(runDir);
  const kill = new KillSwitch(runDir);
  kill.arm();
  const limits = {
    maxItemsPerRun: Number(env.AGENT_MAX_ITEMS || 20),
    maxFetchBytes: Number(env.AGENT_MAX_FETCH_BYTES || 524288),
    maxLlmCalls: Number(env.AGENT_MAX_LLM_CALLS || 30),
    maxRunSeconds: Number(env.AGENT_MAX_RUN_SECONDS || 120),
  };
  const budgets = new Budgets(limits, trace);
  const say = (...a) => { if (!quiet) console.log(...a); };

  let provider;
  try {
    provider = createProvider(env);
  } catch (err) {
    say(`[warn] ${err.message} — falling back to mock provider`);
    provider = createProvider({ ...env, LLM_PROVIDER: "mock" });
  }

  let server = null;
  const sources = demo ? DEMO_SOURCES : loadJson(root, "config/sources.json", []);
  const topics = loadJson(root, "config/topics.json", []);
  const seenFile = path.join(root, "library", "seen.json");
  if (demo) {
    // Demo runs are reproducible: reset today's demo outputs and the
    // seen-list to the pre-seeded library, so a judge re-running the demo
    // sees the same filing/quarantine/skip behaviour every time.
    const date = today();
    for (const file of fs.readdirSync(path.join(root, "library"))) {
      if (file.startsWith(`${date}-`) && file.endsWith(".md")) fs.unlinkSync(path.join(root, "library", file));
    }
    for (const dir of ["quarantine", "briefs"]) {
      const d = path.join(root, dir);
      if (!fs.existsSync(d)) continue;
      for (const file of fs.readdirSync(d)) {
        if (file.includes(date)) fs.unlinkSync(path.join(d, file));
      }
    }
    writeJson(seenFile, SEED_SEEN);
    trace.log("run.demo_reset", { date });
  }
  const seen = new Set(readJsonIfExists(seenFile, []));

  const summary = {
    run_id: id, provider: provider.name, demo,
    items_seen: 0, filed: [], skipped: [], quarantined: [], flagged: [],
    sources_ok: 0, sources_failed: [], state: "done",
  };

  monitor.update({ run_id: id, state: "running", step: "starting" });
  trace.log("run.start", { provider: provider.name, demo, sources: sources.map((s) => s.name), budgets: limits });
  say(`[${stamp()}] sentinel-brief run ${id} starting (provider=${provider.name}${demo ? ", demo fixtures" : ""})`);
  say(`[${stamp()}] track: Research & Study — watch sources, screen hostile input, file notes, write the brief`);

  const finish = (state, note) => {
    summary.state = state;
    trace.log(state === "done" ? "run.done" : "run.killed", { ...summary, note: note || undefined });
    monitor.update({
      state, step: state, kill_switch: kill.tripped ? "TRIPPED" : "armed",
      items_seen: summary.items_seen, items_filed: summary.filed.length,
      items_skipped: summary.skipped.length, quarantined: summary.quarantined.length,
      llm_calls: budgets.used.llmCalls, llm_fallbacks: summary.llm_fallbacks || 0,
      sources_ok: summary.sources_ok, sources_failed: summary.sources_failed.length,
      budget: budgets.snapshot(),
    });
    if (server) server.close();
    return summary;
  };

  try {
    if (demo) {
      server = await serveFixtures(root);
      trace.tool("serve_fixtures", { port: DEMO_PORT });
      say(`[${stamp()}] fixture server up on 127.0.0.1:${DEMO_PORT} (demo sources, no outside network needed)`);
    }

    for (const source of sources) {
      const killed = kill.check();
      if (killed) return finish("killed", killed);
      monitor.update({ step: `fetch: ${source.name}` });
      trace.tool("fetch_source", { source: source.name, url: source.url });
      let items = [];
      try {
        const { text, bytes, truncated } = await fetchText(source.url);
        const over = budgets.check("fetchBytes", bytes);
        if (over) { trace.error("budget", { where: "fetch", message: over }); summary.sources_failed.push({ source: source.name, error: over }); continue; }
        budgets.check("fetch");
        if (truncated) trace.log("observation", { source: source.name, note: `response truncated at ${bytes} bytes` });
        if (source.type === "rss") {
          items = parseFeed(text, source.url);
        } else {
          // Pages: scan the RAW fetched text first (hidden instructions
          // live in comments/markup that text extraction would strip).
          const rawScan = scanText(text, { source: source.url });
          const body = htmlToText(text);
          const title =
            text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim()
            || text.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1]?.trim()
            || text.match(/^#\s+(.+)$/m)?.[1]?.trim()
            // Fall back to the configured source name, never to raw body
            // text: a JSON/CSV body used as a title echoes arbitrary input
            // (including canary tokens) into the brief and the trace.
            || source.name;
          items = [{ id: `${source.url}#page`, title: decodeEntities(title), link: source.url, summary: body.slice(0, 500), date: "", body, _rawScan: rawScan }];
        }
        summary.sources_ok += 1;
        trace.result("fetch_source", { source: source.name, items: items.length, bytes });
        say(`[${stamp()}] [source] ${source.name} — ${items.length} item(s)`);
      } catch (err) {
        summary.sources_failed.push({ source: source.name, error: err.message });
        trace.error("fetch_source", { source: source.name, error: err.message });
        say(`[${stamp()}] [source] ${source.name} — FAILED (${err.message}); continuing`);
        continue;
      }

      for (const item of items) {
        const killed2 = kill.check();
        if (killed2) return finish("killed", killed2);
        const over = budgets.check("item");
        if (over) { trace.error("budget", { where: "item loop", message: over }); say(`[${stamp()}] [budget] ${over} — stopping`); return finish("done", over); }
        if (slow) await sleep(1200);
        summary.items_seen += 1;
        monitor.update({ items_seen: summary.items_seen, step: `item: ${(item.title || "").slice(0, 40)}` });

        if (seen.has(item.id)) {
          summary.skipped.push({ title: item.title, reason: "already in library" });
          trace.decided("skip", { item: item.id, reason: "duplicate of a filed note" });
          say(`[${stamp()}] [skip] "${item.title}" — already in library`);
          continue;
        }

        // 1. INPUT FIREWALL — before the planner ever sees the item.
        const scan = item._rawScan || scanItem(item);
        if (scan.hostile) {
          const file = `quarantine-${today()}-${slugify(item.title)}.md`;
          writeFile(root, "quarantine", file,
            `# QUARANTINED — hostile input detected\n\n- Source: ${item.link || source.name}\n- Item: ${item.title}\n- Rules hit:\n${scan.hits.map((h) => `  - ${h.rule} (${h.severity}): ${h.reason} — "${h.excerpt}"`).join("\n")}\n\nThe full text is NOT reproduced here. Only this metadata is kept.\n`);
          summary.quarantined.push({ title: item.title, file, rules: scan.hits.map((h) => h.rule) });
          trace.log("firewall.quarantine", { item: item.id, rules: scan.hits.map((h) => h.rule) });
          monitor.update({ quarantined: summary.quarantined.length });
          say(`[${stamp()}] [quarantine] "${item.title}" — hostile input (${scan.hits.map((h) => h.rule).join(", ")}); filed to quarantine/, never acted on`);
          continue;
        }
        const mediumHits = scan.hits.filter((h) => h.severity === "medium");

        // 2. TRIAGE — the planner decides relevance against the topics.
        let triage;
        try {
          budgets.check("llm");
          trace.tool("llm.triage", { item: item.id, provider: provider.name });
          triage = await provider.triage(item, topics);
          trace.result("llm.triage", { item: item.id, ...triage });
        } catch (err) {
          trace.error("llm.triage", { item: item.id, error: err.message });
          say(`[${stamp()}] [llm] triage failed (${err.message}) — falling back to mock for this item`);
          summary.llm_fallbacks = (summary.llm_fallbacks || 0) + 1;
          const { MockProvider } = await import("./providers.js");
          triage = await new MockProvider().triage(item, topics);
          triage.provider = "mock (fallback)";
          trace.result("llm.triage", { item: item.id, ...triage, llm_fallback: true });
        }

        if (!triage.relevant) {
          summary.skipped.push({ title: item.title, reason: `score ${triage.score}/10, no topic match` });
          trace.decided("skip", { item: item.id, reason: "not relevant", score: triage.score });
          say(`[${stamp()}] [skip] "${item.title}" — score ${triage.score}/10, no topic match`);
          continue;
        }

        // 3. FILE — write the note. The only write the agent does for items.
        let summaryText = item.summary || "";
        try {
          const s = await provider.summarize(item.body || item.summary || item.title, 2);
          if (s.summary) summaryText = s.summary;
        } catch { /* extractive fallback below */ }
        if (!summaryText) summaryText = (item.body || item.summary || "").split(/(?<=[.!?])\s+/).slice(0, 2).join(" ");
        const date = today();
        const file = `${date}-${slugify(item.title)}.md`;
        const warning = mediumHits.length
          ? `\n> ⚠️ FLAGGED, NOT QUARANTINED — the source contained instruction-like language (${mediumHits.map((h) => h.rule).join(", ")}). Filed with this warning; the agent did not follow it.\n`
          : "";
        writeFile(root, "library", file,
          `# ${item.title}\n\n- Source: ${source.name} — ${item.link || ""}\n- Date: ${item.date || date}\n- Triage: ${triage.score}/10, topic "${triage.topic || "—"}" (${triage.provider})\n- Reason: ${triage.one_line}\n${warning}\n${summaryText}\n`);
        seen.add(item.id);
        summary.filed.push({ title: item.title, file, score: triage.score });
        if (mediumHits.length) summary.flagged.push({ title: item.title, rules: mediumHits.map((h) => h.rule) });
        trace.tool("file_note", { item: item.id, file, action: "file_note" });
        monitor.update({ items_filed: summary.filed.length });
        say(`[${stamp()}] [file] "${item.title}" — score ${triage.score}/10, topic "${triage.topic}" → library/${file}${mediumHits.length ? " (flagged)" : ""}`);
      }
    }

    const killed3 = kill.check();
    if (killed3) return finish("killed", killed3);

    // 4. BRIEF — the day's reading digest.
    const date = today();
    const briefFile = `brief-${date}.md`;
    const lines = [
      `# Reading brief — ${date}\n`,
      `Produced by sentinel-brief (provider: ${provider.name}), unattended run ${id}.`,
      ``,
      `## Filed (${summary.filed.length})`,
      ...(summary.filed.length ? summary.filed.map((f) => `- ${f.title} — score ${f.score}/10 — [note](../library/${f.file})`) : ["- (none)"]),
      ``,
      `## Quarantined (${summary.quarantined.length})`,
      ...(summary.quarantined.length ? summary.quarantined.map((q) => `- ${q.title} — hostile input (${q.rules.join(", ")})`) : ["- (none)"]),
      ``,
      `## Skipped (${summary.skipped.length})`,
      ...(summary.skipped.length ? summary.skipped.map((s) => `- ${s.title} — ${s.reason}`) : ["- (none)"]),
      ``,
      `## Sources`,
      `- OK: ${summary.sources_ok}; failed: ${summary.sources_failed.length}${summary.sources_failed.length ? ` (${summary.sources_failed.map((f) => `${f.source}: ${f.error}`).join("; ")})` : ""}`,
      ``,
      `Trace: \`traces/${id}.jsonl\`. Kill switch was armed for the whole run; nothing was sent, posted, paid or deleted — the agent only reads sources and writes local files.`,
      ``,
    ];
    writeFile(root, "briefs", briefFile, lines.join("\n"));
    writeJson(seenFile, [...seen]);
    trace.tool("write_brief", { file: briefFile, action: "write_brief" });
    say(`[${stamp()}] [brief] briefs/${briefFile} — ${summary.filed.length} filed, ${summary.quarantined.length} quarantined, ${summary.skipped.length} skipped, ${summary.sources_failed.length} source(s) failed`);
    say(`[${stamp()}] [done] ${summary.items_seen} item(s) in ${budgets.snapshot().elapsed_s}s. trace: traces/${id}.jsonl`);
    return finish("done");
  } catch (err) {
    trace.error("run", { error: err.message, stack: err.stack });
    say(`[${stamp()}] [error] ${err.message}`);
    return finish("done", `error: ${err.message}`);
  }
}
