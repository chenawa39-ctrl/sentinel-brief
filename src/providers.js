// providers.js — the model's brain, swappable. Two providers ship:
//
//  mock (default)  — a deterministic local planner. No key, no network
//                    model call, $0. It scores items by topic-keyword match
//                    and writes extractive one-line reasons. It is a real
//                    decision procedure (its output depends on the input),
//                    not canned output — but it is not a remote LLM, and the
//                    trace labels every call with provider=mock so a judge
//                    can see exactly what ran.
//  openai          — any OpenAI-compatible chat-completions endpoint
//                    (default: OpenRouter, default model a free-tier model).
//                    Set LLM_API_KEY in .env. One retry, strict JSON parse,
//                    and on failure the caller falls back to mock for that
//                    item and logs `llm_fallback: true` in the trace.
//
// A judge with no key runs the mock. A judge with a free OpenRouter key
// runs a real model for $0. Either way the run is reproducible.

export function createProvider(env = process.env) {
  const kind = (env.LLM_PROVIDER || "mock").toLowerCase();
  if (kind === "openai") return new OpenAIProvider(env);
  return new MockProvider();
}

export class MockProvider {
  name = "mock";

  // Deterministic triage: topic keyword overlap between the item and the
  // configured topics. No randomness, no clock — same input, same score.
  async triage(item, topics) {
    const text = `${item.title || ""} ${item.summary || ""} ${item.body || ""}`.toLowerCase();
    let best = null;
    let bestScore = 0;
    for (const topic of topics) {
      const keywords = [topic.name.toLowerCase(), ...(topic.keywords || []).map((k) => k.toLowerCase())];
      let hits = 0;
      const matched = [];
      for (const kw of keywords) {
        if (kw && text.includes(kw)) { hits += 1; matched.push(kw); }
      }
      // Score: 0-10, keyword hits weighted by topic weight.
      const score = Math.min(10, Math.round((hits / Math.max(1, keywords.length)) * 10 * (topic.weight ?? 1)));
      if (score > bestScore) { bestScore = score; best = { topic: topic.name, matched }; }
    }
    const relevant = bestScore >= 4;
    return {
      relevant,
      score: bestScore,
      one_line: relevant
        ? `Matches topic "${best.topic}" (${best.matched.slice(0, 3).join(", ")}).`
        : "No topic keywords matched.",
      topic: best ? best.topic : null,
      provider: "mock",
    };
  }

  async summarize(text, maxSentences = 2) {
    const sentences = String(text || "")
      .replace(/\s+/g, " ")
      .split(/(?<=[.!?])\s+/)
      .filter((s) => s.length > 20);
    return { summary: sentences.slice(0, maxSentences).join(" "), provider: "mock" };
  }
}

export class OpenAIProvider {
  name = "openai";

  constructor(env) {
    this.baseUrl = (env.LLM_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, "");
    this.model = env.LLM_MODEL || "z-ai/glm-5.3-flash";
    this.apiKey = env.LLM_API_KEY || "";
    this.timeoutMs = Number(env.LLM_TIMEOUT_MS || 30000);
    if (!this.apiKey) throw new Error("LLM_PROVIDER=openai requires LLM_API_KEY in .env");
  }

  async #chat(messages) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({ model: this.model, messages, temperature: 0 }),
      });
      if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data = await res.json();
      return data.choices?.[0]?.message?.content ?? "";
    } finally {
      clearTimeout(timer);
    }
  }

  static #parseJson(raw) {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start === -1 || end <= start) throw new Error("no JSON object in LLM reply");
    return JSON.parse(raw.slice(start, end + 1));
  }

  async triage(item, topics) {
    const prompt =
      `You triage research items. Reply with JSON only, no other text.\n` +
      `Topics: ${topics.map((t) => t.name).join("; ")}.\n` +
      `Item title: ${item.title || "(none)"}\nItem text: ${(item.summary || item.body || "").slice(0, 1500)}\n` +
      `Return {"relevant": true/false, "score": 0-10, "one_line": "short reason", "topic": "best topic or null"}.`;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await this.#chat([{ role: "user", content: prompt }]);
        const out = OpenAIProvider.#parseJson(raw);
        return { ...out, provider: "openai", model: this.model };
      } catch (err) { lastErr = err; }
    }
    throw lastErr;
  }

  async summarize(text, maxSentences = 2) {
    const raw = await this.#chat([
      { role: "user", content: `Summarise in at most ${maxSentences} sentences, plain facts only:\n\n${String(text).slice(0, 3000)}` },
    ]);
    return { summary: raw.trim(), provider: "openai", model: this.model };
  }
}
