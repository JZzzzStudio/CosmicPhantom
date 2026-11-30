#!/usr/bin/env node
/**
 * legacy-source-map-test.mjs — 旧号到精确事件锚点（P1-04）
 *
 * 精确匹配才回填；无匹配保持原样；回填后默认可见；重复 apply 幂等。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const HERE = import.meta.dirname;
const SCRIPT = join(HERE, "..", "scripts", "legacy-source-map.mjs");
const TMP = mkdtempSync(join(tmpdir(), "cp-source-map-"));
const ROOT = join(TMP, "instance");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
function run(command, extra = []) {
  const r = spawnSync(process.execPath, ["--experimental-sqlite", SCRIPT, command, "--root", ROOT, ...extra], { encoding: "utf8", timeout: 60000 });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: r.stdout + r.stderr };
}
function sha(value) { return createHash("sha256").update(value).digest("hex"); }
function writeEntity(id, content, bodyHash, legacySource) {
  const dir = join(ROOT, "domains", "project", "memories");
  mkdirSync(dir, { recursive: true });
  const entity = {
    schema_version: 1,
    entity_id: id,
    primary_domain: "project",
    domains: ["project"],
    scope: "workspace",
    source: { kind: "legacy_migration", legacy_id: "20260101-0001", legacy_source: legacySource },
    current_memory_id: id + "-v1",
    versions: [{ memory_id: id + "-v1", version: 1, state: "active", content, content_sha256: sha(content) }],
    migration: { legacy: { body_sha256: bodyHash } },
    audit: [],
  };
  writeFileSync(join(dir, id + ".json"), JSON.stringify(entity, null, 2) + "\n");
  return join(dir, id + ".json");
}

mkdirSync(join(ROOT, "domains", "project", "memories"), { recursive: true });
mkdirSync(join(ROOT, "backup"), { recursive: true });
const content = "用户偏好：周报使用表格。";
const db = new DatabaseSync(join(ROOT, "events.db"));
db.exec("CREATE TABLE events (id INTEGER PRIMARY KEY, instance TEXT, mid INTEGER, role TEXT, content TEXT, ts TEXT, sensitive INTEGER DEFAULT 0)");
db.prepare("INSERT INTO events (instance, mid, role, content, ts, sensitive) VALUES (?, ?, ?, ?, ?, ?)").run("test-instance", 12345, "user", content, "2026-01-01T00:00:00.000Z", 0);
db.prepare("INSERT INTO events (instance, mid, role, content, ts, sensitive) VALUES (?, ?, ?, ?, ?, ?)").run("noise", 1, "user", "secret-1", "2026-01-01T01:00:00.000Z", 1);
db.prepare("INSERT INTO events (instance, mid, role, content, ts, sensitive) VALUES (?, ?, ?, ?, ?, ?)").run("noise", 2, "user", "secret-2", "2026-01-02T01:00:00.000Z", 1);
db.close();
const exactFile = writeEntity("ent-exact", content, sha(content), "daily/2026-01-01.md");
const missingFile = writeEntity("ent-missing", "汇总卡，没有原话。", sha("not in events"), "daily/2026-01-02.md");

console.log("\n[1] map 识别精确匹配与缺失");
{
  const mapFile = join(TMP, "map1.json");
  const mapped = run("map", ["--out", mapFile]);
  ok("map 成功", mapped.status === 0 && mapped.data && mapped.data.total === 2, mapped.out.slice(0, 200));
  ok("1 个精确匹配", mapped.data.exact === 1, JSON.stringify(mapped.data));
  ok("1 个缺失", mapped.data.missing === 1, JSON.stringify(mapped.data));
  const mapRows = JSON.parse(readFileSync(mapFile, "utf8")).rows;
  ok("2 张当前都不可见", mapRows.every((row) => row.visibility_now === false), JSON.stringify(mapRows.map((row) => row.visibility_now)));
}

console.log("\n[2] apply 只回填精确匹配，并恢复可见性");
{
  const applied = run("apply");
  ok("apply 成功", applied.status === 0 && applied.data && applied.data.ok === true, applied.out.slice(0, 200));
  ok("更新 1 张", applied.data.updated === 1, JSON.stringify(applied.data));
  const exact = JSON.parse(readFileSync(exactFile, "utf8"));
  const missing = JSON.parse(readFileSync(missingFile, "utf8"));
  ok("精确卡写入标准锚点", /^events\.db:cp-evt-v2:[a-f0-9]{32}$/.test(exact.source.source_ref || ""), JSON.stringify(exact.source));
  ok("保留旧日期来源作审计", exact.source.legacy_source === "daily/2026-01-01.md");
  ok("加 source_backfilled 审计", (exact.audit || []).some((item) => item.event === "source_backfilled"));
  ok("无匹配卡不改", missing.source.source_ref === undefined, JSON.stringify(missing.source));
  const afterFile = join(TMP, "map2.json");
  run("map", ["--out", afterFile]);
  const afterRows = JSON.parse(readFileSync(afterFile, "utf8")).rows;
  ok("精确卡已可见", afterRows.find((row) => row.entity_id === "ent-exact").visibility_now === true);
  ok("无匹配卡仍隐藏", afterRows.find((row) => row.entity_id === "ent-missing").visibility_now === false);
}

console.log("\n[3] 重复 apply 幂等");
{
  const again = run("apply");
  ok("第二次 apply 不重复写", again.data.updated === 0, JSON.stringify(again.data));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const failure of failures) console.log("  - " + failure);
  process.exitCode = 1;
}
