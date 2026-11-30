#!/usr/bin/env node
/**
 * feedback-alias-test.mjs — 反馈表的追加式别名解析（P1-07）
 *
 * 迁移不改写 memory_feedback 行；查询按 migration_aliases 把旧 ID 解析到新 ID。
 * 回滚删除别名后，旧 ID 重新成为统计键。
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const HERE = import.meta.dirname;
const feedback = await import(pathToFileURL(join(HERE, "..", "lib", "memory-feedback.js")).href);
const TMP = mkdtempSync(join(tmpdir(), "cp-feedback-alias-"));
const ROOT = join(TMP, "instance");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
mkdirSync(join(ROOT, "memories"), { recursive: true });
mkdirSync(join(ROOT, "domains", "project", "memories"), { recursive: true });
writeFileSync(join(ROOT, "memories", "mig-1.md"), "---\nid: mig-1\nstatus: 🟢当前\nscope: workspace\ntype: 决策\n---\n旧卡正文\n", "utf8");
const entity = {
  schema_version: 1, entity_id: "ent-new", primary_domain: "project", domains: ["project"], scope: "workspace",
  source: { kind: "legacy_migration", legacy_id: "mig-1" }, current_memory_id: "ent-new-v1",
  versions: [{ memory_id: "ent-new-v1", version: 1, state: "active", content: "新卡正文", content_sha256: "0".repeat(64) }],
  created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", audit: [],
};
writeFileSync(join(ROOT, "domains", "project", "memories", "ent-new.json"), JSON.stringify(entity, null, 2) + "\n");
const db = new DatabaseSync(join(ROOT, "events.db"));
db.exec("CREATE TABLE memory_feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, memory_id TEXT NOT NULL, verdict TEXT NOT NULL, marker TEXT NOT NULL, task_ref TEXT, note TEXT, ts TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE)");
db.exec("CREATE TABLE migration_aliases (legacy_id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, entity_id TEXT NOT NULL, created_at TEXT NOT NULL)");
db.prepare("INSERT INTO memory_feedback(memory_id, verdict, marker, ts, fingerprint) VALUES(?,?,?,?,?)").run("mig-1", "helped", "user", "2026-01-01T00:00:00.000Z", "fp-old");
db.prepare("INSERT INTO migration_aliases(legacy_id, memory_id, entity_id, created_at) VALUES(?,?,?,?)").run("mig-1", "ent-new", "ent-new", "2026-01-01T00:00:00.000Z");
db.close();

console.log("\n[1] 统计按别名归到新 ID，旧行不动");
{
  const stats = feedback.feedbackStats(ROOT);
  ok("新 ID 存在", Boolean(stats.memories["ent-new"]), JSON.stringify(stats.memories));
  ok("旧 ID 不再是统计键", !stats.memories["mig-1"], JSON.stringify(Object.keys(stats.memories)));
  ok("历史 helped_user 计入新 ID", stats.memories["ent-new"]?.helped_user === 1, JSON.stringify(stats.memories["ent-new"]));
  const conn = new DatabaseSync(join(ROOT, "events.db"), { readOnly: true });
  const row = conn.prepare("SELECT memory_id FROM memory_feedback WHERE fingerprint = ?").get("fp-old");
  conn.close();
  ok("证据表旧行仍是 mig-1", row?.memory_id === "mig-1", JSON.stringify(row));
}

console.log("\n[2] 旧 ID 查询与写入都解析到新 ID");
{
  const listed = feedback.listFeedback(ROOT, { memory_id: "mig-1" });
  ok("旧 ID 能查到历史标记", listed.memory_id === "ent-new" && listed.marks.length === 1, JSON.stringify(listed));
  const added = feedback.addFeedback(ROOT, { memory_id: "mig-1", verdict: "misled", marker: "agent", task_ref: "t1" });
  ok("旧 ID 写入落到新 ID", added.ok === true && added.memory_id === "ent-new", JSON.stringify(added));
  const again = feedback.addFeedback(ROOT, { memory_id: "mig-1", verdict: "misled", marker: "agent", task_ref: "t1" });
  ok("相同指纹幂等", again.idempotent === true, JSON.stringify(again));
  const stats = feedback.feedbackStats(ROOT, { memory_id: "mig-1" });
  ok("旧 ID 单查返回新 ID 统计", stats.memories["ent-new"]?.misled_agent === 1, JSON.stringify(stats.memories));
}

console.log("\n[3] 回滚删除别名后旧 ID 恢复为统计键");
{
  const conn = new DatabaseSync(join(ROOT, "events.db"));
  conn.prepare("DELETE FROM migration_aliases WHERE legacy_id = ?").run("mig-1");
  conn.close();
  const stats = feedback.feedbackStats(ROOT);
  ok("旧 ID 重新成为统计键", Boolean(stats.memories["mig-1"]), JSON.stringify(Object.keys(stats.memories)));
  ok("新 ID 不再吸收旧 helped 行", (stats.memories["ent-new"]?.helped_user || 0) === 0, JSON.stringify(stats.memories["ent-new"]));
  ok("证据表仍未改写", (() => { const c = new DatabaseSync(join(ROOT, "events.db"), { readOnly: true }); const row = c.prepare("SELECT memory_id FROM memory_feedback WHERE fingerprint = ?").get("fp-old"); c.close(); return row?.memory_id === "mig-1"; })());
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const failure of failures) console.log("  - " + failure);
  process.exitCode = 1;
}
