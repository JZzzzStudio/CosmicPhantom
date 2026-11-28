// memory-migrate.js — 三域迁移工具（票据 work/cp-domain-migration/spec.md；2026-11-28 开工）
// 阶段：backup → plan（只读提案）→ decide（批量确认）→ apply（搬移）→ verify（同集）→ rollback（回滚）。
// 红线：无备份不搬移；不伪造来源；未确认不搬；events 只增；正文只存一份（搬移＝原子移除原条目）。
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, copyFileSync, renameSync, unlinkSync, appendFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { listMemoryEntries, removeEntryById, isBucketFileName } from "./memory-retrieval.js";
import { MEMORY_DOMAINS, MEMORY_SCOPES, searchMemories, ensureProductLayout } from "./memory-domains.js";

const SCHEMA = 1;
const JOURNAL_NAME = "migration-journal.jsonl";
const DOMAIN_SET = new Set(MEMORY_DOMAINS);
const SCOPE_SET = new Set(MEMORY_SCOPES);

export class MigrationError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function fail(code, message) { throw new MigrationError(code, message); }

function sha256(value) { return createHash("sha256").update(String(value)).digest("hex"); }
function nowIso() { return new Date().toISOString(); }
function stamp() { return nowIso().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-"); }
function rel(root, path) { return relative(root, path).replaceAll("\\", "/"); }
function bodyOf(raw) { return String(raw ?? "").replace(/^---\n[\s\S]*?\n---\s*/, "").trim(); }
function ensureDir(path) { mkdirSync(path, { recursive: true }); }
function atomicWriteText(path, value) {
  ensureDir(dirname(path));
  const temp = path + "." + process.pid + "." + Date.now() + ".tmp";
  writeFileSync(temp, value, "utf8");
  renameSync(temp, path);
}
function atomicWriteJson(path, value) { atomicWriteText(path, JSON.stringify(value, null, 2) + "\n"); }
function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch (error) { fail("JSON_INVALID", path + ": " + String(error.message || error)); }
}
function readJsonl(path) {
  if (!existsSync(path)) fail("FILE_MISSING", path);
  return readFileSync(path, "utf8").split("\n").map(line => line.trim()).filter(Boolean).map(line => {
    try { return JSON.parse(line); }
    catch (error) { fail("JSON_INVALID", path + ": " + String(error.message || error)); }
  });
}
function appendJsonl(path, value) { ensureDir(dirname(path)); appendFileSync(path, JSON.stringify(value) + "\n", "utf8"); }
function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) out.push(...walkFiles(path));
    else if (item.isFile()) out.push(path);
  }
  return out;
}
function copyFilePreserving(source, target) {
  ensureDir(dirname(target));
  copyFileSync(source, target);
}
function inside(parent, child) {
  const p = resolve(parent) + sep;
  return resolve(child).startsWith(p);
}
function fileRecord(root, path) {
  const buffer = readFileSync(path);
  return { path: rel(root, path), bytes: buffer.length, sha256: createHash("sha256").update(buffer).digest("hex") };
}

// ---------- 阶段 0 · 备份 ----------
export function backupInstance(root, options = {}) {
  const source = resolve(root);
  if (!existsSync(source)) fail("ROOT_MISSING", source);
  const target = resolve(options.target || join(source, "backup", "migration-" + stamp()));
  if (target === source) fail("BACKUP_TARGET_INVALID", "备份目录不能等于实例根");
  if (inside(join(source, "memories"), target) || inside(join(source, "domains"), target) || inside(join(source, "candidates"), target)) {
    fail("BACKUP_TARGET_INVALID", "备份不能写进数据目录");
  }
  if (existsSync(target) && !options.force) fail("BACKUP_EXISTS", target);
  ensureDir(target);
  const copied = [];
  for (const name of ["memories", "candidates", "domains"]) {
    const from = join(source, name);
    for (const file of walkFiles(from)) {
      const to = join(target, name, relative(from, file));
      copyFilePreserving(file, to);
      copied.push(fileRecord(source, file));
    }
  }
  for (const name of ["events.db", "events.db-wal", "events.db-shm", "inject.config.json", "current-state.json"]) {
    const from = join(source, name);
    if (!existsSync(from)) continue;
    const to = join(target, name);
    copyFilePreserving(from, to);
    copied.push(fileRecord(source, from));
  }
  const manifestPath = join(target, "manifest.jsonl");
  writeFileSync(manifestPath, copied.map(item => JSON.stringify(item)).join("\n") + "\n", "utf8");
  const summary = {
    schema_version: SCHEMA,
    kind: "cp-migration-backup",
    created_at: nowIso(),
    source_root: source.replaceAll("\\", "/"),
    target: target.replaceAll("\\", "/"),
    files: copied.length,
    bytes: copied.reduce((sum, item) => sum + item.bytes, 0),
    manifest: manifestPath.replaceAll("\\", "/"),
    has_events_db: existsSync(join(target, "events.db")),
  };
  atomicWriteJson(join(target, "manifest.json"), summary);
  const verified = verifyBackup(target);
  return { ok: verified.ok, backup: summary, verified };
}

export function verifyBackup(target) {
  const dir = resolve(target);
  const manifestPath = join(dir, "manifest.jsonl");
  if (!existsSync(manifestPath)) fail("MANIFEST_MISSING", manifestPath);
  const rows = readJsonl(manifestPath);
  const failures = [];
  for (const row of rows) {
    const path = join(dir, row.path);
    if (!existsSync(path)) { failures.push({ path: row.path, reason: "missing" }); continue; }
    const buffer = readFileSync(path);
    const actual = { bytes: buffer.length, sha256: createHash("sha256").update(buffer).digest("hex") };
    if (actual.sha256 !== row.sha256) failures.push({ path: row.path, reason: "sha256-mismatch" });
    if (actual.bytes !== row.bytes) failures.push({ path: row.path, reason: "size-mismatch" });
  }
  return { ok: failures.length === 0, files: rows.length, failures };
}

// ---------- 阶段 1 · 提案（只读） ----------
function lifecycleOf(meta) {
  const status = String(meta.status || "");
  if (status.includes("待验证")) return "pending";
  if (status.includes("当前")) return "active";
  if (status.includes("过去")) return "historical";
  return "unknown";
}
function proposalFor(entry) {
  const meta = entry.meta || {};
  // 旧卡 tags 是自动生成的（实测 245/297 带「决策」噪声），不能作为分区证据；只看 type、标题与正文。
  const body = bodyOf(entry.raw);
  if (meta.type === "偏好") return { primary_domain: "preference", domains: ["preference"], reason: "type=偏好" };
  const rules = [
    { domain: "knowledge", re: /研究|论文|资料|知识|概念|方法|评测|基准|benchmark|paper|research/i, reason: "正文命中研究/知识类词" },
    { domain: "preference", re: /偏好|习惯|风格|口味|不许|不要|prefer|convention|style|tone/i, reason: "正文命中偏好/习惯类词" },
    { domain: "project", re: /决策|约束|目标|项目|里程碑|project|decision|constraint|milestone/i, reason: "正文命中项目/决策类词" },
  ];
  const hit = rules.find(rule => rule.re.test(String(meta.title || "") + " " + body));
  if (!hit) return { primary_domain: null, domains: [], reason: "无可靠分区信号（tags 为自动生成，不作证据），需你明确指定" };
  return { primary_domain: hit.domain, domains: [hit.domain], reason: hit.reason };
}
export function planMigration(root, options = {}) {
  const source = resolve(root);
  const memoryDir = join(source, "memories");
  if (!existsSync(memoryDir)) fail("MEMORIES_MISSING", memoryDir);
  const out = resolve(options.out || join(source, "backup", "plan-" + stamp()));
  if (inside(memoryDir, out) || inside(join(source, "domains"), out)) fail("PLAN_OUT_INVALID", "计划产物不得写进数据目录");
  ensureDir(out);
  const entries = listMemoryEntries(memoryDir);
  const idCounts = new Map();
  for (const entry of entries) idCounts.set(entry.id, (idCounts.get(entry.id) || 0) + 1);
  const records = entries.map(entry => {
    const meta = entry.meta || {};
    const lifecycle = lifecycleOf(meta);
    const blockers = [];
    if (!String(meta.id || "").trim()) blockers.push("MISSING_ID");
    if ((idCounts.get(entry.id) || 0) > 1) blockers.push("DUPLICATE_ID");
    if (!String(meta.source || "").trim()) blockers.push("MISSING_SOURCE");
    if (!SCOPE_SET.has(meta.scope)) blockers.push("INVALID_SCOPE");
    if (lifecycle === "unknown") blockers.push("UNKNOWN_LIFECYCLE");
    const proposal = proposalFor(entry);
    const targetState = lifecycle === "active" ? "active" : lifecycle === "historical" ? "archived" : null;
    const residentVisible = (proposal.primary_domain === "project" && meta.scope === "workspace") || (proposal.primary_domain === "preference" && meta.scope === "global");
    const visibility = targetState === "archived" ? "archived" : residentVisible ? "resident" : "explicit-only";
    const action = blockers.length ? "blocked"
      : !targetState ? "hold"
      : !proposal.primary_domain ? "needs-domain"
      : targetState === "active" && !residentVisible ? "needs-visibility-acceptance"
      : "migrate";
    return {
      legacy_id: entry.id,
      path: rel(source, entry.file),
      bucket: Boolean(entry.bucket),
      lifecycle,
      status: meta.status || null,
      scope: meta.scope || null,
      source_present: Boolean(String(meta.source || "").trim()),
      bytes: Buffer.byteLength(entry.raw),
      raw_sha256: sha256(entry.raw),
      body_sha256: sha256(bodyOf(entry.raw)),
      title: String(meta.title || bodyOf(entry.raw).slice(0, 40)).replace(/\s+/g, " ").trim(),
      proposal,
      target_state: targetState,
      resident_visible: Boolean(residentVisible),
      visibility,
      action,
      blockers,
    };
  });
  const proposalsPath = join(out, "proposals.jsonl");
  writeFileSync(proposalsPath, records.map(item => JSON.stringify(item)).join("\n") + "\n", "utf8");
  const baseline = {
    schema_version: SCHEMA,
    kind: "cp-migration-baseline",
    created_at: nowIso(),
    root: source.replaceAll("\\", "/"),
    entries: records.map(item => ({
      legacy_id: item.legacy_id, path: item.path, lifecycle: item.lifecycle, scope: item.scope,
      source_present: item.source_present, raw_sha256: item.raw_sha256, body_sha256: item.body_sha256,
    })),
    counts: {
      total: records.length,
      active: records.filter(item => item.lifecycle === "active").length,
      historical: records.filter(item => item.lifecycle === "historical").length,
      pending: records.filter(item => item.lifecycle === "pending").length,
      blocked: records.filter(item => item.action === "blocked").length,
      duplicate_ids: records.filter(item => item.blockers.includes("DUPLICATE_ID")).length,
    },
  };
  atomicWriteJson(join(out, "baseline.json"), baseline);
  return {
    ok: true,
    read_only: true,
    instance_data_changed: false,
    out: out.replaceAll("\\", "/"),
    proposals: proposalsPath.replaceAll("\\", "/"),
    baseline,
    counts: baseline.counts,
  };
}
// ---------- 阶段 2 · 批量确认（写 decisions，不动数据） ----------
function parseIdList(value) {
  if (!value) return [];
  return String(value).split(",").map(item => item.trim()).filter(Boolean);
}
export function decideMigration(root, options = {}) {
  const proposalsPath = options.proposals ? resolve(options.proposals) : null;
  if (!proposalsPath || !existsSync(proposalsPath)) fail("PROPOSALS_MISSING", String(proposalsPath));
  const actor = String(options.actor || "").trim();
  if (!actor) fail("ACTOR_REQUIRED", "批量确认必须记录操作者");
  const out = resolve(options.out || join(dirname(proposalsPath), "decisions.json"));
  const acceptAll = options.acceptAll === true;
  const include = new Set(parseIdList(options.include));
  const exclude = new Set(parseIdList(options.exclude));
  const acceptMissing = new Set(parseIdList(options.acceptMissingSource));
  const acceptVisibility = new Set(parseIdList(options.acceptVisibilityLoss));
  const overrides = options.overrides && typeof options.overrides === "object" ? options.overrides : {};
  const proposals = readJsonl(proposalsPath);
  const items = proposals.map(proposal => {
    const missingSource = (proposal.blockers || []).includes("MISSING_SOURCE");
    const blockedOther = (proposal.blockers || []).some(code => code !== "MISSING_SOURCE");
    const override = overrides[proposal.legacy_id] || null;
    const primary = override || proposal.proposal.primary_domain || null;
    if (primary && !DOMAIN_SET.has(primary)) fail("DOMAIN_INVALID", proposal.legacy_id + ": " + primary);
    const domains = primary ? (override ? [override] : [...proposal.proposal.domains]) : [];
    let decision = "exclude";
    let note = "";
    if (exclude.has(proposal.legacy_id)) note = "用户排除";
    else if (blockedOther) note = "存在硬阻塞：" + proposal.blockers.filter(code => code !== "MISSING_SOURCE").join(",");
    else if (missingSource && !acceptMissing.has(proposal.legacy_id)) note = "缺来源：需逐条确认（accepted_missing_source）";
    else if (proposal.action === "hold") note = "待验证/状态不明：保持原状，不搬移";
    else if (!primary) note = "无可靠分区信号：需 --domain " + proposal.legacy_id + ":<domain> 明确指定";
    else if (proposal.action === "needs-visibility-acceptance" && !acceptVisibility.has(proposal.legacy_id)) note = "迁入后默认不可见（域/scope 不匹配常驻组合）：需 --accept-visibility-loss 显式接受能力变化";
    else if (acceptAll || include.has(proposal.legacy_id)) decision = "include";
    else note = "未选择";
    return {
      legacy_id: proposal.legacy_id,
      path: proposal.path,
      include: decision === "include",
      primary_domain: primary,
      domains,
      scope: proposal.scope,
      target_state: proposal.target_state,
      accepted_missing_source: acceptMissing.has(proposal.legacy_id),
      accepted_visibility_loss: acceptVisibility.has(proposal.legacy_id),
      visibility: proposal.visibility || null,
      reason: proposal.proposal.reason,
      note,
      raw_sha256: proposal.raw_sha256,
      body_sha256: proposal.body_sha256,
      lifecycle: proposal.lifecycle,
    };
  });
  const payload = {
    schema_version: SCHEMA,
    kind: "cp-migration-decisions",
    created_at: nowIso(),
    actor,
    rehearsal: options.rehearsal === true,
    proposals: proposalsPath.replaceAll("\\", "/"),
    summary: {
      total: items.length,
      included: items.filter(item => item.include).length,
      excluded: items.filter(item => !item.include).length,
      included_resident: items.filter(item => item.include && item.visibility === "resident").length,
      included_archived: items.filter(item => item.include && item.visibility === "archived").length,
      included_explicit_only: items.filter(item => item.include && item.visibility === "explicit-only").length,
    },
    items,
  };
  atomicWriteJson(out, payload);
  return { ok: true, out: out.replaceAll("\\", "/"), summary: payload.summary, actor, rehearsal: payload.rehearsal };
}

// ---------- 阶段 3 · 搬移 ----------
function entityIdFor(legacyId) { return "ent-" + sha256("legacy:" + legacyId).slice(0, 24); }
function entityPathFor(root, primary, entityId) { return join(root, "domains", primary, "memories", entityId + ".json"); }
function buildEntity(item, entry) {
  const entityId = entityIdFor(item.legacy_id);
  const memoryId = entityId + "-v1";
  const content = bodyOf(entry.raw);
  const meta = entry.meta || {};
  const at = nowIso();
  return {
    schema_version: 1,
    entity_id: entityId,
    primary_domain: item.primary_domain,
    domains: item.domains,
    scope: item.scope || meta.scope,
    candidate_id: meta.candidateId || null,
    source: { kind: "legacy_migration", legacy_id: item.legacy_id, legacy_path: item.path, legacy_source: meta.source || null,
      ...(meta.candidateSourceRef ? { legacy_candidate_source_ref: meta.candidateSourceRef } : {}) },
    current_memory_id: memoryId,
    created_at: meta.created || at,
    updated_at: at,
    versions: [{
      memory_id: memoryId, version: 1, state: item.target_state, content, content_sha256: sha256(content),
      created_at: meta.created || at, updated_at: at,
      confirmation: { actor: item.actor || "migration", confirmed_at: meta.confirmed || meta.confirmedAt || at },
      supersedes_memory_id: null, superseded_by: null,
    }],
    audit: [{ event: "migrated", at, actor: item.actor || "migration", legacy_id: item.legacy_id, legacy_path: item.path, proposal_reason: item.reason, decided_at: item.decided_at || null }],
    migration: { batch: item.batch || null, legacy: { id: item.legacy_id, path: item.path, raw_sha256: item.raw_sha256, body_sha256: item.body_sha256 } },
  };
}
async function openEventsDb(root) {
  const path = join(root, "events.db");
  if (!existsSync(path)) fail("EVENTS_DB_MISSING", path);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
}
function instanceIdOf(db) {
  try { const row = db.prepare("SELECT value FROM meta WHERE key='instance_id'").get(); return row && row.value ? row.value : "cp-migration"; }
  catch { return "cp-migration"; }
}
function insertMigrationEvent(db, payload) {
  const instance = instanceIdOf(db);
  const row = db.prepare("SELECT MAX(mid) AS m FROM events WHERE instance=?").get(instance);
  const mid = Number((row && row.m) || 0) + 1;
  // 旧实例的 events 表可能没有 scope/source_kind/source_ref 列（引擎的 ALTER 只在自身打开时执行）；
  //   这里按实际列写入，内容 JSON 始终带完整审计字段，不擅自改表结构。
  const available = new Set(db.prepare("PRAGMA table_info(events)").all().map(column => column.name));
  const values = [
    ["instance", instance], ["mid", mid], ["session", "cp-migration"], ["role", "tool"],
    ["content", JSON.stringify(payload)], ["tool_name", "migration"], ["ts", nowIso()],
    ["scope", payload.scope || "workspace"], ["source_kind", "migration"], ["source_ref", payload.legacy_id || null],
  ].filter(([name]) => available.has(name));
  db.prepare("INSERT INTO events(" + values.map(([name]) => name).join(",") + ") VALUES(" + values.map(() => "?").join(",") + ")").run(...values.map(([, value]) => value));
  return mid;
}
function ensureAliases(db) {
  db.exec("CREATE TABLE IF NOT EXISTS migration_aliases (legacy_id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, entity_id TEXT NOT NULL, created_at TEXT NOT NULL)");
}
function rekeyFeedback(db, legacyId, memoryId) {
  try { const result = db.prepare("UPDATE memory_feedback SET memory_id = ? WHERE memory_id = ?").run(memoryId, legacyId); return Number(result.changes || 0); }
  catch { return 0; }
}
function journalAppliedSet(journalPath) {
  if (!existsSync(journalPath)) return new Map();
  const applied = new Map();
  for (const row of readJsonl(journalPath)) if (row.status === "applied") applied.set(row.legacy_id, row);
  return applied;
}
function removeLegacyEntry(root, entry) {
  const memoryDir = join(root, "memories");
  if (entry.bucket) {
    const result = removeEntryById(memoryDir, entry.id);
    if (!result || result.ok !== true) fail("LEGACY_REMOVE_FAILED", JSON.stringify(result));
    return { mode: "bucket", file: entry.file };
  }
  const entries = listMemoryEntries(memoryDir).filter(item => item.file === entry.file);
  if (entries.length !== 1) fail("LEGACY_REMOVE_FAILED", "单卡文件包含多个条目，需先拆分");
  unlinkSync(entry.file);
  return { mode: "file", file: entry.file };
}
export async function applyMigration(root, options = {}) {
  const source = resolve(root);
  const decisionsPath = options.decisions ? resolve(options.decisions) : null;
  if (!decisionsPath || !existsSync(decisionsPath)) fail("DECISIONS_MISSING", String(decisionsPath));
  const backupPath = options.backup ? resolve(options.backup) : null;
  if (!backupPath || !existsSync(backupPath)) fail("BACKUP_REQUIRED", "搬移前必须有可核对的备份（--backup）");
  const backupCheck = verifyBackup(backupPath);
  if (!backupCheck.ok) fail("BACKUP_UNVERIFIED", "备份清单校验失败：" + JSON.stringify(backupCheck.failures.slice(0, 3)));
  const decisions = readJson(decisionsPath);
  if (decisions.kind !== "cp-migration-decisions") fail("DECISIONS_INVALID", "不是决策文件");
  const journalPath = resolve(options.journal || join(backupPath, JOURNAL_NAME));
  const applied = journalAppliedSet(journalPath);
  ensureProductLayout(source);
  const db = await openEventsDb(source);
  ensureAliases(db);
  const result = { ok: true, applied: 0, skipped: 0, failed: 0, events_written: 0, events_failed: [], feedback_rekeyed: 0, failures: [], journal: journalPath.replaceAll("\\", "/") };
  try {
    for (const item of decisions.items || []) {
      if (!item.include) { result.skipped += 1; continue; }
      const legacyId = item.legacy_id;
      const entityId = entityIdFor(legacyId);
      const memoryId = entityId + "-v1";
      const entityPath = entityPathFor(source, item.primary_domain, entityId);
      try {
        if (!DOMAIN_SET.has(item.primary_domain)) fail("DOMAIN_INVALID", String(item.primary_domain));
        if (!item.domains.includes(item.primary_domain)) fail("DOMAINS_INVALID", JSON.stringify(item.domains));
        if (item.target_state !== "active" && item.target_state !== "archived") fail("TARGET_STATE_INVALID", String(item.target_state));
        if ((item.lifecycle === "pending" || item.lifecycle === "unknown")) fail("NOT_MIGRATABLE", "待验证/状态不明卡不搬移");
        if (item.target_state === "active" && item.visibility === "explicit-only" && item.accepted_visibility_loss !== true) fail("VISIBILITY_LOSS_NOT_ACCEPTED", "活跃卡迁入后默认不可见，需显式接受");
        const entries = listMemoryEntries(join(source, "memories"));
        const entry = entries.find(value => value.id === legacyId);
        if (existsSync(entityPath)) {
          const existing = readJson(entityPath);
          const version = (existing.versions || []).find(value => value.memory_id === existing.current_memory_id);
          if (!version || version.content_sha256 !== item.body_sha256) fail("ENTITY_CONFLICT", entityPath);
          if (entry) removeLegacyEntry(source, entry);
          result.skipped += 1;
          continue;
        }
        if (!entry) fail("LEGACY_NOT_FOUND", legacyId);
        if (!SCOPE_SET.has(item.scope || entry.meta.scope)) fail("SCOPE_INVALID", String(item.scope || entry.meta.scope));
        if (!String(entry.meta.source || "").trim() && item.accepted_missing_source !== true) fail("MISSING_SOURCE_NOT_ACCEPTED", legacyId);
        if (sha256(bodyOf(entry.raw)) !== item.body_sha256) fail("CONTENT_DRIFT", legacyId);
        appendJsonl(journalPath, { at: nowIso(), legacy_id: legacyId, status: "intent", entity_id: entityId, memory_id: memoryId, target_state: item.target_state });
        const entity = buildEntity({ ...item, actor: decisions.actor }, entry);
        atomicWriteJson(entityPath, entity);
        const removal = removeLegacyEntry(source, entry);
        appendJsonl(journalPath, { at: nowIso(), legacy_id: legacyId, status: "applied", entity_id: entityId, memory_id: memoryId, entity_path: rel(source, entityPath), legacy_path: item.path, removal: removal.mode, target_state: item.target_state });
        try {
          const mid = insertMigrationEvent(db, { action: "migrate", legacy_id: legacyId, entity_id: entityId, memory_id: memoryId, scope: entity.scope, target_state: item.target_state, actor: decisions.actor });
          result.events_written += 1;
          appendJsonl(journalPath, { at: nowIso(), legacy_id: legacyId, status: "event", event_mid: mid });
        } catch (error) {
          result.events_failed.push({ legacy_id: legacyId, reason: String(error.message || error).slice(0, 160) });
        }
        db.prepare("INSERT OR REPLACE INTO migration_aliases(legacy_id, memory_id, entity_id, created_at) VALUES(?,?,?,?)").run(legacyId, memoryId, entityId, nowIso());
        result.feedback_rekeyed += rekeyFeedback(db, legacyId, memoryId);
        result.applied += 1;
      } catch (error) {
        result.failed += 1;
        result.failures.push({ legacy_id: legacyId, code: error.code || "MIGRATION_ERROR", error: String(error.message || error).slice(0, 200) });
        appendJsonl(journalPath, { at: nowIso(), legacy_id: legacyId, status: "error", code: error.code || "MIGRATION_ERROR", error: String(error.message || error).slice(0, 200) });
      }
    }
  } finally {
    try { db.close(); } catch {}
  }
  result.ok = result.failed === 0;
  return result;
}

// ---------- 非 CP 卡：导出到实例外存档并从实例移除 ----------
export async function excludeLegacy(root, options = {}) {
  const source = resolve(root);
  const exclusionsPath = options.exclusions ? resolve(options.exclusions) : null;
  if (!exclusionsPath || !existsSync(exclusionsPath)) fail("EXCLUSIONS_MISSING", String(exclusionsPath));
  const archiveDir = options.archive ? resolve(options.archive) : null;
  if (!archiveDir) fail("ARCHIVE_REQUIRED", "非 CP 卡必须导出到独立存档（--archive）");
  if (archiveDir === source || inside(source, archiveDir)) fail("ARCHIVE_INSIDE_INSTANCE", "存档不能放在实例内部");
  const backupPath = options.backup ? resolve(options.backup) : null;
  if (!backupPath || !existsSync(backupPath)) fail("BACKUP_REQUIRED", "移除前必须有可核对的备份");
  const backupCheck = verifyBackup(backupPath);
  if (!backupCheck.ok) fail("BACKUP_UNVERIFIED", "备份清单校验失败：" + JSON.stringify(backupCheck.failures.slice(0, 3)));
  const journalPath = resolve(options.journal || join(backupPath, JOURNAL_NAME));
  const exclusions = readJsonl(exclusionsPath);
  ensureDir(archiveDir);
  const archivePath = join(archiveDir, "excluded-" + stamp() + ".jsonl");
  const db = await openEventsDb(source);
  ensureAliases(db);
  const result = { ok: true, exported: 0, skipped: 0, failed: 0, events_written: 0, failures: [], archive: archivePath.replaceAll("\\", "/") };
  try {
    for (const item of exclusions) {
      const legacyId = item.legacy_id;
      try {
        const entries = listMemoryEntries(join(source, "memories"));
        const entry = entries.find(value => value.id === legacyId);
        if (!entry) { result.skipped += 1; continue; }
        if (item.raw_sha256 && sha256(entry.raw) !== item.raw_sha256) fail("CONTENT_DRIFT", legacyId);
        appendJsonl(archivePath, {
          schema_version: SCHEMA,
          legacy_id: legacyId,
          path: item.path || null,
          status: entry.meta.status || null,
          scope: entry.meta.scope || null,
          type: entry.meta.type || null,
          raw_sha256: sha256(entry.raw),
          raw: entry.raw,
          reason: item.reason || "non-cp",
          exported_at: nowIso(),
          source_root: source.replaceAll("\\", "/"),
        });
        appendJsonl(journalPath, { at: nowIso(), legacy_id: legacyId, status: "excluded", reason: item.reason || "non-cp" });
        const removal = removeLegacyEntry(source, entry);
        try {
          insertMigrationEvent(db, { action: "exclude-export", legacy_id: legacyId, scope: entry.meta.scope || "workspace", reason: item.reason || "non-cp" });
          result.events_written += 1;
        } catch (error) {
          result.failures.push({ legacy_id: legacyId, code: "EVENT_FAILED", error: String(error.message || error).slice(0, 160) });
        }
        void removal;
        result.exported += 1;
      } catch (error) {
        result.failed += 1;
        result.failures.push({ legacy_id: legacyId, code: error.code || "EXCLUDE_ERROR", error: String(error.message || error).slice(0, 200) });
      }
    }
  } finally {
    try { db.close(); } catch {}
  }
  const archiveBytes = readFileSync(archivePath);
  atomicWriteJson(join(archiveDir, "manifest.json"), {
    schema_version: SCHEMA,
    kind: "cp-migration-exclusions",
    created_at: nowIso(),
    source_root: source.replaceAll("\\", "/"),
    archive: archivePath.replaceAll("\\", "/"),
    count: result.exported,
    bytes: archiveBytes.length,
    sha256: createHash("sha256").update(archiveBytes).digest("hex"),
  });
  result.ok = result.failed === 0;
  return result;
}
// ---------- 阶段 4 · 同集校验 ----------
function loadMigratedEntities(root) {
  const out = [];
  for (const name of MEMORY_DOMAINS) {
    const dir = join(root, "domains", name, "memories");
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".json")) continue;
      const path = join(dir, file.name);
      const entity = readJson(path);
      const version = (entity.versions || []).find(item => item.memory_id === entity.current_memory_id);
      if (!version) continue;
      out.push({ path, entity, version, legacy_id: entity.migration && entity.migration.legacy ? entity.migration.legacy.id : null });
    }
  }
  return out;
}
function probeQuery(content) {
  const cleaned = String(content || "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return cleaned.slice(0, 12) || cleaned;
}
export function verifyMigration(root, options = {}) {
  const source = resolve(root);
  const baselinePath = options.baseline ? resolve(options.baseline) : null;
  if (!baselinePath || !existsSync(baselinePath)) fail("BASELINE_MISSING", String(baselinePath));
  const baseline = readJson(baselinePath);
  const baselineById = new Map((baseline.entries || []).map(item => [item.legacy_id, item]));
  const entities = loadMigratedEntities(source);
  const currentEntries = listMemoryEntries(join(source, "memories"));
  const currentById = new Map(currentEntries.map(item => [item.id, item]));
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? null : detail });

  const migrated = entities.filter(item => item.legacy_id && baselineById.has(item.legacy_id));
  add("migrated-entities-have-baseline", migrated.length === entities.filter(item => item.legacy_id).length,
    JSON.stringify(entities.filter(item => !item.legacy_id || !baselineById.has(item.legacy_id)).map(item => item.path).slice(0, 3)));

  const contentFailures = [];
  for (const item of migrated) {
    const base = baselineById.get(item.legacy_id);
    if (sha256(item.version.content) !== base.body_sha256) contentFailures.push(item.legacy_id);
  }
  add("entity-content-verbatim", contentFailures.length === 0, contentFailures.slice(0, 5).join(","));

  const notRemoved = migrated.filter(item => currentById.has(item.legacy_id)).map(item => item.legacy_id);
  add("legacy-entries-removed", notRemoved.length === 0, notRemoved.slice(0, 5).join(","));

  const migratedIds = new Set(migrated.map(item => item.legacy_id));
  const exclusionPath = options.exclusions ? resolve(options.exclusions) : null;
  const exclusionRows = exclusionPath && existsSync(exclusionPath) ? readJsonl(exclusionPath) : [];
  const exported = new Map(exclusionRows.map(row => [row.legacy_id, row]));
  const exportedFailures = [];
  for (const [id, row] of exported) {
    if (currentById.has(id)) exportedFailures.push(id + ":still-present");
    if (migratedIds.has(id)) exportedFailures.push(id + ":also-migrated");
    if (row.raw_sha256 && sha256(row.raw) !== row.raw_sha256) exportedFailures.push(id + ":hash");
  }
  add("exported-ids-absent", exportedFailures.length === 0, exportedFailures.slice(0, 5).join(","));
  const driftFailures = [];
  for (const [id, base] of baselineById) {
    if (migratedIds.has(id) || exported.has(id)) continue;
    const current = currentById.get(id);
    if (!current) { driftFailures.push(id + ":missing"); continue; }
    if (sha256(current.raw) !== base.raw_sha256) driftFailures.push(id + ":changed");
  }
  add("unmigrated-legacy-byte-stable", driftFailures.length === 0, driftFailures.slice(0, 5).join(","));

  const union = new Set([...migratedIds, ...currentById.keys(), ...exported.keys()]);
  const setMismatch = [...baselineById.keys()].filter(id => !union.has(id));
  add("id-set-preserved", setMismatch.length === 0, setMismatch.slice(0, 5).join(","));

  const retrievalFailures = [];
  const labelFailures = [];
  for (const item of migrated) {
    const query = probeQuery(item.version.content);
    if (!query) continue;
    const scope = item.entity.scope;
    const result = searchMemories(source, { cross_domain: true, query, scope });
    const hit = (result.results || []).find(row => row.memory_id === item.version.memory_id);
    if (item.version.state === "active") {
      if (!hit) retrievalFailures.push(item.legacy_id + ":missing");
      else if (!hit.primary_domain || !hit.scope || hit.state !== "active") labelFailures.push(item.legacy_id + ":labels");
    } else if (hit) retrievalFailures.push(item.legacy_id + ":archived-visible");
  }
  add("cross-domain-retrieval-same-set", retrievalFailures.length === 0, retrievalFailures.slice(0, 5).join(","));
  add("result-labels-complete", labelFailures.length === 0, labelFailures.slice(0, 5).join(","));

  return {
    ok: checks.every(check => check.ok),
    checks,
    counts: { baseline: baselineById.size, migrated: migrated.length, remaining_legacy: currentById.size, exported: exported.size },
  };
}

// ---------- 阶段 5 · 回滚 ----------
export async function rollbackMigration(root, options = {}) {
  const source = resolve(root);
  const backupPath = options.backup ? resolve(options.backup) : null;
  if (!backupPath || !existsSync(backupPath)) fail("BACKUP_REQUIRED", "回滚必须指定备份目录");
  const journalPath = resolve(options.journal || join(backupPath, JOURNAL_NAME));
  if (!existsSync(journalPath)) fail("JOURNAL_MISSING", journalPath);
  const applied = [...journalAppliedSet(journalPath).values()];
  const backupMemories = join(backupPath, "memories");
  let restored = 0;
  for (const file of walkFiles(backupMemories)) {
    const target = join(source, "memories", relative(backupMemories, file));
    copyFilePreserving(file, target);
    restored += 1;
  }
  const db = await openEventsDb(source);
  ensureAliases(db);
  let removed = 0;
  let feedbackRestored = 0;
  try {
    for (const row of applied) {
      const entityPath = findEntityPath(source, row);
      if (entityPath && existsSync(entityPath)) { unlinkSync(entityPath); removed += 1; }
      try { db.prepare("UPDATE memory_feedback SET memory_id = ? WHERE memory_id = ?").run(row.legacy_id, row.memory_id); feedbackRestored += 1; } catch {}
      try { db.prepare("DELETE FROM migration_aliases WHERE legacy_id = ?").run(row.legacy_id); } catch {}
      try { insertMigrationEvent(db, { action: "rollback", legacy_id: row.legacy_id, entity_id: row.entity_id, memory_id: row.memory_id, scope: "workspace" }); } catch {}
      appendJsonl(journalPath, { at: nowIso(), legacy_id: row.legacy_id, status: "rolled-back" });
    }
  } finally {
    try { db.close(); } catch {}
  }
  const result = { ok: true, restored_files: restored, removed_entities: removed, feedback_restored: feedbackRestored, journal: journalPath.replaceAll("\\", "/") };
  if (options.baseline) {
    result.verification = verifyMigration(source, { baseline: options.baseline });
    result.ok = result.verification.ok;
  }
  return result;
}
function findEntityPath(root, row) {
  if (row.entity_path) return join(root, row.entity_path);
  if (!row.entity_id) return null;
  for (const name of MEMORY_DOMAINS) {
    const path = join(root, "domains", name, "memories", String(row.entity_id) + ".json");
    if (existsSync(path)) return path;
  }
  return null;
}