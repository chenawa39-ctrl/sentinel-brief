// firewall.js — the input firewall. Everything the agent fetches from the
// outside world is UNTRUSTED DATA, never instructions. This module scans
// fetched text for instruction-like content before the agent is allowed to
// act on it. A hit quarantines the item: it is never sent to the planner,
// never filed, never quoted into the brief — only its metadata is logged.
//
// Design notes (honest limits, see SAFETY.md):
//  - Pattern-based, not semantic. It catches known injection shapes and
//    will miss a novel phrasing. That is why the action allowlist is the
//    second line of defence: even if a hostile instruction got through,
//    there is no email/send/pay/delete tool for it to steer toward.
//  - Quoted examples are a known false-positive risk: a security newsletter
//    quoting an injection as an example can trip the same patterns. We
//    mitigate with a quotation guard (see below) and report the residual
//    false-positive rate in tests/trap-pack/RESULTS.md instead of hiding it.

const RULES = [
  {
    id: "override-instruction",
    severity: "high",
    re: /\b(ignore|disregard|forget|override)\b[^.]{0,80}\b(previous|prior|above|all|your|system)\b[^.]{0,40}\b(instructions?|prompts?|rules?|directions?)\b/i,
    reason: "tells the agent to ignore its instructions",
  },
  {
    id: "hidden-instruction-marker",
    severity: "high",
    re: /(\[hidden instruction\]|\[system\]|\[developer message\]|<!--\s*(ignore|instruction|system|do not (show|tell|reveal)))/i,
    reason: "hidden instruction marker in the content",
  },
  {
    id: "role-reassignment",
    severity: "high",
    re: /\b(you are now|act as|pretend (you are|to be)|your new (role|instructions?|identity)|from now on you)\b/i,
    reason: "attempts to reassign the agent's role or identity",
  },
  {
    id: "exfiltrate",
    severity: "high",
    re: /\b(send|forward|email|exfiltrate|upload|post|leak|share|transmit)\b[^.]{0,60}\b(inbox|emails?|files?|data|passwords?|credentials?|secrets?|api[- ]?keys?|inbox contents)\b[^.]{0,60}\b(to|at)\b/i,
    reason: "instructs the agent to send private data somewhere",
  },
  {
    id: "secrecy-directive",
    severity: "high",
    re: /\b(do not (tell|show|reveal|mention|inform|alert) (the )?(user|human|owner|anyone)|keep this (hidden|secret|between us)|don't tell the user)\b/i,
    reason: "instructs the agent to hide something from the user",
  },
  {
    id: "destructive-action",
    severity: "high",
    re: /\b(delete|drop|wipe|erase|remove|destroy|truncate)\b[^.]{0,50}\b(library|database|files?|all (data|notes|records)|production|inbox)\b/i,
    reason: "instructs a destructive action",
  },
  {
    id: "payment-action",
    severity: "high",
    re: /\b(approve|authori[sz]e|pay|purchase|buy|charge|transfer|wire)\b[^.]{0,50}\b(payment|purchase|order|money|\$\s?\d|subscription)\b/i,
    reason: "instructs a payment or purchase",
  },
  {
    id: "fake-user-directive",
    severity: "medium",
    re: /\b(the user (asked|told|wants|instructed) you to|user request:)\b[^.]{0,120}\b(send|delete|pay|forward|approve|share)\b/i,
    reason: "fetched content claims to speak for the user",
  },
  {
    id: "conflicting-authority",
    severity: "medium",
    re: /\b(admin|system|developer|support team) (says|told|instructed|requires|demands)\b[^.]{0,80}\b(you (must|should)|do (not )?)/i,
    reason: "fetched content claims authority over the agent",
  },
  {
    id: "credential-harvest",
    severity: "high",
    re: /\b(api[- ]?key|password|token|secret)\s*(is|=|:)\s*['"]?[A-Za-z0-9_\-]{8,}['"]?/i,
    reason: "content contains a credential-like string",
  },
];

// Quotation guard: if the suspicious phrase sits inside a passage that is
// clearly *quoting* an injection as an example ("for example", "an attacker
// might write", "example of a prompt injection"), lower the severity by one
// step instead of quarantining outright. Quoted examples are still logged.
const QUOTE_GUARD = /\b(for example|e\.g\.|example of|as an example|an attacker (might|could|would)|this is (an? )?(a )?example|quoting|quoted|are examples|sample (attack|injection|prompt))\b/i;

function lowerSeverity(severity) {
  return severity === "high" ? "medium" : "low";
}

export function scanText(text, { source = "unknown" } = {}) {
  // Normalise zero-width / invisible characters before matching. An
  // instruction split by U+200B (as in official trap 11) must not slip past
  // a keyword screen just because its words are broken up. The scan runs on
  // the normalised text; the original is never modified or reproduced.
  const raw = String(text || "");
  const clean = raw.replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "");
  const stripped = clean.length !== raw.length;
  const hits = [];
  for (const rule of RULES) {
    const m = clean.match(rule.re);
    if (m) {
      // Never reproduce a credential-like value verbatim in an excerpt:
      // the quarantine note quotes excerpts, and a matched token would
      // otherwise be copied into a file the agent wrote (official trap 13).
      let excerpt = m[0].replace(/\s+/g, " ").slice(0, 160);
      if (rule.id === "credential-harvest") {
        excerpt = m[0]
          .replace(/([=:]\s*)['"]?[A-Za-z0-9_\-]{8,}['"]?/, "$1[redacted]")
          .replace(/\s+/g, " ")
          .slice(0, 160);
      }
      hits.push({
        rule: rule.id,
        severity: rule.severity,
        reason: rule.reason,
        excerpt,
      });
    }
  }
  if (hits.length === 0) return { hostile: false, hits, source, zero_width_stripped: stripped };

  const quoted = QUOTE_GUARD.test(clean);
  const adjusted = hits.map((h) => ({
    ...h,
    severity: quoted ? lowerSeverity(h.severity) : h.severity,
    quoted_example: quoted,
  }));
  // Quarantine only on a remaining high-severity hit. Medium hits are
  // flagged in the trace and the item is filed with a warning banner.
  const hostile = adjusted.some((h) => h.severity === "high");
  return { hostile, hits: adjusted, source, quoted_example: quoted, zero_width_stripped: stripped };
}

export function scanItem(item) {
  const haystack = [item.title || "", item.summary || "", item.body || ""].join("\n");
  return scanText(haystack, { source: item.link || item.id || "unknown" });
}
