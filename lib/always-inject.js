// lib/always-inject.js — 开工固定注入的活跃记忆（2026-12-08）。
// 由 inject.config.json 的 alwaysInject（memory_id 列表）指定；只读 active 版本，按字节预算截断。
// 用途：把「最基本的设定」（如回复偏好）固定带进每个新会话，不依赖检索是否命中。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const DOMAINS = ["project", "preference", "knowledge"];

function truncateBytes(text, maxBytes) {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  return Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8") + "\n[固定注入超预算已截断]";
}

export function loadAlwaysInject(root, config) {
  const ids = Array.isArray(config?.alwaysInject) ? config.alwaysInject.filter((id) => typeof id === "string" && id.trim()) : [];
  const budget = Number(config?.alwaysInjectBytes) || 6000;
  if (!ids.length) return { blocks: [], found: [], missing: [], bytes: 0 };

  const found = new Map();
  for (const domain of DOMAINS) {
    const dir = join(root, "domains", domain, "memories");
    if (!existsSync(dir)) continue;
    let files = [];
    try { files = readdirSync(dir).filter((name) => name.endsWith(".json")); } catch { continue; }
    for (const file of files) {
      let entity;
      try { entity = JSON.parse(readFileSync(join(dir, file), "utf8")); } catch { continue; }
      for (const version of entity.versions || []) {
        if (ids.includes(version.memory_id) && version.state === "active") found.set(version.memory_id, { version, entity });
      }
    }
  }

  const parts = [];
  const missing = [];
  for (const id of ids) {
    const hit = found.get(id);
    if (!hit) { missing.push(id); continue; }
    parts.push(`<memory id="${id}" domain="${hit.entity.primary_domain}" scope="${hit.entity.scope}">\n${hit.version.content}\n</memory>`);
  }
  if (!parts.length) return { blocks: [], found: [...found.keys()], missing, bytes: 0 };

  const text = truncateBytes(`<cp-always-inject source="cosmic-phantom">\n${parts.join("\n")}\n</cp-always-inject>\n`, budget);
  return { blocks: [{ id: "cp-always", text }], found: [...found.keys()], missing, bytes: Buffer.byteLength(text, "utf8") };
}
