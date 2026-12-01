#!/usr/bin/env node
/**
 * decision-cards-domain-test.mjs — 决策卡同步器判重覆盖三域（P1-05 尾巴，2026-12-01）
 *
 * 病根：迁移后决策正文住在 domains/，同步器只扫 memories/ 判重 →
 *       把已迁移的决策再建一张兄弟卡；新卡 id 还可能撞上只存在于 domains/ 的历史旧号。
 * 判据：已存在（含隐藏卡、归档卡）必须跳过；全新决策仍要生成；新号避开已迁移旧号。
 * 全程 --dry-run，不写卡、不碰生产。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const HERE = import.meta.dirname;
const SCRIPT = join(HERE, "..", "decision-cards.js");
const TMP = mkdtempSync(join(tmpdir(), "cp-decision-domain-"));
const INST = join(TMP, "instance");
const DATE = "2026-12-01";
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
const sha = (v) => createHash("sha256").update(v).digest("hex");

function entity(id, content, { state = "active", sourceRef = null, legacyId = null } = {}) {
  return {
    schema_version: 1, entity_id: id, primary_domain: "project", domains: ["project"], scope: "workspace",
    source: { kind: "legacy_migration", legacy_id: legacyId || id, ...(sourceRef ? { source_ref: sourceRef } : { legacy_source: "daily/2026-11-01.md" }) },
    current_memory_id: id + "-v1",
    versions: [{ memory_id: id + "-v1", version: 1, state, content, content_sha256: sha(content) }],
    created_at: "2026-11-01T00:00:00.000Z", updated_at: "2026-11-01T00:00:00.000Z", audit: [],
  };
}
function putEntity(e) {
  const dir = join(INST, "domains", "project", "memories");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, e.entity_id + ".json"), JSON.stringify(e, null, 2) + "\n");
}
function daily(lines) {
  mkdirSync(join(INST, "daily"), { recursive: true });
  writeFileSync(join(INST, "daily", `${DATE}.md`),
    `# ${DATE}\n\n## 会话 test（2026-12-01T02:00:00.000Z）\n\n` + lines.map(l => `- **⭐👤 用户（决策）**：${l}`).join("\n") + "\n", "utf8");
}
function run() {
  const r = spawnSync(process.execPath, ["--experimental-sqlite", SCRIPT, "--date", DATE, "--root", INST, "--dry-run"], { encoding: "utf8", timeout: 120000 });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: (r.stdout || "") + (r.stderr || "") };
}

mkdirSync(join(INST, "memories"), { recursive: true });

console.log("\n[1] 决策已迁移到 domains/ → 不得再建兄弟卡");
{
  const text = "统一用三域承载决策，不再建 adr 目录";
  putEntity(entity("ent-migrated", text));
  daily([text]);
  const r = run();
  ok("dry-run 成功", r.status === 0 && r.data, r.out.slice(0, 240));
  ok("已迁移决策不再生成", (r.data?.generated || []).length === 0, JSON.stringify(r.data?.generated));
  ok("跳过原因写明内容已存在", (r.data?.skipped || []).some(s => /已存在|含此原文/.test(s)), JSON.stringify(r.data?.skipped));
}

console.log("\n[2] 隐藏卡（来源不可用）同样算已存在——否则会被复活成重复卡");
{
  const text = "隐藏来源的决策也必须判重";
  putEntity(entity("ent-hidden", text, { sourceRef: "events.db:cp-evt-v2:" + "0".repeat(32) }));
  daily([text]);
  const r = run();
  ok("隐藏卡不再生成", (r.data?.generated || []).length === 0, JSON.stringify(r.data?.generated));
}

console.log("\n[3] 归档卡同样算已存在——退场的决策不得被自动管道复活");
{
  const text = "已归档退场的决策不得复活";
  putEntity(entity("ent-archived", text, { state: "archived" }));
  daily([text]);
  const r = run();
  ok("归档卡不再生成", (r.data?.generated || []).length === 0, JSON.stringify(r.data?.generated));
}

console.log("\n[4] 全新决策仍要生成（旧 lane 自动管道未被修坏）");
{
  daily(["这是一条前所未有的全新决策"]);
  const r = run();
  ok("新决策生成 1 张", (r.data?.generated || []).length === 1, JSON.stringify(r.data?.generated));
}

console.log("\n[5] 新卡 id 必须避开只存在于 domains/ 的历史旧号");
{
  const prefix = DATE.replace(/-/g, "");
  putEntity(entity("ent-oldnum", "占位历史决策正文甲", { legacyId: `${prefix}-0001` }));
  putEntity(entity("ent-oldnum2", "占位历史决策正文乙", { legacyId: `${prefix}-0002` }));
  daily(["又一条前所未有的新决策"]);
  const r = run();
  const ids = r.data?.generated || [];
  ok("生成 1 张", ids.length === 1, JSON.stringify(ids));
  ok("新号避开已迁移的 0001/0002", ids[0] === `${prefix}-0003`, JSON.stringify(ids));
}

console.log("\n[6] 坏 JSON 不阻断旧 lane（fail-open）");
{
  writeFileSync(join(INST, "domains", "project", "memories", "broken.json"), "{not json", "utf8");
  daily(["坏资产存在时仍要能生成的新决策"]);
  const r = run();
  ok("坏资产下仍成功", r.status === 0 && r.data, r.out.slice(0, 240));
  ok("坏资产下新决策照常生成", (r.data?.generated || []).length === 1, JSON.stringify(r.data?.generated));
}

console.log("\n[7] 短决策识别（2026-12-01 P3-02 缺口）");
{
  const raw = (arr) => {
    mkdirSync(join(INST, "daily"), { recursive: true });
    writeFileSync(join(INST, "daily", `${DATE}.md`),
      `# ${DATE}\n\n## 会话 test（2026-12-01T02:00:00.000Z）\n\n` + arr.join("\n") + "\n", "utf8");
  };
  const Q = "- 👤 用户：你解释一下ADR工具，自动化和手动对我们系统的影响？";

  raw([Q, "- 👤 用户：不用做"]);
  let r = run();
  ok("提问后紧邻「不用做」→ 产卡", (r.data?.generated || []).length === 1, JSON.stringify(r.data?.generated) + " " + JSON.stringify(r.data?.skipped));

  raw(["- 👤 用户：不用做"]);
  r = run();
  ok("无上文提问的「不用做」→ 不产卡（宁缺勿噪）", (r.data?.generated || []).length === 0, JSON.stringify(r.data?.generated));

  raw([Q, "- 👤 用户：继续"]);
  r = run();
  ok("推进词「继续」不算决策", (r.data?.generated || []).length === 0, JSON.stringify(r.data?.generated));

  raw(["- 👤 用户：这两个方案你选哪个？", "- 👤 用户：A"]);
  r = run();
  ok("选项字母「A」紧跟提问 → 产卡", (r.data?.generated || []).length === 1, JSON.stringify(r.data?.generated));

  raw([Q, "- 👤 用户：不用做", Q, "- 👤 用户：不用做"]);
  r = run();
  ok("同决策同上文重复只产一张", (r.data?.generated || []).length === 1, JSON.stringify(r.data?.generated));

  raw(["- **⭐👤 用户（决策）**：显式标记的长决策仍然照常产卡"]);
  r = run();
  ok("原显式决策路径未被修坏", (r.data?.generated || []).length === 1, JSON.stringify(r.data?.generated));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) { for (const f of failures) console.log("  - " + f); process.exitCode = 1; }
