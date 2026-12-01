#!/usr/bin/env node
/**
 * resume-fingerprint-domain-test.mjs — 换机指纹覆盖三域（P3-02，2026-12-01）
 *
 * 病根：cards 指纹只哈希 memories/*.md。迁移后 275/276 张卡住在 domains/，
 *   实测改一张域卡正文，count 仍为 1、digest 纹丝不动 ——
 *   2026-11-19 A3 想根治的「换机比对假绿」被迁移重新引入。
 * 判据：域卡内容/增删必须改变指纹；旧 lane 变动仍要被发现；截断判据只留一份共享实现。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const HERE = import.meta.dirname;
const REPO = join(HERE, "..");
const SCRIPT = join(REPO, "resume-context.js");
const TMP = mkdtempSync(join(tmpdir(), "cp-resume-fp-"));
const INST = join(TMP, "instance");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
const sha = (v) => createHash("sha256").update(v).digest("hex");

mkdirSync(join(INST, "memories"), { recursive: true });
mkdirSync(join(INST, "domains", "project", "memories"), { recursive: true });
writeFileSync(join(INST, "memories", "2026-11.md"), "---\nid: 20261118-0001\nstatus: ⏳待验证\nscope: workspace\n---\n留守卡正文\n", "utf8");

function putEntity(id, content) {
  const e = {
    schema_version: 1, entity_id: id, primary_domain: "project", domains: ["project"], scope: "workspace",
    source: { kind: "manual" }, current_memory_id: id + "-v1",
    versions: [{ memory_id: id + "-v1", version: 1, state: "active", content, content_sha256: sha(content) }],
    created_at: "2026-11-01T00:00:00.000Z", updated_at: "2026-11-01T00:00:00.000Z", audit: [],
  };
  const f = join(INST, "domains", "project", "memories", id + ".json");
  writeFileSync(f, JSON.stringify(e, null, 2) + "\n");
  return f;
}
function cards() {
  const r = spawnSync(process.execPath, ["--experimental-sqlite", SCRIPT, "fingerprint", "--root", INST], { encoding: "utf8", timeout: 120000 });
  try { return JSON.parse(r.stdout).fingerprints?.cards; } catch { return { raw: String(r.stdout || r.stderr).slice(0, 160) }; }
}

const f1 = putEntity("ent-a", "域卡甲的原始正文内容");
putEntity("ent-b", "域卡乙的原始正文内容");

console.log("\n[1] 卡数覆盖两条 lane");
{
  const c = cards();
  ok("count = 1 旧卡 + 2 域卡 = 3", c?.count === 3, JSON.stringify(c));
  ok("digest 非空", typeof c?.digest === "string" && c.digest.length === 16, JSON.stringify(c));
}

console.log("\n[2] 改域卡正文 → 指纹必须变（原假绿点）");
{
  const before = cards();
  const orig = readFileSync(f1, "utf8");
  const e = JSON.parse(orig);
  e.versions[0].content += "　【正文被改动】";
  writeFileSync(f1, JSON.stringify(e, null, 2) + "\n");
  const after = cards();
  ok("digest 随域卡内容变化", before.digest !== after.digest, `${before.digest} → ${after.digest}`);
  writeFileSync(f1, orig);
  ok("还原后 digest 复原", cards().digest === before.digest, JSON.stringify(cards()));
}

console.log("\n[3] 域卡增删 → count 与 digest 都要变");
{
  const before = cards();
  const f3 = putEntity("ent-c", "新增的第三张域卡");
  const added = cards();
  ok("新增后 count+1", added.count === before.count + 1, `${before.count} → ${added.count}`);
  ok("新增后 digest 变", added.digest !== before.digest, `${before.digest} → ${added.digest}`);
  rmSync(f3);
  ok("删除后回到原指纹", cards().digest === before.digest, JSON.stringify(cards()));
}

console.log("\n[4] 旧 lane 变动仍要被发现（未修坏原判据）");
{
  const before = cards();
  const lp = join(INST, "memories", "2026-11.md");
  const orig = readFileSync(lp, "utf8");
  writeFileSync(lp, orig + "追加一行\n");
  ok("旧卡改动 digest 变", cards().digest !== before.digest, JSON.stringify(cards()));
  writeFileSync(lp, orig);
}

console.log("\n[5] 截断判据只保留一份共享实现");
{
  const src = readFileSync(SCRIPT, "utf8");
  ok("resume-context 不再自带 truncateUtf8 实现", !/function\s+truncateUtf8\s*\(/.test(src), "本地副本仍在");
  ok("改为从 lib/text-budget 导入", /import\s*\{[^}]*truncateUtf8[^}]*\}\s*from\s*"\.\/lib\/text-budget\.js"/.test(src), "未委托共享实现");
  const shared = readFileSync(join(REPO, "lib", "text-budget.js"), "utf8");
  ok("共享判据保留入口守卫", shared.includes('String(value ?? "")') && shared.includes("!Number.isFinite(maxBytes) || maxBytes <= 0"), "守卫丢失");
  const mr = readFileSync(join(REPO, "memory-retrieval.js"), "utf8");
  // 纯 re-export 不会在本模块作用域产生绑定，内部调用会 ReferenceError（实测 instance-loop 红）。
  // 正确形态＝import 进来再 export 出去：对外接口不变，模块内部也能用。
  ok("memory-retrieval 导入后再导出（接口不变且内部可用）",
    mr.includes('import { truncateUtf8 } from "./lib/text-budget.js"') && mr.includes("export { truncateUtf8 };") && !mr.includes("export function truncateUtf8"),
    "形态不对或仍有第二份实现");
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) { for (const f of failures) console.log("  - " + f); process.exitCode = 1; }
