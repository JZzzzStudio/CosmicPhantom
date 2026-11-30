#!/usr/bin/env node
/**
 * ingest-pipeline-test.mjs — 标准事件到静默提纯的可恢复链路（P1-01）
 *
 * 同文件重复送达不重复建候选；追加新事件只提纯新事件；损坏输入不推进提纯游标。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const ROOT = join(import.meta.dirname, "..");
const LAUNCHER = join(ROOT, "plugin", "launcher.cjs");
const TMP = mkdtempSync(join(tmpdir(), "cp-ingest-pipeline-"));
const INST = join(TMP, "instance");
const CURSOR = join(INST, ".cp", "cursors", "distill.json");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
function run(args) {
  const r = spawnSync(process.execPath, [LAUNCHER, ...args, "--instance", INST], { encoding: "utf8", timeout: 120000, windowsHide: true });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: (r.stdout || "") + (r.stderr || "") };
}
function event(id, content, ts) {
  return { source_instance: "test-src", source_id: id, revision: 1, session_id: "s1", role: "user", content, ts, source_kind: "manual", source_ref: "manual:" + id, scope: "global" };
}
function writeEvents(file, events) {
  writeFileSync(file, events.map((item) => JSON.stringify(item)).join("\n") + "\n", "utf8");
}
function candidateCount() {
  const dir = join(INST, "candidates", "unclassified");
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")).length : 0;
}
function cursor() {
  return existsSync(CURSOR) ? JSON.parse(readFileSync(CURSOR, "utf8")) : null;
}

mkdirSync(INST, { recursive: true });
const configure = run(["configure", "--non-interactive", "--adapter", "manual", "--source-instance", "test-src", "--scope", "workspace", "--apply"]);
ok("插件配置成功", configure.status === 0 && configure.data?.ok === true, configure.out.slice(0, 200));
const enable = run(["enable", "--yes"]);
ok("插件启用成功", enable.status === 0 && enable.data?.ok === true, enable.out.slice(0, 200));

const input1 = join(TMP, "input1.jsonl");
writeEvents(input1, [event("msg-1", "我的偏好是：周报用表格。", "2026-01-01T00:00:00.000Z")]);

console.log("\n[1] 首次摄取：事件入库并生成一条待审候选");
{
  const r = run(["ingest", "--input", input1]);
  ok("ingest 成功", r.status === 0 && r.data?.ok === true, r.out.slice(0, 240));
  ok("事件已提交", r.data?.eventCommitted === true);
  ok("提纯创建 1 条候选", r.data?.distill?.created === 1, JSON.stringify(r.data?.distill));
  ok("候选目录有 1 条", candidateCount() === 1, String(candidateCount()));
  ok("提纯游标推进到 1", cursor()?.afterId === 1, JSON.stringify(cursor()));
}

console.log("\n[2] 同一文件重复送达：事件幂等，不重复建候选");
{
  const r = run(["ingest", "--input", input1]);
  ok("ingest 成功", r.status === 0 && r.data?.ok === true, r.out.slice(0, 240));
  ok("事件被跳过", r.data?.result?.logged === 0 && r.data?.result?.skipped === 1, JSON.stringify(r.data?.result));
  ok("候选仍是 1 条", candidateCount() === 1, String(candidateCount()));
  ok("提纯未新增", r.data?.distill?.created === 0, JSON.stringify(r.data?.distill));
  ok("不再重复扫描", r.data?.distill?.result?.scanned === 0, JSON.stringify(r.data?.distill?.result));
}

console.log("\n[3] 追加新事件：只提纯新事件");
{
  const input2 = join(TMP, "input2.jsonl");
  writeEvents(input2, [event("msg-2", "我的偏好是：日报用列表。", "2026-01-02T00:00:00.000Z")]);
  const r = run(["ingest", "--input", input2]);
  ok("ingest 成功", r.status === 0 && r.data?.ok === true, r.out.slice(0, 240));
  ok("只扫描 1 条新事件", r.data?.distill?.scanned === 1, JSON.stringify(r.data?.distill));
  ok("创建第 2 条候选", r.data?.distill?.created === 1, JSON.stringify(r.data?.distill));
  ok("候选目录有 2 条", candidateCount() === 2, String(candidateCount()));
  ok("提纯游标推进到 2", cursor()?.afterId === 2, JSON.stringify(cursor()));
}

console.log("\n[4] 损坏输入：摄取失败，提纯不跑，游标不推进");
{
  const broken = join(TMP, "broken.jsonl");
  writeFileSync(broken, "{not-json\n", "utf8");
  const r = run(["ingest", "--input", broken]);
  ok("ingest 失败", r.status !== 0 && r.data?.ok === false, r.out.slice(0, 240));
  ok("提纯被跳过", r.data?.distill?.skipped === true && r.data?.distill?.reason === "INGEST_FAILED", JSON.stringify(r.data?.distill));
  ok("候选仍是 2 条", candidateCount() === 2, String(candidateCount()));
  ok("游标仍是 2", cursor()?.afterId === 2, JSON.stringify(cursor()));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const failure of failures) console.log("  - " + failure);
  process.exitCode = 1;
}
