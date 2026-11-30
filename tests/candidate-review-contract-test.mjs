#!/usr/bin/env node
/**
 * candidate-review-contract-test.mjs — 候选审阅契约（P1-02）
 *
 * 验证分组、排序、重复/冲突提示、批量预览逐条失败、暂缓后默认隐藏、恢复。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const HERE = import.meta.dirname;
const CLI = join(HERE, "..", "memory-cli.js");
const TMP = mkdtempSync(join(tmpdir(), "cp-review-contract-"));
const INST = join(TMP, "instance");
const DIR = join(INST, "candidates", "unclassified");
mkdirSync(DIR, { recursive: true });
mkdirSync(join(INST, "memories"), { recursive: true });
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
function sha(value) { return createHash("sha256").update(value).digest("hex"); }
function writeCandidate(id, content, sourceRef, createdAt) {
  const candidate = {
    schema_version: 1, candidate_id: id, state: "candidate", review_status: "pending",
    content, content_sha256: sha(content), primary_domain: null, domains: [], scope: "global",
    source: { kind: "manual", source_ref: sourceRef }, created_at: createdAt, updated_at: createdAt, audit: [],
  };
  writeFileSync(join(DIR, id + ".json"), JSON.stringify(candidate, null, 2) + "\n", "utf8");
}
function run(action, ...args) {
  const r = spawnSync(process.execPath, ["--experimental-sqlite", CLI, "domains", "candidate", action, ...args, "--root", INST], { encoding: "utf8", timeout: 60000 });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: (r.stdout || "") + (r.stderr || "") };
}
const A = "cand-a", B = "cand-b", C = "cand-c";
writeCandidate(A, "周报用表格。", "manual:a", "2026-01-01T00:00:00.000Z");
writeCandidate(B, "周报用表格。", "manual:b", "2026-01-02T00:00:00.000Z");
writeCandidate(C, "周报用列表。", "manual:a", "2026-01-03T00:00:00.000Z");

console.log("\n[1] 分组、排序、重复与冲突提示");
{
  const r = run("list", "--sort", "domain");
  ok("list 成功", r.status === 0 && r.data?.ok === true, r.out.slice(0, 200));
  ok("count 为 3", r.data?.count === 3, JSON.stringify(r.data));
  ok("未归类分组为 3", r.data?.groups?.unclassified === 3, JSON.stringify(r.data?.groups));
  const a = r.data?.candidates?.find((item) => item.candidate_id === A);
  const b = r.data?.candidates?.find((item) => item.candidate_id === B);
  const c = r.data?.candidates?.find((item) => item.candidate_id === C);
  ok("A 提示与 B 重复", a?.duplicate_of?.includes(B), JSON.stringify(a?.duplicate_of));
  ok("A 提示与 C 冲突", a?.conflict_with?.includes(C), JSON.stringify(a?.conflict_with));
  ok("C 提示与 A 冲突", c?.conflict_with?.includes(A), JSON.stringify(c?.conflict_with));
  ok("B 不标记冲突", b?.conflict_with?.length === 0, JSON.stringify(b?.conflict_with));
}

console.log("\n[2] 排序按更新时间降序");
{
  const r = run("list", "--sort", "updated");
  ok("最新更新的 C 排在首位", r.data?.candidates?.[0]?.candidate_id === C, JSON.stringify(r.data?.candidates?.map((item) => item.candidate_id)));
}

console.log("\n[3] 归类后分组变化");
{
  const r = run("classify", "--id", A, "--domain", "preference", "--user-confirmed", "--actor", "test");
  ok("归类成功", r.status === 0 && r.data?.ok !== false, r.out.slice(0, 240));
  const list = run("list", "--sort", "domain");
  ok("preference 分组为 1", list.data?.groups?.preference === 1, JSON.stringify(list.data?.groups));
  ok("unclassified 分组为 2", list.data?.groups?.unclassified === 2, JSON.stringify(list.data?.groups));
}

console.log("\n[4] 批量预览逐条返回，不整体失败");
{
  const r = run("preview", "--ids", A + "," + B);
  ok("批量预览返回 2 条", r.status === 0 && r.data?.previews?.length === 2, JSON.stringify(r.data));
  const a = r.data?.previews?.find((item) => item.id === A);
  const b = r.data?.previews?.find((item) => item.id === B);
  ok("已归类 A 返回预览指纹", a?.result?.ok === true && /^[a-f0-9]{64}$/.test(a?.result?.preview_hash || ""), JSON.stringify(a));
  ok("未归类 B 返回明确错误", b?.result?.ok === false && b?.result?.code === "PRIMARY_DOMAIN_REQUIRED", JSON.stringify(b));
}

console.log("\n[5] 暂缓后默认隐藏，恢复后回到待审");
{
  const deferred = run("defer", "--id", A, "--actor", "test", "--user-confirmed");
  ok("暂缓成功", deferred.status === 0 && deferred.data?.ok !== false, deferred.out.slice(0, 240));
  const list = run("list");
  ok("默认列表不含 A", !list.data?.candidates?.some((item) => item.candidate_id === A), JSON.stringify(list.data?.candidates?.map((item) => item.candidate_id)));
  const deferredList = run("list", "--review-status", "deferred");
  ok("deferred 列表含 A", deferredList.data?.candidates?.some((item) => item.candidate_id === A), JSON.stringify(deferredList.data?.candidates));
  const resumed = run("resume", "--id", A, "--actor", "test", "--user-confirmed");
  ok("恢复成功", resumed.status === 0 && resumed.data?.ok !== false, resumed.out.slice(0, 240));
  const back = run("list");
  ok("默认列表重新包含 A", back.data?.candidates?.some((item) => item.candidate_id === A), JSON.stringify(back.data?.candidates?.map((item) => item.candidate_id)));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const failure of failures) console.log("  - " + failure);
  process.exitCode = 1;
}
