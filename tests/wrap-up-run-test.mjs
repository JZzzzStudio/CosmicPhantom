// tests/wrap-up-run-test.mjs — 收尾链真跑冒烟（2026-12-03）
// 背景：删 change-ledger 时留下 `degraded` 未定义，wrap-up 走完 6 步后 ReferenceError 退出 1；
//   静态测试和 verify:relay 都没抓到时序尾部，实例上收尾实际是坏的。此测试真跑一条最小实例。
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const NODE = process.execPath;
const SB = mkdtempSync(join(tmpdir(), "cp-wrapup-"));
const ROOT = join(SB, "root");
let pass = 0;
const fail = [];

function check(name, ok, detail = "") {
  if (ok) { pass += 1; console.log(`  [PASS] ${name}`); }
  else { fail.push(name); console.log(`  [FAIL] ${name} -- ${detail}`); }
}
function run(script, args, input) {
  return spawnSync(NODE, ["--experimental-sqlite", join(ROOT, script), ...args, "--root", ROOT], {
    encoding: "utf8", timeout: 180000, input,
  });
}

mkdirSync(ROOT, { recursive: true });
for (const name of readdirSync(REPO)) {
  if (/\.(js|cjs|mjs)$/.test(name)) cpSync(join(REPO, name), join(ROOT, name));
}
for (const name of ["package.json", "inject.config.json", "reply-policy.json", "hosts.json"]) {
  try { cpSync(join(REPO, name), join(ROOT, name)); } catch {}
}
for (const dir of ["lib", "core", "resources"]) cpSync(join(REPO, dir), join(ROOT, dir), { recursive: true });
for (const dir of ["memories", "daily", "backup", "distilled"]) mkdirSync(join(ROOT, dir), { recursive: true });

writeFileSync(join(ROOT, "current-state.json"), JSON.stringify({
  revision: 1, status: "active", objective: "收尾冒烟", summary: "验证 wrap-up 六步全链",
  nextActions: [], blockers: [], completed: [], verification: [], workingFiles: [], decisions: [],
  updatedAt: new Date().toISOString(),
}, null, 2));

const transcript = join(ROOT, "turn.jsonl");
writeFileSync(transcript, JSON.stringify({ type: "user", message: { content: "收尾冒烟事件" } }) + "\n");
const ingested = run("events.js", ["manual", "--transcript", transcript]);
check("事件摄取建库", ingested.status === 0 && /"logged"\s*:\s*1/.test(ingested.stdout), ingested.stdout || ingested.stderr);

// 实例回归：唯一旧卡待验证（不可见）时，index 也必须与真源条目数对齐，否则 indexDrift 永久为 true。
writeFileSync(join(ROOT, "memories", "2026-12.md"), [
  "# 2026-12 记忆桶", "", "§§§", "",
  "---", "id: 20261203-0001", "created: 2026-12-03T10:00:00+08:00", "source: daily/2026-12-03.md",
  "status: ⏳待验证", "type: 事件", "tags: [冒烟]", "scope: workspace", "---", "待验证卡：索引对齐检查", "", "§§§", "",
].join("\n"));
const indexed = run("memory-cli.js", ["index"]);
check("索引包含待验证旧卡", indexed.status === 0 && /"indexed"\s*:\s*1/.test(indexed.stdout), indexed.stdout || indexed.stderr);
const drift = run("memory-cli.js", ["verify"]);
check("indexDrift 为 false", drift.status === 0 && /"indexDrift"\s*:\s*false/.test(drift.stdout), (drift.stdout || "").match(/"indexDrift"[^,]*/)?.[0] || drift.stderr);

const wrap = run("wrap-up.cjs", ["--skip-state"]);
const out = (wrap.stdout || "") + (wrap.stderr || "");
check("wrap-up 退出码 0（尾部不再 ReferenceError）", wrap.status === 0, `status=${wrap.status} ${out.split("\n").filter(Boolean).slice(-4).join(" | ")}`);
check("六步全部执行", ["1/6", "2/6", "4/6", "5/6", "6/6"].every(s => out.includes(`✅ ${s}`)), out.split("\n").filter(l => l.includes("/6")).join(" | "));
check("打印全链通过", out.includes("收尾完成") && out.includes("全链通过"), out.split("\n").filter(l => l.includes("收尾完成")).join(" | "));
check("无未定义引用", !out.includes("ReferenceError"), out.split("\n").filter(l => l.includes("Error")).slice(0, 2).join(" | "));

console.log(fail.length ? `\nFAIL — ${fail.length} 项未通过` : `\nPASS — ${pass} 项通过`);
process.exit(fail.length ? 1 : 0);