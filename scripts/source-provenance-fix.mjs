#!/usr/bin/env node
/**
 * source-provenance-fix.mjs — 迁移卡来源锚点回填 + 源事件作用域改标（P1-04，2026-12-01 用户裁决）
 *
 * 背景：legacy-source-map.mjs 的 apply 只认 body_sha256 全等匹配，
 *   「卡片正文是原话前缀 / 引用了原话 / 是指令的成果综合」一律判 missing。
 *   用户 2026-12-01 裁决：认逐字 + 前缀 + 被引用三档，由人工逐张指认事件号。
 * 另一半：events.scope 迁移默认全是 workspace，导致 global 偏好卡拿不到可用来源。
 *   用户裁决＝把这几条**语义上就是跨项目偏好**的源事件改标 global（不动 content、不放宽隐私规则）。
 *
 * 纪律：只改 source_ref 与 events.scope 两处派生元数据；写前备份实体文件与旧 scope；
 *   每步写审计；rollback 按备份逐项还原。不改 content，不删事件。
 *
 * 用法（需 --experimental-sqlite）：
 *   node scripts/source-provenance-fix.mjs plan     --root <instance> --manifest <json>
 *   node scripts/source-provenance-fix.mjs apply    --root <instance> --manifest <json>
 *   node scripts/source-provenance-fix.mjs rollback --root <instance> --backup <dir>
 *
 * manifest: { "reclass": [{"event_id":N,"scope":"global","reason":"…"}],
 *             "anchors": [{"legacy_id":"YYYYMMDD-NNNN","event_id":N,"relation":"verbatim|prefix|quoted"}] }
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, copyFileSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { sourceVisibility } from "../lib/source-visibility.js";

const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
const command = process.argv[2];
const ROOT = arg("--root");
const MANIFEST = arg("--manifest");
const BACKUP = arg("--backup");
const out = (o) => process.stdout.write(JSON.stringify(o, null, 2) + "\n");
const fail = (m) => { out({ ok: false, error: m }); process.exit(1); };

if (!ROOT) fail("缺少 --root");

function walk(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.name.endsWith(".json")) acc.push(p);
  }
  return acc;
}
const anchorOf = (instance, mid) =>
  "events.db:cp-evt-v2:" + createHash("sha256").update(String(instance) + "\0" + String(mid)).digest("hex").slice(0, 32);
// 记忆卡正文被当成 user 事件入账的形态；这类行不得作为来源锚点。
const MEMORY_ECHO = /^\s*\[记忆条目\s+\d{8}-\d{4}\.md\]/;

function entityIndex() {
  const map = new Map();
  for (const file of walk(join(ROOT, "domains"))) {
    let e; try { e = JSON.parse(readFileSync(file, "utf8")); } catch { continue; }
    const lid = e.source?.legacy_id;
    if (lid) map.set(lid, { file, entity: e });
  }
  return map;
}
function currentOf(e) { return (e.versions || []).find(v => v.memory_id === e.current_memory_id); }

// 判据必须与引擎 memory-domains.js:623 entitySourceVisible 完全一致：
// 有标准锚点时**只看锚点**，历史 date-only 标签不再继续遮挡已回填的卡。
const STANDARD = /^events\.db:cp-evt-v2:[a-f0-9]{32}$/i;
function stats() {
  const allows = sourceVisibility(ROOT);
  let total = 0, active = 0, visible = 0, hidden = 0;
  for (const { entity } of entityIndex().values()) {
    total++;
    const v = currentOf(entity);
    if (!v || v.state !== "active") continue;
    active++;
    const precise = entity.source?.source_ref;
    const ok = (typeof precise === "string" && STANDARD.test(precise))
      ? allows(precise, entity.scope)
      : [precise, entity.source?.legacy_source, entity.source?.legacy_candidate_source_ref].every(r => allows(r, entity.scope));
    if (ok) visible++; else hidden++;
  }
  return { total, active, visible, hidden };
}

if (command === "rollback") {
  if (!BACKUP || !existsSync(BACKUP)) fail("缺少有效 --backup");
  const manifest = JSON.parse(readFileSync(join(BACKUP, "rollback-manifest.json"), "utf8"));
  let restored = 0;
  for (const item of manifest.entities || []) {
    if (existsSync(item.backup)) { copyFileSync(item.backup, item.file); restored++; }
  }
  const db = new DatabaseSync(join(ROOT, "events.db"));
  let scopes = 0;
  for (const s of manifest.scopes || []) { db.prepare("UPDATE events SET scope=? WHERE id=?").run(s.old_scope, s.event_id); scopes++; }
  db.close();
  out({ ok: true, restored, scopes, after: stats() });
  process.exit(0);
}

if (!MANIFEST || !existsSync(MANIFEST)) fail("缺少有效 --manifest");
const spec = JSON.parse(readFileSync(MANIFEST, "utf8"));
const idx = entityIndex();
const db = new DatabaseSync(join(ROOT, "events.db"), { readOnly: command === "plan" });
const hasScope = db.prepare("PRAGMA table_info(events)").all().some(r => r.name === "scope");
if (!hasScope && command === "apply") { db.close(); fail("events 表无 scope 列：先用新引擎打开一次 events.db 触发迁移"); }

const anchorRows = [];
for (const a of spec.anchors || []) {
  const hit = idx.get(a.legacy_id);
  if (!hit) { db.close(); fail(`找不到实体: ${a.legacy_id}`); }
  const ev = db.prepare("SELECT id, instance, mid, role, sensitive, scope, content FROM events WHERE id=?").get(a.event_id);
  if (!ev) { db.close(); fail(`找不到事件: ${a.event_id}`); }
  if (ev.role !== "user") { db.close(); fail(`事件 ${a.event_id} 不是 user 原话（role=${ev.role}）`); }
  if (Number(ev.sensitive) !== 0) { db.close(); fail(`事件 ${a.event_id} 敏感，不可作来源`); }
  if (String(ev.instance) === "redact") { db.close(); fail(`事件 ${a.event_id} 是撤回审计行`); }
  // 记忆回显不是原话（2026-12-01 审计）：库里有 role=user 但正文形如
  //   `[记忆条目 20260807-0008.md] …` 的行——那是记忆卡正文被当成用户发言入账。
  //   拿它当来源锚点＝用记忆证明记忆的自证循环，必须拒绝。
  if (MEMORY_ECHO.test(String(ev.content || ""))) { db.close(); fail(`事件 ${a.event_id} 是记忆条目回显，不是用户原话，不可作来源锚点（自证循环）`); }
  anchorRows.push({ ...a, file: hit.file, entity: hit.entity, ev, anchor: anchorOf(ev.instance, ev.mid) });
}
const reclassRows = [];
for (const r of spec.reclass || []) {
  const ev = db.prepare("SELECT id, role, scope FROM events WHERE id=?").get(r.event_id);
  if (!ev) { db.close(); fail(`找不到事件: ${r.event_id}`); }
  if (!/^(global|workspace|agent)$/.test(r.scope)) { db.close(); fail(`非法 scope: ${r.scope}`); }
  reclassRows.push({ ...r, old_scope: ev.scope || "workspace" });
}

if (command === "plan") {
  const allows = sourceVisibility(ROOT);
  out({
    ok: true, before: stats(),
    anchors: anchorRows.map(a => ({
      legacy_id: a.legacy_id, event_id: a.event_id, relation: a.relation,
      entity_scope: a.entity.scope, event_scope: a.ev.scope || "workspace",
      visible_now: (typeof a.entity.source?.source_ref === "string" && STANDARD.test(a.entity.source.source_ref))
        ? allows(a.entity.source.source_ref, a.entity.scope)
        : [a.entity.source?.source_ref, a.entity.source?.legacy_source, a.entity.source?.legacy_candidate_source_ref].every(r => allows(r, a.entity.scope)),
      visible_with_anchor_and_reclass: a.entity.scope !== "global" || (spec.reclass || []).some(r => r.event_id === a.event_id && r.scope === "global"),
    })),
    reclass: reclassRows.map(r => ({ event_id: r.event_id, from: r.old_scope, to: r.scope, reason: r.reason })),
  });
  db.close();
  process.exit(0);
}

if (command !== "apply") { db.close(); fail("未知命令: " + command); }

const backup = join(ROOT, "backup", "provenance-fix-" + new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(backup, { recursive: true });
const rollbackManifest = { at: new Date().toISOString(), entities: [], scopes: [] };
const at = new Date().toISOString();

for (const a of anchorRows) {
  const bak = join(backup, a.entity.entity_id + ".json");
  copyFileSync(a.file, bak);
  rollbackManifest.entities.push({ file: a.file, backup: bak });
  const e = JSON.parse(readFileSync(a.file, "utf8"));
  const from = e.source?.source_ref || null;
  e.source = { ...(e.source || {}), source_ref: a.anchor };
  e.audit = [...(e.audit || []), {
    event: "source_backfilled", at, actor: "user",
    from, to: a.anchor, relation: a.relation, event_id: a.event_id,
    note: "用户 2026-12-01 裁决：认逐字/前缀/被引用三档，人工指认事件号",
  }];
  const tmp = a.file + ".tmp-" + randomBytes(3).toString("hex");
  writeFileSync(tmp, JSON.stringify(e, null, 2) + "\n", "utf8");
  renameSync(tmp, a.file);
}
for (const r of reclassRows) {
  db.prepare("UPDATE events SET scope=? WHERE id=?").run(r.scope, r.event_id);
  rollbackManifest.scopes.push({ event_id: r.event_id, old_scope: r.old_scope, new_scope: r.scope });
}
writeFileSync(join(backup, "rollback-manifest.json"), JSON.stringify(rollbackManifest, null, 2) + "\n", "utf8");
db.close();
out({ ok: true, backup, anchors: anchorRows.length, reclass: reclassRows.length, after: stats() });
