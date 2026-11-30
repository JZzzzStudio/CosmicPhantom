#!/usr/bin/env node
/**
 * extraction-fidelity-test.mjs — 提取不改变用户原意（P1-03）
 *
 * 禁止/一律必须留在正文；规则类型必须进入三域候选；疑问句和明确不保存意图不出候选。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const HERE = import.meta.dirname;
const EVENTS = join(HERE, "..", "events.js");
const CLI = join(HERE, "..", "memory-cli.js");
const TMP = mkdtempSync(join(tmpdir(), "cp-extraction-"));
const INST = join(TMP, "instance");
mkdirSync(join(INST, "memories"), { recursive: true });
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
function run(script, args) {
  const r = spawnSync(process.execPath, ["--experimental-sqlite", script, ...args, "--root", INST], { encoding: "utf8", timeout: 120000 });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: (r.stdout || "") + (r.stderr || "") };
}
function walk(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.name.endsWith(".json")) acc.push(full);
  }
  return acc;
}
const cases = [
  ["禁止在未测试时直接推送。", "禁止在未测试时直接推送。"],
  ["一律先备份再迁移。", "一律先备份再迁移。"],
  ["我的偏好是周报用表格。", "周报用表格。"],
  ["决定：使用 SQLite。", "使用 SQLite。"],
  ["禁止什么？", null],
  ["不要记住这个。", null],
  ["记住：不要删除原始事件。", "不要删除原始事件。"],
  ["记住：A 用表格；B 用列表。", "A 用表格；B 用列表。"],
  ["记住：明天先备份。", "明天先备份。"],
  ["记住：用户要求先备份。", "用户要求先备份。"],
  ["改成：周报用列表。", "周报用列表。"],
  ["如果明天有空，就备份。", null],
  ["术语：CP 是 Cosmic Phantom。", null],
];
const input = join(TMP, "input.jsonl");
writeFileSync(input, cases.map(([content], index) => JSON.stringify({
  source_instance: "extract-test", source_id: "msg-" + index, revision: 1, session_id: "s1", role: "user",
  content, ts: "2026-01-" + String(index + 1).padStart(2, "0") + "T00:00:00.000Z", source_kind: "manual", source_ref: "manual:" + index, scope: "workspace",
})).join("\n") + "\n", "utf8");

const ingest = run(EVENTS, ["ingest-normalized", "--input", input]);
ok("事件入库成功", ingest.status === 0 && ingest.data?.logged === cases.length, ingest.out.slice(0, 240));
const distill = run(CLI, ["candidate", "distill-events", "--three-domains", "--apply"]);
ok("三域提纯成功", distill.status === 0 && distill.data?.ok === true, distill.out.slice(0, 240));

const files = walk(join(INST, "candidates"));
const candidates = files.map((file) => JSON.parse(readFileSync(file, "utf8")));
function find(content) {
  return candidates.find((candidate) => String(candidate.content || "").includes(content));
}

console.log("\n[1] 否定与范围词保留在正文");
{
  const forbid = find("禁止在未测试时直接推送。");
  ok("禁止规则进入候选", !!forbid, JSON.stringify(candidates.map((c) => c.content)));
  ok("禁止没有被剥离", forbid?.content === "禁止在未测试时直接推送。", JSON.stringify(forbid?.content));
  ok("禁止保留 rule 类型", forbid?.kind === "rule", JSON.stringify(forbid?.kind));
  const always = find("一律先备份再迁移。");
  ok("一律没有被剥离", always?.content === "一律先备份再迁移。", JSON.stringify(always?.content));
  ok("一律保留 rule 类型", always?.kind === "rule", JSON.stringify(always?.kind));
}

console.log("\n[2] 偏好与决策只剥离意图前缀，内容不变");
{
  const preference = find("周报用表格。");
  ok("偏好正文正确", preference?.content === "周报用表格。", JSON.stringify(preference?.content));
  ok("偏好保留 preference 类型", preference?.kind === "preference", JSON.stringify(preference?.kind));
  const decision = find("使用 SQLite。");
  ok("决策正文正确", decision?.content === "使用 SQLite。", JSON.stringify(decision?.content));
  ok("决策保留 decision 类型", decision?.kind === "decision", JSON.stringify(decision?.kind));
}

console.log("\n[3] 内容中的否定词不被误删");
{
  const negative = find("不要删除原始事件。");
  ok("记住指令后的否定内容保留", negative?.content === "不要删除原始事件。", JSON.stringify(negative?.content));
}

console.log("\n[4] 疑问句和明确不保存意图不出候选");
{
  ok("疑问句没有候选", !find("禁止什么？"), JSON.stringify(candidates.map((c) => c.content)));
  ok("不保存意图没有候选", !candidates.some((candidate) => String(candidate.content || "").includes("不要记住这个")), JSON.stringify(candidates.map((c) => c.content)));
  ok("候选总数为 9", candidates.length === 9, String(candidates.length));
}

console.log("\n[5] 多命题、时间、主体与纠正不被改变");
{
  const multi = find("A 用表格；B 用列表。");
  ok("多个命题完整保留", multi?.content === "A 用表格；B 用列表。", JSON.stringify(multi?.content));
  const time = find("明天先备份。");
  ok("时间词保留", time?.content === "明天先备份。", JSON.stringify(time?.content));
  const subject = find("用户要求先备份。");
  ok("主体保留", subject?.content === "用户要求先备份。", JSON.stringify(subject?.content));
  const corrected = find("周报用列表。");
  ok("纠正保留 decision 类型", corrected?.kind === "decision", JSON.stringify(corrected?.kind));
  ok("条件句没有候选", !find("如果明天有空，就备份。"), JSON.stringify(candidates.map((c) => c.content)));
  ok("术语定义不误提取", !find("Cosmic Phantom"), JSON.stringify(candidates.map((c) => c.content)));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const failure of failures) console.log("  - " + failure);
  process.exitCode = 1;
}
