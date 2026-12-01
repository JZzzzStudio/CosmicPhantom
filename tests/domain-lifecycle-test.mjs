#!/usr/bin/env node
/**
 * domain-lifecycle-test.mjs — 冲突、归档、替代与审计（P1-08）
 *
 * 同来源不同内容并列展示；归档后默认检索消失但 show 可查；
 * 纠错后旧版 superseded、默认检索只返回新版，旧版仍可审计。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const HERE = import.meta.dirname;
const CLI = join(HERE, "..", "memory-cli.js");
const TMP = mkdtempSync(join(tmpdir(), "cp-domain-lifecycle-"));
const INST = join(TMP, "instance");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
function sha(value) { return createHash("sha256").update(value).digest("hex"); }
function entity(id, content) {
  return {
    schema_version: 1, entity_id: id, primary_domain: "project", domains: ["project"], scope: "workspace",
    source: { kind: "manual", source_ref: "manual:shared" }, current_memory_id: id + "-v1",
    versions: [{ memory_id: id + "-v1", version: 1, state: "active", content, content_sha256: sha(content) }],
    created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", audit: [],
  };
}
function run(args) {
  const r = spawnSync(process.execPath, ["--experimental-sqlite", CLI, ...args, "--root", INST], { encoding: "utf8", timeout: 60000 });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: (r.stdout || "") + (r.stderr || "") };
}
mkdirSync(join(INST, "memories"), { recursive: true });
mkdirSync(join(INST, "domains", "project", "memories"), { recursive: true });
writeFileSync(join(INST, "domains", "project", "memories", "ent-a.json"), JSON.stringify(entity("ent-a", "alpha shared source"), null, 2) + "\n");
writeFileSync(join(INST, "domains", "project", "memories", "ent-b.json"), JSON.stringify(entity("ent-b", "beta shared source"), null, 2) + "\n");

console.log("\n[1] 同来源不同内容并列展示");
{
  const conflicts = run(["domains", "conflicts"]);
  ok("conflicts 成功", conflicts.status === 0 && conflicts.data?.ok === true, conflicts.out.slice(0, 240));
  ok("发现 1 组冲突", conflicts.data?.count === 1, JSON.stringify(conflicts.data));
  ok("冲突组有 2 条", conflicts.data?.groups?.[0]?.items?.length === 2, JSON.stringify(conflicts.data?.groups?.[0]));
}

console.log("\n[2] 归档：默认检索消失，显式查看仍可审计");
{
  const archived = run(["domains", "archive", "--id", "ent-a-v1", "--user-confirmed", "--actor", "test"]);
  ok("归档成功", archived.status === 0 && archived.data?.ok === true, archived.out.slice(0, 240));
  ok("状态为 archived", archived.data?.state === "archived", JSON.stringify(archived.data));
  const search = run(["domains", "search", "--query", "alpha", "--cross-domain"]);
  ok("默认检索不含归档卡", !search.data?.results?.some((item) => item.memory_id === "ent-a-v1"), JSON.stringify(search.data?.results));
  const show = run(["domains", "memory", "show", "--id", "ent-a-v1"]);
  ok("显式查看仍返回归档版本", show.status === 0 && show.data?.ok !== false && show.data?.memory?.state === "archived", show.out.slice(0, 300));
}

console.log("\n[3] 纠错：旧版 superseded，默认只返回新版");
{
  const preview = run(["domains", "correct", "--id", "ent-b-v1", "--content", "beta revised source", "--preview"]);
  const hash = preview.data?.preview_hash;
  ok("纠错预览返回指纹", /^[a-f0-9]{64}$/.test(hash || ""), JSON.stringify(preview.data));
  const corrected = run(["domains", "correct", "--id", "ent-b-v1", "--content", "beta revised source", "--preview-hash", hash, "--user-confirmed", "--actor", "test"]);
  ok("纠错提交成功", corrected.status === 0 && corrected.data?.ok !== false, corrected.out.slice(0, 300));
  const search = run(["domains", "search", "--query", "beta", "--cross-domain"]);
  const ids = (search.data?.results || []).map((item) => item.memory_id);
  ok("默认检索只含新版", ids.includes("ent-b-v2") && !ids.includes("ent-b-v1"), JSON.stringify(ids));
  const showOld = run(["domains", "memory", "show", "--id", "ent-b-v1"]);
  ok("旧版仍可审计", showOld.status === 0 && showOld.data?.ok !== false && showOld.data?.memory?.state === "superseded", showOld.out.slice(0, 300));
}

console.log("\n[4] 来源不可用的卡必须能归档退场（2026-12-01 死结修复）");
{
  // 造一张锚点指向不存在事件的活跃卡：来源不可用 → 默认检索本来就取不到。
  const dead = {
    schema_version: 1, entity_id: "ent-dead", primary_domain: "project", domains: ["project"], scope: "workspace",
    source: { kind: "legacy_migration", legacy_id: "20990101-0001", source_ref: "events.db:cp-evt-v2:" + "0".repeat(32) },
    current_memory_id: "ent-dead-v1",
    versions: [{ memory_id: "ent-dead-v1", version: 1, state: "active", content: "gamma dead source", content_sha256: sha("gamma dead source") }],
    created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", audit: [],
  };
  const deadFile = join(INST, "domains", "project", "memories", "ent-dead.json");
  writeFileSync(deadFile, JSON.stringify(dead, null, 2) + "\n");
  const before = run(["domains", "search", "--query", "gamma", "--cross-domain"]);
  ok("来源不可用的卡本就不进默认检索", !(before.data?.results || []).some((i) => i.memory_id === "ent-dead-v1"), JSON.stringify(before.data?.results));
  const archived = run(["domains", "archive", "--id", "ent-dead-v1", "--user-confirmed", "--actor", "test"]);
  ok("来源不可用也能归档（不再 SOURCE_UNAVAILABLE 死结）", archived.status === 0 && archived.data?.ok === true && archived.data?.state === "archived", archived.out.slice(0, 300));
  const shown = run(["domains", "memory", "show", "--id", "ent-dead-v1"]);
  // 修复只放宽 archive（降低暴露），**读取路径的来源门必须原样保留**：
  // 归档不等于把无来源内容重新变得可读，否则就是借归档绕过隐私门。
  ok("归档不放宽读取门：show 仍被来源门挡住", shown.data?.ok === false && shown.data?.code === "SOURCE_UNAVAILABLE", shown.out.slice(0, 300));
  const auditRow = JSON.parse(readFileSync(deadFile, "utf8")).audit.find((a) => a.event === "archived");
  ok("审计如实记录归档时来源不可用", auditRow && auditRow.source_visible === false, JSON.stringify(auditRow));
  const again = run(["domains", "archive", "--id", "ent-dead-v1", "--user-confirmed", "--actor", "test"]);
  ok("重复归档幂等", again.status === 0 && again.data?.idempotent === true, again.out.slice(0, 200));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const failure of failures) console.log("  - " + failure);
  process.exitCode = 1;
}
