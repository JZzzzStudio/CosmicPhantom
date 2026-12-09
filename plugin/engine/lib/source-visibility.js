import { createHash } from "node:crypto";
import { join } from "node:path";
import { recordFallback } from "./failopen.js";

const STANDARD = /^(?:events\.db:)?cp-evt-v2:([a-f0-9]{32})$/i;
const LEGACY = /^(?:events\.db:)?([A-Za-z0-9_-]+):(-?\d+)$/;
const DAILY = /^(?:distilled\/daily-|daily\/)(\d{4}-\d{2}-\d{2})\.md$/;
const SENSITIVE_METADATA = /(?:api[_-]?key|secret|password|passwd|token|cookie|authorization)["']?\s*[:=]\s*["']?[^\s"',;}]{4,}|\bbearer\s+\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;

export function sensitiveSourceMetadata(row) {
  return [row.tool_calls, row.tool_name, row.source_ref].some(value => SENSITIVE_METADATA.test(String(value ?? "")));
}

// One live, read-only snapshot per operation. Cached Markdown/vector documents
// are not evidence that the underlying source remains visible.
export function sourceVisibility(root) {
  let standard, legacy, blockedDays;
  function load() {
    standard = new Map();
    legacy = new Map();
    blockedDays = new Set();
    let db;
    try {
      const sqlite = process.getBuiltinModule("node:sqlite");
      db = new sqlite.DatabaseSync(join(root, "events.db"), { readOnly: true });
      db.exec("BEGIN");
      const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
      const fields = new Set(db.prepare("PRAGMA table_info(events)").all().map(row => row.name));
      const col = (name, fallback) => fields.has(name) ? name : `${fallback} AS ${name}`;
      const redacted = new Set();
      const legacyRedacted = new Set();
      for (const row of db.prepare("SELECT mid, content FROM events WHERE instance='redact'").all()) {
        const mid = String(row.mid);
        if (!mid.startsWith("redact:")) continue;
        const tail = mid.slice(7);
        const header = String(row.content || "").split(/\sreason=/, 1)[0];
        const target = header.match(/(?:^|\s)target=(\S+)/)?.[1];
        if (target) redacted.add(target);
        if (tail.includes(":")) redacted.add(tail);
        else if (!target && tail) legacyRedacted.add(tail);
      }
      const withdrawn = new Set(tables.has("event_tombstones")
        ? db.prepare("SELECT instance, mid FROM event_tombstones WHERE action IN ('purge', 'redact')").all().map(row => `${row.instance}\0${row.mid}`) : []);
      const query = `SELECT instance, mid, ts, ${col("sensitive", "0")}, ${col("scope", "'workspace'")}, role,
        ${col("tool_calls", "NULL")}, ${col("tool_name", "NULL")}, ${col("source_ref", "NULL")},
        length(trim(content)) > 0 AS has_body FROM events WHERE instance NOT IN ('redact', 'purge-audit')`;
      for (const row of db.prepare(query).all()) {
        const key = `${row.instance}\0${row.mid}`;
        const blocked = Number(row.sensitive ?? 0) !== 0 || sensitiveSourceMetadata(row) || withdrawn.has(key) || redacted.has(`${row.instance}:${row.mid}`) || legacyRedacted.has(String(row.mid));
        if (blocked && row.ts) {
          const timestamp = new Date(row.ts);
          if (Number.isFinite(timestamp.getTime())) {
            // Date-only legacy pointers can refer to either the stored date or the local projection date.
            blockedDays.add(String(row.ts).slice(0, 10));
            const local = new Date(timestamp.getTime() - timestamp.getTimezoneOffset() * 60_000);
            blockedDays.add(local.toISOString().slice(0, 10));
          }
        }
        const source = { blocked, scope: row.scope || "workspace", role: row.role, hasBody: Boolean(row.has_body) };
        standard.set(createHash("sha256").update(key).digest("hex").slice(0, 32), source);
        if (/^-?\d+$/.test(String(row.mid))) {
          for (const instance of new Set([row.instance, String(row.instance).slice(0, 8)])) {
            const ref = `${instance.toLowerCase()}:${row.mid}`;
            legacy.set(ref, legacy.has(ref) ? { blocked: true } : source);
          }
        }
      }
    } catch (error) {
      // 加载失败时锚点卡会不可见（fail-closed 保隐私）；必须计数暴露，不允许静默降级（2026-11-19 定案）。
      recordFallback("source-visibility", String(error?.message || error).slice(0, 120));
      standard.clear();
      legacy.clear();
      blockedDays.clear();
    } finally {
      db?.close();
    }
  }
  return function allows(ref, scope, { requireUser = false } = {}) {
    const value = typeof ref === "string" ? ref.trim() : "";
    if (value.startsWith("manual:")) return !requireUser;
    const day = DAILY.exec(value);
    if (day) {
      if (requireUser) return false;
      if (!standard) load();
      // With only a date, there is no safe way to keep the affected copy visible.
      return !blockedDays.has(day[1]);
    }
    const anchor = STANDARD.exec(value);
    const old = LEGACY.exec(value);
    if (!anchor && !old) return !requireUser && !/^(?:events\.db:)?cp-evt-v2:/i.test(value);
    if (!standard) load();
    const source = anchor ? standard.get(anchor[1].toLowerCase()) : legacy.get(`${old[1].toLowerCase()}:${old[2]}`);
    // Old textual source labels can resemble a numeric event reference. Retain
    // compatibility for unmatched legacy labels. Standard anchors are unambiguous.
    if (!source) return !anchor && !requireUser;
    return !source.blocked && (!requireUser || (source.role === "user" && source.hasBody)) &&
      source.scope !== "agent" && (scope !== "global" || source.scope === "global");
  };
}

export function assertSourceVisible(root, ref, scope, options) {
  if (sourceVisibility(root)(ref, scope, options)) return;
  const error = new Error("来源不可用，或不适用于该作用域");
  error.code = "SOURCE_UNAVAILABLE";
  throw error;
}

export function sourcesVisible(allows, scope, ...refs) {
  return refs.every(ref => allows(ref, scope));
}
