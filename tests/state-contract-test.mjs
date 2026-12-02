#!/usr/bin/env node
/**
 * state-contract-test.mjs — 状态权威源收敛（P3-02，2026-12-01）
 *
 * 病根（沙箱实证，见 pro/p3-02-state-authority-20261201.md）：
 *   ① TTL 键公式在写入侧 / 守卫侧 / 自检侧各存一份。只改写入侧口径（sha256 前 16→12 位），
 *      守卫 `if (t && …)` 静默跳过 → 项挂 40 天却零命中、verify 全绿，自检也仍绿（自证循环）。
 *   ② 快照 / recall / MCP instructions 三条注入路径各自 JSON.parse，绕过 loadCurrentState 校验。
 *      一份非法状态（objective 5000 字）被原样写成 5056B 快照注入宿主层。
 * 判据：键与阈值只有一份；口径分叉必须显式可见；非法状态一律拒注入；收尾读状态走权威读法。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { STATE_TTL_DAYS, stateItemKey, staleStateItems, untrackedStateItems } from "../lib/state-contract.js";

const HERE = import.meta.dirname;
const REPO = join(HERE, "..");
const NODE = process.execPath;
const SB = mkdtempSync(join(tmpdir(), "cp-state-contract-"));
const ENGINE = join(SB, "engine");
const ROOT = join(SB, "instance");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}

for (const d of ["memories", "daily", "backup", "core", ".context", ".flags", "eval", "lib"]) mkdirSync(join(ROOT, d), { recursive: true });
const ENGINE_FILES = [
  "memory-cli.js", "memory-retrieval.js", "validate.js", "link-graph.js", "skills-sync.js",
  "current-state.js", "update-snapshot.js", "resume-context.js", "events.js", "package.json",
  "reply-policy.json", "inject.config.json", "resources/mcp-server/index.js",
  "lib/failopen.js", "lib/source-visibility.js", "lib/text-budget.js", "lib/state-contract.js", "lib/state-render.js", "lib/project.js", "lib/context-contract.cjs",
];
for (const f of ENGINE_FILES) {
  const dst = join(ENGINE, f);
  mkdirSync(join(dst, ".."), { recursive: true });
  copyFileSync(join(REPO, f), dst);
}
for (const f of ["reply-policy.json", "inject.config.json", "package.json"]) copyFileSync(join(REPO, f), join(ROOT, f));
const { writePublicState, writePublicMemory, writePublicContext, writePublicCore, writePublicDaily } = await import(pathToFileURL(join(REPO, "tests", "fixtures", "public-fixtures.cjs")).href);
writePublicState(ROOT); writePublicMemory(ROOT); writePublicContext(ROOT); writePublicCore(ROOT);
writePublicDaily(ROOT, "2099-01-01.md", "PUBLIC_STATE_CONTRACT");
const manifestFiles = ["core/rules.md", "core/reply-style.md", "reply-policy.json", ".context/CONTEXT.md", "MEMORY.md"];
const sources = Object.fromEntries(manifestFiles.map((f) => [f, createHash("sha256").update(readFileSync(join(ROOT, f))).digest("hex")]));
writeFileSync(join(ROOT, "resume-manifest.json"), JSON.stringify({ schemaVersion: 1, policyRevision: 2, stateFile: "current-state.json", policyFile: "reply-policy.json", sources, status: "fresh" }, null, 2));
writeFileSync(join(ROOT, "eval", "last-result.json"), JSON.stringify({ summary: { recallAtK: 1, failList: [], irrelevantRate: 0 } }, null, 2));
writeFileSync(join(ROOT, "AGENTS.md"), "# 沙箱工作区\n\n## 我是谁\n\n状态契约测试占位。\n", "utf8");

const eng = (file, args, extra = {}) => spawnSync(NODE, ["--experimental-sqlite", join(ENGINE, file), ...args, "--root", ROOT], { encoding: "utf8", timeout: 90000, env: { ...process.env, CP_ROOT: ROOT, ...extra } });
const jparse = (r) => { try { return JSON.parse((r.stdout || "").trim() || "{}"); } catch { return {}; } };
const verifyStale = () => jparse(eng("memory-cli.js", ["verify"])).stale || [];
const stateFile = join(ROOT, "current-state.json");
const tsFile = join(ROOT, "state-timestamps.json");
function update(patch) {
  const pf = join(SB, "patch.json");
  writeFileSync(pf, JSON.stringify(patch), "utf8");
  return jparse(eng("current-state.js", ["update", "--file", pf, "--actor", "state-contract-test", "--source", "P3-02 测试"]));
}
/** 只回填**写入侧实际产出的键**，绝不自己算键 —— 否则测试与被测共享副本，分叉查不出来。 */
function backdateWriterKeys(field, days) {
  const map = JSON.parse(readFileSync(tsFile, "utf8"));
  const keys = Object.keys(map).filter((k) => k.startsWith(field + ":"));
  const old = new Date(Date.now() - days * 86400000).toISOString();
  for (const k of keys) map[k] = old;
  writeFileSync(tsFile, JSON.stringify(map, null, 2), "utf8");
  return keys;
}

console.log("\n[1] 判据单源：键公式与阈值只有一份");
{
  ok("STATE_TTL_DAYS = nextActions 30 / blockers 14",
    STATE_TTL_DAYS.nextActions === 30 && STATE_TTL_DAYS.blockers === 14, JSON.stringify(STATE_TTL_DAYS));
  const localFormula = /createHash\("sha256"\)\.update\(String\(item\)\)\.digest\("hex"\)\.slice\(0,\s*16\)/;
  const cs = readFileSync(join(REPO, "current-state.js"), "utf8");
  const cli = readFileSync(join(REPO, "memory-cli.js"), "utf8");
  const gs = readFileSync(join(REPO, "tests", "guard-selftest.js"), "utf8");
  ok("写入侧不再自带键公式", !localFormula.test(cs), "current-state.js 仍有本地副本");
  ok("守卫侧不再自带键公式", !localFormula.test(cli), "memory-cli.js 仍有本地副本");
  ok("自检侧不再自带键公式", !localFormula.test(gs), "guard-selftest.js 仍有本地副本");
  ok("写入侧引用共享判据", cs.includes('from "./lib/state-contract.js"'), "未委托");
  ok("守卫侧引用共享判据", cli.includes('from "./lib/state-contract.js"'), "未委托");
  ok("stateItemKey 形态 = 字段:sha256前16位",
    stateItemKey("nextActions", "abc") === "nextActions:" + createHash("sha256").update("abc").digest("hex").slice(0, 16),
    stateItemKey("nextActions", "abc"));
}

console.log("\n[2] 纯判据：超期与未跟踪");
{
  const st = { nextActions: ["甲"], blockers: ["乙"] };
  const now = Date.parse("2026-12-01T00:00:00.000Z");
  const map = {
    [stateItemKey("nextActions", "甲")]: new Date(now - 31 * 86400000).toISOString(),
    [stateItemKey("blockers", "乙")]: new Date(now - 15 * 86400000).toISOString(),
  };
  const hits = staleStateItems(st, map, now);
  ok("nextActions 31 天判超期", hits.some((h) => h.field === "nextActions" && h.message.includes("TTL 过期")), JSON.stringify(hits));
  ok("blockers 15 天判超期", hits.some((h) => h.field === "blockers" && h.message.includes("TTL 过期")), JSON.stringify(hits));
  const fresh = {
    [stateItemKey("nextActions", "甲")]: new Date(now - 29 * 86400000).toISOString(),
    [stateItemKey("blockers", "乙")]: new Date(now - 13 * 86400000).toISOString(),
  };
  ok("阈值内不报超期", staleStateItems(st, fresh, now).length === 0, JSON.stringify(staleStateItems(st, fresh, now)));
  ok("键查不到 → untracked 显式列出", untrackedStateItems(st, {}).length === 2, JSON.stringify(untrackedStateItems(st, {})));
  ok("非法时间戳不产生 NaN 超期", staleStateItems(st, { [stateItemKey("nextActions", "甲")]: "不是日期" }, now).length === 0, "");
}

console.log("\n[3] 真实链路：写入侧产键 → 守卫侧认键");
{
  const ITEM = "P3-02 链路挂起项";
  const u = update({ nextActions: [ITEM], blockers: ["P3-02 链路阻塞项"], status: "active" });
  ok("update 成功", u.updated === true, JSON.stringify(u).slice(0, 160));
  ok("未回填时不报 TTL", !verifyStale().some((s) => s.includes("TTL 过期")), JSON.stringify(verifyStale()));
  const k1 = backdateWriterKeys("nextActions", 40);
  ok("写入侧确实产出了 nextActions 键", k1.length === 1, JSON.stringify(k1));
  ok("挂 40 天 → verify 报 TTL 过期", verifyStale().some((s) => s.includes("TTL 过期") && s.includes("nextActions")), JSON.stringify(verifyStale()));
  const k2 = backdateWriterKeys("blockers", 20);
  ok("阻塞 20 天 → verify 报 TTL 过期", k2.length === 1 && verifyStale().some((s) => s.includes("TTL 过期") && s.includes("blockers")), JSON.stringify(verifyStale()));
}

console.log("\n[4] 键口径分叉必须显式可见（原静默全绿点）");
{
  // 把时间戳表换成「另一套口径」产出的键：守卫认不出，但绝不能表现为全绿。
  const st = jparse(eng("current-state.js", ["show"]));
  const divergent = {};
  for (const field of ["nextActions", "blockers"]) {
    for (const item of (st[field] || [])) {
      divergent[field + ":" + createHash("sha256").update(String(item)).digest("hex").slice(0, 12)] = new Date().toISOString();
    }
  }
  writeFileSync(tsFile, JSON.stringify(divergent, null, 2), "utf8");
  const stale = verifyStale();
  ok("口径分叉 → 显式报「状态项时间戳缺失」", stale.some((s) => s.includes("状态项时间戳缺失")), JSON.stringify(stale));
  ok("分叉时不谎报 TTL 过期", !stale.some((s) => s.includes("TTL 过期")), JSON.stringify(stale));
}

console.log("\n[5] 非法状态：三条注入路径一律拒注入");
{
  const LONG = "X".repeat(5000);
  const bad = {
    schemaVersion: 1, revision: 7, updatedAt: null, updatedBy: null, source: null,
    status: "不是合法状态", objective: LONG, summary: "y".repeat(5000),
    completed: [], nextActions: "不是数组", blockers: [], decisions: [], workingFiles: [], verification: [],
  };
  writeFileSync(stateFile, JSON.stringify(bad, null, 2), "utf8");
  const shown = jparse(eng("current-state.js", ["show"]));
  ok("权威读法判定 invalid", Array.isArray(shown.invalid) && shown.invalid.length > 0, JSON.stringify(shown).slice(0, 160));

  eng("update-snapshot.js", []);
  const agents = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
  const block = (agents.match(/<!-- snapshot-start -->([\s\S]*?)<!-- snapshot-end -->/) || [, ""])[1];
  ok("快照显式声明拒绝注入", block.includes("状态非法，已拒绝注入"), block.slice(0, 200));
  ok("快照不含超长 objective", !block.includes("X".repeat(200)), `快照 ${Buffer.byteLength(block)}B`);
  ok("快照体积回到正常量级", Buffer.byteLength(block) < 1200, `${Buffer.byteLength(block)}B`);

  const recall = eng("memory-cli.js", ["recall", "状态契约"]);
  const recallText = (recall.stdout || "") + (recall.stderr || "");
  ok("recall 拒绝注入非法状态", recallText.includes("非法，已拒绝注入"), recallText.slice(0, 200));
  ok("recall 不含超长 objective", !recallText.includes("X".repeat(200)), "");

  const init = spawnSync(NODE, [join(ENGINE, "resources/mcp-server/index.js"), "--root", ROOT], {
    input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n",
    encoding: "utf8", timeout: 60000, env: { ...process.env, CP_WATCH_SCRIPT: join(SB, "missing-watch.js") },
  });
  let row = {}; try { row = JSON.parse((init.stdout || "").trim().split("\n").filter(Boolean).pop() || "{}"); } catch {}
  const instructions = String(row.result?.instructions || "");
  ok("MCP instructions 拒绝注入非法状态", instructions.includes("接力状态非法，已拒绝注入"), instructions.slice(0, 200));
  ok("MCP instructions 不含超长 objective", !instructions.includes("X".repeat(200)), "");

  const stale = verifyStale();
  ok("verify 显式暴露状态非法", stale.some((s) => s.includes("current-state.json 非法")), JSON.stringify(stale).slice(0, 240));
}

console.log("\n[6] 收尾读状态走权威读法");
{
  const wrap = readFileSync(join(REPO, "wrap-up.cjs"), "utf8");
  ok("wrap-up 不再裸读 current-state.json", !/readFileSync\(join\(ROOT, "current-state\.json"\)/.test(wrap), "仍有绕过校验的裸读");
  ok("wrap-up 委托 current-state.js show", /"current-state\.js"\),\s*"show"/.test(wrap), "未走权威读法");
  ok("wrap-up 处理 invalid 分支", wrap.includes("cur.invalid"), "非法状态未被识别");
  const labels = [...wrap.matchAll(/\b(\d)\/(\d)\b/g)].map((m) => m[0]);
  ok("步号与实际步数一致（全 /7）", labels.length > 0 && labels.every((l) => l.endsWith("/7")), JSON.stringify([...new Set(labels)]));
  // 权威读法在缺文件 / 非法文件时都必须给出可判定的结果，而不是抛裸栈
  const emptyRoot = join(SB, "empty-instance");
  mkdirSync(emptyRoot, { recursive: true });
  const missing = spawnSync(NODE, ["--experimental-sqlite", join(ENGINE, "current-state.js"), "show", "--root", emptyRoot], { encoding: "utf8", timeout: 30000 });
  const mj = jparse(missing);
  ok("缺状态文件 → revision 0 而非崩溃", missing.status === 0 && mj.revision === 0, `exit=${missing.status} ${(missing.stdout || missing.stderr || "").slice(0, 120)}`);
}

console.log("\n[7] 缺文件 ≠ 空状态：不许把「没有状态」伪装成正常接力");
{
  const bare = join(SB, "bare-instance");
  mkdirSync(bare, { recursive: true });
  const init = spawnSync(NODE, [join(ENGINE, "resources/mcp-server/index.js"), "--root", bare], {
    input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n",
    encoding: "utf8", timeout: 60000, env: { ...process.env, CP_WATCH_SCRIPT: join(SB, "missing-watch.js") },
  });
  let row = {}; try { row = JSON.parse((init.stdout || "").trim().split("\n").filter(Boolean).pop() || "{}"); } catch {}
  const text = String(row.result?.instructions || "");
  ok("MCP 缺状态文件 → 显式报读取失败", text.includes("接力状态读取失败"), text.slice(0, 160));
  ok("MCP 缺文件时不谎报 revision 0 接力", !text.includes("接力状态 revision 0"), text.slice(0, 160));
  // 空状态（文件在、revision 0）与缺文件必须给出不同说法
  writeFileSync(join(bare, "current-state.json"), JSON.stringify({
    schemaVersion: 1, revision: 0, updatedAt: null, updatedBy: null, source: null, status: "paused",
    objective: "", summary: "", completed: [], nextActions: [], blockers: [], decisions: [], workingFiles: [], verification: [],
  }), "utf8");
  const init2 = spawnSync(NODE, [join(ENGINE, "resources/mcp-server/index.js"), "--root", bare], {
    input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n",
    encoding: "utf8", timeout: 60000, env: { ...process.env, CP_WATCH_SCRIPT: join(SB, "missing-watch.js") },
  });
  let row2 = {}; try { row2 = JSON.parse((init2.stdout || "").trim().split("\n").filter(Boolean).pop() || "{}"); } catch {}
  const text2 = String(row2.result?.instructions || "");
  ok("空状态 → 说「尚未建立」而非读取失败", text2.includes("尚未建立") && !text2.includes("接力状态读取失败"), text2.slice(0, 160));
}

rmSync(SB, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) { for (const f of failures) console.log("  - " + f); process.exitCode = 1; }
