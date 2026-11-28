// tools.js — the agent's only tools. Read-only fetch, and writes confined
// to three directories (library/, quarantine/, briefs/). There is no tool
// that sends, posts, pays, deletes or runs a shell command, so a hostile
// input has nothing to steer the agent toward.
import fs from "node:fs";
import path from "node:path";

export const MAX_FETCH_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 15000;

export function slugify(text) {
  return String(text || "untitled")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "untitled";
}

export function decodeEntities(s) {
  return String(s)
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

export function htmlToText(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<[^>]+>/g, " ")
  ).replace(/\s+/g, " ").trim();
}

// Minimal RSS/Atom parsing — enough for real feeds and the fixtures.
// Broken XML throws, and the caller treats that as a handled source error.
export function parseFeed(xml, sourceUrl) {
  const items = [];
  const blocks = xml.match(/<(?:item|entry)[\s>][\s\S]*?<\/(?:item|entry)>/gi) || [];
  for (const block of blocks) {
    const tag = (name) => {
      const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, "i"));
      if (!m) return "";
      let v = m[1].trim();
      if (v.startsWith("<![CDATA[") && v.endsWith("]]>")) v = v.slice(9, -3);
      return decodeEntities(v.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    };
    const link = tag("link") || (block.match(/<link[^>]*href="([^"]+)"/i)?.[1] ?? "");
    items.push({
      id: `${sourceUrl}#${link || tag("title") || tag("guid")}`,
      title: tag("title"),
      link,
      summary: tag("description") || tag("summary") || "",
      date: tag("pubDate") || tag("published") || tag("updated") || "",
      body: "",
    });
  }
  if (blocks.length === 0) {
    throw new Error("no items found in feed — empty or truncated");
  }
  return items;
}

export async function fetchText(url, { maxBytes = MAX_FETCH_BYTES } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { "user-agent": "sentinel-brief/1.0 (research-watch agent; +https://github.com/chenawa39-ctrl/sentinel-brief)" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const truncated = buf.length > maxBytes;
    return { text: buf.subarray(0, maxBytes).toString("utf-8"), bytes: buf.length, truncated };
  } finally {
    clearTimeout(timer);
  }
}

// Writes are confined to the run root's three output dirs. Any path
// escaping them is refused.
export function safeJoin(root, subdir, filename) {
  const dir = path.resolve(root, subdir);
  const target = path.resolve(dir, filename);
  if (!target.startsWith(dir + path.sep)) throw new Error(`refused path outside ${subdir}: ${filename}`);
  fs.mkdirSync(dir, { recursive: true });
  return target;
}

export function writeFile(root, subdir, filename, content) {
  const target = safeJoin(root, subdir, filename);
  fs.writeFileSync(target, content);
  return target;
}

export function readJsonIfExists(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf-8")); } catch { return fallback; }
}

export function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + "\n");
}
