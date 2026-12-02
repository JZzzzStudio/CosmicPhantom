#!/usr/bin/env node
// relay-freshness-test.mjs — P1：过期、缺时间戳与状态年龄必须出现在注入里。
// 判据：在 P0 提交（4c1a4fa）上必须红；本版必须绿。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { stateItemKey } from "../lib/state-contract.js";

const REPO = join(import.meta.dirname, "..");
const SB = mkdtempSync(join(tmpdir(), "cp-relay-freshness-"));
const ROOT = join(SB, "instance");
let passed = 0, failed = 0;
const ok = (label, cond, detail = "") => cond
  ? (passed += 1, console.log(`[PASS] ${label}`))
  : (failed += 1, console.error(`[FAIL] ${label}${detail ? ` — ${String(detail).slice(0, 240)}` : ""}`));
const check = (label, fn) => { try { fn(); } catch (e) { failed += 1; console.error(`[FAIL] ${label} — ${String(e.message || e).slice(0, 240)}`); } };
const load = (name) => import(pathToFileURL(join(REPO, name)).href);
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();

try {
  mkdirSync(join(ROOT, "memories"), { recursive: true });
  mkdirSync(join(ROOT, "daily"), { recursive: true });
  writeFileSync(join(ROOT, "reply-policy.json"), JSON.stringify({ schemaVersion: 1, revision: 1, opening: "先结论", rules: ["规则一"], forbidden: ["禁用词"] }), "utf8");
  const state = {
    schemaVersion: 1, revision: 9, updatedAt: daysAgo(12), updatedBy: "freshness-test", source: "test",
    status: "active", objective: "FRESHNESS_OBJECTIVE", summary: "FRESHNESS_SUMMARY",
    completed: ["DONE_NO_STAMP"],
    nextActions: ["OLD_TASK"],
    blockers: ["OLD_BLOCK"],
    decisions: [], workingFiles: [], verification: [],
  };
  writeFileSync(join(ROOT, "current-state.json"), JSON.stringify(state, null, 2) + "\n", "utf8");
  writeFileSync(join(ROOT, "state-timestamps.json"), JSON.stringify({
    [stateItemKey("nextActions", "OLD_TASK")]: daysAgo(40),
    [stateItemKey("blockers", "OLD_BLOCK")]: daysAgo(20),
  }, null, 2) + "\n", "utf8");
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n<!-- snapshot-end -->\n", "utf8");

  const stateMod = await load("current-state.js");
  const cardMod = await load("identity-card.js");
  const renderMod = await load("lib/state-render.js", "lib/project.js");
  const current = stateMod.loadCurrentState(ROOT);

  check("P1-1 超期待办标出天数", () => {
    const block = renderMod.renderStateBlock(current, { quota: 4000, sections: "all", freshness: true, root: ROOT });
    ok("出现未确认天数", /40 天未确认/.test(block.text), block.text);
    ok("超期项没有被当成正常项", block.text.includes("OLD_TASK ⚠️"), block.text);
  });

  check("P1-1b 阻塞按阻塞口径标注", () => {
    const block = renderMod.renderStateBlock(current, { quota: 4000, sections: "all", freshness: true, root: ROOT });
    ok("出现阻塞天数", /阻塞 20 天/.test(block.text), block.text);
  });

  check("P1-2 缺时间戳的条目单独标注", () => {
    const block = renderMod.renderStateBlock(current, { quota: 4000, sections: "all", freshness: true, root: ROOT });
    ok("完成项标为无时间戳", /DONE_NO_STAMP ⚠️ 无时间戳/.test(block.text), block.text);
  });

  check("P1-3 状态整体显示更新距今天数", () => {
    const block = renderMod.renderStateBlock(current, { quota: 4000, sections: "all", freshness: true, root: ROOT });
    ok("显示 12 天前", /（12 天前）/.test(block.text), block.text);
  });

  check("P1-4 身份卡带新鲜度标注", () => {
    const card = cardMod.buildIdentityCard(ROOT, { maxBytes: 8000 });
    ok("身份卡出现超期标注", /40 天未确认/.test(card.text), card.text.slice(0, 400));
    ok("身份卡出现无时间戳标注", /无时间戳/.test(card.text), card.text.slice(0, 400));
  });

  check("P1-5 恢复胶囊带新鲜度标注", () => {
    const text = stateMod.renderCurrentState(ROOT, 4000);
    ok("恢复文本出现超期标注", /40 天未确认/.test(text), text.slice(0, 300));
  });

  check("P1-6 快照带新鲜度标注", () => {
    const run = spawnSync(process.execPath, [join(REPO, "update-snapshot.js"), "--root", ROOT], { encoding: "utf8", timeout: 60000 });
    ok("快照脚本成功", run.status === 0, run.stderr);
    const text = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
    ok("快照出现超期标注", /40 天未确认/.test(text), text.slice(0, 400));
  });

  check("P1-7 recall 带新鲜度标注", () => {
    const run = spawnSync(process.execPath, ["--experimental-sqlite", join(REPO, "memory-cli.js"), "recall", "--root", ROOT], { encoding: "utf8", timeout: 60000 });
    ok("recall 成功", run.status === 0, run.stderr);
    ok("recall 出现超期标注", /40 天未确认/.test(run.stdout || ""), (run.stdout || "").slice(0, 300));
  });

  check("P1-8 MCP 开场说明带新鲜度标注", () => {
    const input = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "freshness", version: "1" } } },
    ].map(line => JSON.stringify(line)).join("\n") + "\n";
    const run = spawnSync(process.execPath, [join(REPO, "resources", "mcp-server", "index.js"), "--root", ROOT], { input, encoding: "utf8", timeout: 60000 });
    const reply = JSON.parse((run.stdout || "").trim().split(/\r?\n/).filter(Boolean)[0] || "{}");
    const instructions = reply?.result?.instructions || "";
    ok("MCP instructions 出现超期标注", /40 天未确认/.test(instructions), instructions.slice(0, 300));
  });

  check("P1-9 预算受限时新鲜度标注不挤掉省略报告", () => {
    const block = renderMod.renderStateBlock(current, { quota: 120, sections: "all", freshness: true, root: ROOT });
    ok("仍有省略页脚", /\[省略\]/.test(block.text), block.text);
    ok("正文不超预算", Buffer.byteLength(block.text) <= 120, Buffer.byteLength(block.text));
  });
} finally {
  rmSync(SB, { recursive: true, force: true });
}

console.log(`\nrelay-freshness-test: ${passed} passed / ${failed} failed`);
if (failed) process.exitCode = 1; else console.log("relay-freshness-test: all passed");