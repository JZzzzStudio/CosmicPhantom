// lib/always-inject.js — 开工固定注入的活跃记忆（2026-12-08；2026-12-09 支持按域全选）。
// alwaysInject 两种条目：字符串 memory_id 精确指定；{"domain":"preference","select":"all-active"} 整域活跃卡。
// 域内顺序与权威树一致（updated_at 降序、entity_id 升序）；超预算按整卡从尾部丢弃并显式列出 memory_id，不静默截断。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const DOMAINS = ["project", "preference", "knowledge"];
const OPEN = `<cp-always-inject source="cosmic-phantom">\n`;
const CLOSE = `\n</cp-always-inject>\n`;

function renderMemory(version, entity) {
  return `<memory id="${version.memory_id}" domain="${entity.primary_domain}" scope="${entity.scope}">\n${version.content}\n</memory>`;
}

function authorityOrder(a, b) {
  return String(b.entity.updated_at || "").localeCompare(String(a.entity.updated_at || ""))
    || String(a.entity.entity_id).localeCompare(String(b.entity.entity_id));
}

export function loadAlwaysInject(root, config) {
  const entries = Array.isArray(config?.alwaysInject) ? config.alwaysInject : [];
  const ids = entries.filter((e) => typeof e === "string" && e.trim());
  const selects = entries.filter((e) => e && typeof e === "object" && DOMAINS.includes(e.domain) && e.select === "all-active");
  const budget = Number(config?.alwaysInjectBytes) || 6000;
  const errors = [];
  const empty = { blocks: [], found: [], rendered: [], missing: [], dropped: [], errors, bytes: 0 };
  if (!ids.length && !selects.length) return empty;

  const byId = new Map();
  const byDomain = new Map(selects.map((s) => [s.domain, []]));
  for (const domain of DOMAINS) {
    const dir = join(root, "domains", domain, "memories");
    if (!existsSync(dir)) {
      if (byDomain.has(domain)) errors.push(`域目录不存在: domains/${domain}/memories`);
      continue;
    }
    let files = [];
    try { files = readdirSync(dir).filter((name) => name.endsWith(".json")); }
    catch (error) { errors.push(`域目录读取失败: domains/${domain}/memories（${error.message}）`); continue; }
    for (const file of files) {
      let entity;
      try { entity = JSON.parse(readFileSync(join(dir, file), "utf8")); } catch { continue; }
      for (const version of entity.versions || []) {
        if (version.state !== "active") continue;
        const hit = { version, entity };
        if (ids.includes(version.memory_id)) byId.set(version.memory_id, hit);
        if (byDomain.has(domain)) byDomain.get(domain).push(hit);
      }
    }
  }

  const selected = [];
  const seen = new Set();
  const missing = [];
  const push = (hit) => {
    const id = hit.version.memory_id;
    if (seen.has(id)) return;
    seen.add(id);
    selected.push({ id, text: renderMemory(hit.version, hit.entity) });
  };
  for (const id of ids) {
    const hit = byId.get(id);
    if (!hit) { missing.push(id); continue; }
    push(hit);
  }
  for (const [, hits] of byDomain) {
    hits.sort(authorityOrder);
    for (const hit of hits) push(hit);
  }
  const found = selected.map((p) => p.id);
  if (!selected.length) return { ...empty, missing };

  // 预算：整卡从尾部丢弃，丢弃清单显式进块；只有清单本身都装不下时才字节截断兜底。
  const kept = [...selected];
  const dropped = [];
  const render = () => OPEN
    + kept.map((p) => p.text).join("\n")
    + (dropped.length ? `\n[固定注入超预算，未注入 ${dropped.length} 条: ${dropped.join(", ")}]` : "")
    + CLOSE;
  let text = render();
  while (Buffer.byteLength(text, "utf8") > budget && kept.length) {
    dropped.unshift(kept.pop().id);
    text = render();
  }
  if (Buffer.byteLength(text, "utf8") > budget) {
    const marker = "\n[固定注入超预算已截断]";
    const keep = Math.max(0, budget - Buffer.byteLength(marker, "utf8"));
    text = Buffer.from(text, "utf8").subarray(0, keep).toString("utf8") + marker;
  }
  return {
    blocks: [{ id: "cp-always", text }],
    found,
    rendered: kept.map((p) => p.id),
    missing,
    dropped,
    errors,
    bytes: Buffer.byteLength(text, "utf8"),
  };
}