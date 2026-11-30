#!/usr/bin/env node
/**
 * verify-domain-parity-test.mjs — verify/兼容报告的三域口径（P1-06）
 *
 * verify 与 compatibility 必须从同一权威卡集合读取：总数、活跃、归档、按域、
 * 可见/隐藏和索引覆盖都一致；删除/恢复实体后复跑结果跟随。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const HERE = import.meta.dirname;
const CLI = join(HERE, "..", "memory-cli.js");
const TMP = mkdtempSync(join(tmpdir(), "cp-verify-domains-"));
const INST = join(TMP, "instance");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
function sha(value) { return createHash("sha256").update(value).digest("hex"); }
function entity(id, state, sourceRef, legacySource) {
  const content = "实体 " + id;
  return {
    schema_version: 1, entity_id: id, primary_domain: "project", domains: ["project"], scope: "workspace",
    source: { kind: "legacy_migration", source_ref: sourceRef, legacy_source: legacySource, legacy_id: "L-" + id },
    current_memory_id: id + "-v1",
    versions: [{ memory_id: id + "-v1", version: 1, state, content, content_sha256: sha(content), confirmation: { actor: "user", confirmed_at: "2026-01-01T00:00:00.000Z" } }],
    created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", audit: [],
  };
}
function run(args) {
  const r = spawnSync(process.execPath, ["--experimental-sqlite", CLI, ...args, "--root", INST], { encoding: "utf8", timeout: 120000 });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: (r.stdout || "") + (r.stderr || "") };
}
mkdirSync(join(INST, "memories"), { recursive: true });
mkdirSync(join(INST, "domains", "project", "memories"), { recursive: true });
mkdirSync(join(INST, "daily"), { recursive: true });
writeFileSync(join(INST, "daily", "2026-01-01.md"), "- 敏感日\n", "utf8");
writeFileSync(join(INST, "memories", "20260101-0001.md"), "---\nid: 20260101-0001\nstatus: 🟢当前\nscope: workspace\ntype: 决策\n---\n旧卡正文\n", "utf8");
const db = new DatabaseSync(join(INST, "events.db"));
db.exec("CREATE TABLE events (id INTEGER PRIMARY KEY, instance TEXT, mid INTEGER, role TEXT, content TEXT, ts TEXT, sensitive INTEGER DEFAULT 0)");
db.prepare("INSERT INTO events (instance, mid, role, content, ts, sensitive) VALUES (?, ?, ?, ?, ?, ?)").run("noise", 1, "user", "secret", "2026-01-01T01:00:00.000Z", 1);
db.close();
writeFileSync(join(INST, "domains", "project", "memories", "ent-a.json"), JSON.stringify(entity("ent-a", "active", "manual:a", null), null, 2) + "\n");
writeFileSync(join(INST, "domains", "project", "memories", "ent-b.json"), JSON.stringify(entity("ent-b", "archived", "manual:b", null), null, 2) + "\n");
writeFileSync(join(INST, "domains", "project", "memories", "ent-c.json"), JSON.stringify(entity("ent-c", "active", "events.db:cp-evt-v2:0123456789abcdef0123456789abcdef", "daily/2026-01-01.md"), null, 2) + "\n");

console.log("\n[1] verify 与 compatibility 读取同一域集合");
let verifyDomains = null;
{
  const verify = run(["verify"]);
  ok("verify 成功输出 JSON", verify.status === 0 && verify.data, verify.out.slice(0, 240));
  verifyDomains = verify.data?.domains;
  ok("verify 有 domains 段", verifyDomains?.ok === true, JSON.stringify(verifyDomains));
  ok("总数 3", verifyDomains?.total === 3, JSON.stringify(verifyDomains));
  ok("活跃 2", verifyDomains?.active === 2, JSON.stringify(verifyDomains));
  ok("归档 1", verifyDomains?.archived === 1, JSON.stringify(verifyDomains));
  ok("按域 project 3", verifyDomains?.by_domain?.project === 3, JSON.stringify(verifyDomains?.by_domain));
  ok("可见 1", verifyDomains?.visible === 1, JSON.stringify(verifyDomains));
  ok("隐藏 1", verifyDomains?.hidden === 1, JSON.stringify(verifyDomains));
  ok("索引覆盖声明旧索引只覆盖 memories", verifyDomains?.index_coverage?.legacy_index === "memories-only", JSON.stringify(verifyDomains?.index_coverage));
  const compat = run(["compatibility", "report"]);
  ok("compatibility 成功", compat.status === 0 && compat.data, compat.out.slice(0, 240));
  ok("compatibility 的 domains 与 verify 一致", JSON.stringify(compat.data?.domains) === JSON.stringify(verifyDomains), JSON.stringify(compat.data?.domains));
}

console.log("\n[2] 排障段存在且可读");
{
  const verify = run(["verify"]);
  ok("semantic 段存在", Boolean(verify.data?.semantic), JSON.stringify(verify.data?.semantic).slice(0, 200));
  ok("failopen 段存在", Boolean(verify.data?.failopen), JSON.stringify(verify.data?.failopen).slice(0, 200));
  ok("map 段存在", Boolean(verify.data?.map), JSON.stringify(verify.data?.map).slice(0, 200));
  ok("privacy 段存在", Boolean(verify.data?.privacy), JSON.stringify(verify.data?.privacy).slice(0, 200));
}

console.log("\n[3] 删除与恢复实体后复跑结果跟随");
{
  const file = join(INST, "domains", "project", "memories", "ent-b.json");
  const backup = readFileSync(file, "utf8");
  unlinkSync(file);
  const removed = run(["verify"]);
  ok("删除后总数 2", removed.data?.domains?.total === 2, JSON.stringify(removed.data?.domains));
  ok("删除后归档 0", removed.data?.domains?.archived === 0, JSON.stringify(removed.data?.domains));
  writeFileSync(file, backup, "utf8");
  const restored = run(["verify"]);
  ok("恢复后总数 3", restored.data?.domains?.total === 3, JSON.stringify(restored.data?.domains));
  ok("恢复后归档 1", restored.data?.domains?.archived === 1, JSON.stringify(restored.data?.domains));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const failure of failures) console.log("  - " + failure);
  process.exitCode = 1;
}
