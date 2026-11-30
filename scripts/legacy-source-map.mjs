#!/usr/bin/env node
/**
 * legacy-source-map.mjs — 迁移卡旧号到精确事件锚点（P1-04）
 *
 * 只读 map：列出每张迁移实体的旧号、现 ID、旧来源、当前可见性，以及能否用
 * body_sha256 在 events.db 中唯一匹配到用户事件。
 *
 * apply：只回填唯一精确匹配且事件不敏感的用户原话；写前备份实体文件并加审计。
 * 旧日期来源保留在 legacy_source 里供历史审计，但默认可见性以精确锚点为准。
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, copyFileSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { sourceVisibility } from "../lib/source-visibility.js";

const ANCHOR = /^events\.db:cp-evt-v2:[a-f0-9]{32}$/i;

function walk(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.name.endsWith(".json")) acc.push(full);
  }
  return acc;
}

function sha(value) {
  return createHash("sha256").update(value).digest("hex");
}

function standardAnchor(instance, mid) {
  return "events.db:cp-evt-v2:" + createHash("sha256").update(String(instance) + "\0" + String(mid)).digest("hex").slice(0, 32);
}

function entityVisible(allows, entity) {
  const precise = entity.source?.source_ref;
  if (typeof precise === "string" && ANCHOR.test(precise)) return allows(precise, entity.scope);
  return [precise, entity.source?.legacy_source, entity.source?.legacy_candidate_source_ref]
    .every((ref) => allows(ref, entity.scope));
}

export function buildMap(root) {
  const db = new DatabaseSync(join(root, "events.db"), { readOnly: true });
  const events = db.prepare("SELECT instance, mid, role, content, ts, sensitive FROM events WHERE role = 'user' AND content IS NOT NULL").all();
  db.close();
  const byHash = new Map();
  for (const event of events) {
    const content = String(event.content || "");
    for (const variant of [content, content.trim()]) {
      const hash = sha(variant);
      const list = byHash.get(hash) || [];
      if (!list.some((item) => item.instance === event.instance && item.mid === event.mid)) list.push(event);
      byHash.set(hash, list);
    }
  }
  const allows = sourceVisibility(root);
  const rows = [];
  for (const file of walk(join(root, "domains")).sort()) {
    const entity = JSON.parse(readFileSync(file, "utf8"));
    const current = (entity.versions || []).find((version) => version.memory_id === entity.current_memory_id);
    const bodyHash = entity.migration?.legacy?.body_sha256;
    const matches = bodyHash ? (byHash.get(bodyHash) || []) : [];
    const match = matches.length === 1 ? matches[0] : null;
    const anchor = match ? standardAnchor(match.instance, match.mid) : null;
    const visibilityNow = entityVisible(allows, entity);
    const visibilityAfter = anchor ? allows(anchor, entity.scope) : false;
    rows.push({
      file,
      entity_id: entity.entity_id,
      legacy_id: entity.source?.legacy_id || null,
      legacy_source: entity.source?.legacy_source || null,
      source_ref: entity.source?.source_ref || null,
      primary_domain: entity.primary_domain,
      scope: entity.scope,
      state: current?.state || null,
      body_sha256: bodyHash || null,
      match_state: matches.length === 0 ? "missing" : matches.length === 1 ? "exact" : "ambiguous",
      match: match ? { instance: match.instance, mid: match.mid, ts: match.ts, sensitive: Number(match.sensitive || 0) } : null,
      anchor,
      visibility_now: visibilityNow,
      visibility_after: visibilityAfter,
    });
  }
  return {
    root,
    total: rows.length,
    exact: rows.filter((row) => row.match_state === "exact").length,
    ambiguous: rows.filter((row) => row.match_state === "ambiguous").length,
    missing: rows.filter((row) => row.match_state === "missing").length,
    hidden_now: rows.filter((row) => !row.visibility_now).length,
    recoverable: rows.filter((row) => !row.visibility_now && row.visibility_after).length,
    rows,
  };
}

export function applyExact(root) {
  const mapped = buildMap(root);
  const backup = join(root, "backup", "source-backfill-" + new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(backup, { recursive: true });
  let updated = 0;
  let skipped = 0;
  for (const row of mapped.rows) {
    if (row.match_state !== "exact" || !row.anchor || row.match?.sensitive || !row.visibility_after || row.source_ref === row.anchor) {
      skipped += 1;
      continue;
    }
    const entity = JSON.parse(readFileSync(row.file, "utf8"));
    copyFileSync(row.file, join(backup, row.entity_id + ".json"));
    entity.source = { ...(entity.source || {}), source_ref: row.anchor };
    entity.audit = [...(entity.audit || []), {
      event: "source_backfilled",
      at: new Date().toISOString(),
      actor: "system",
      from: entity.source.legacy_source || null,
      to: row.anchor,
    }];
    const tmp = row.file + ".tmp-" + randomBytes(3).toString("hex");
    writeFileSync(tmp, JSON.stringify(entity, null, 2) + "\n", "utf8");
    renameSync(tmp, row.file);
    updated += 1;
  }
  return { ok: true, updated, skipped, backup, before: { hidden: mapped.hidden_now, recoverable: mapped.recoverable } };
}

function parseArgs() {
  const args = process.argv.slice(2);
  const get = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  return { command: args[0], root: get("--root"), out: get("--out") };
}

const { command, root, out } = parseArgs();
if (!command || !root) {
  process.stderr.write("用法: legacy-source-map.mjs map|apply --root <instance> [--out <file>]\n");
  process.exit(2);
}
try {
  if (command === "map") {
    const result = buildMap(root);
    if (out) writeFileSync(out, JSON.stringify(result, null, 2) + "\n", "utf8");
    process.stdout.write(JSON.stringify({
      root: result.root, total: result.total, exact: result.exact, ambiguous: result.ambiguous,
      missing: result.missing, hidden_now: result.hidden_now, recoverable: result.recoverable,
      ...(out ? { out } : {}),
    }, null, 2) + "\n");
  } else if (command === "apply") {
    process.stdout.write(JSON.stringify(applyExact(root), null, 2) + "\n");
  } else {
    throw new Error("未知命令: " + command);
  }
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(error.message || error) }, null, 2) + "\n");
  process.exitCode = 2;
}
