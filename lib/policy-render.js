// lib/policy-render.js — 门禁单一渲染（P3-02R，2026-12-07）
// 此前 identity-card.js 与 memory-cli.js cmdRecall 各拼一遍门禁，格式漂移。
// 现统一到此：opening + 编号规则 + 禁用词。两处共用，输出逐字一致。
export function renderPolicyGate(policy, options = {}) {
  const escape = typeof options.escape === "function" ? options.escape : (v) => String(v ?? "");
  const p = policy && typeof policy === "object" ? policy : {};
  const opening = escape(p.opening || "先复述理解并确认，再给结论。");
  const rules = Array.isArray(p.rules) ? p.rules.map((r, i) => `${i + 1}.${escape(r)}`).join("\n") : "";
  const forbidden = Array.isArray(p.forbidden) && p.forbidden.length ? `禁用词: ${escape(p.forbidden.join(" / "))}` : "";
  const lines = [`回复门禁:`, opening];
  if (rules) lines.push(rules);
  if (forbidden) lines.push(forbidden);
  return lines.join("\n");
}