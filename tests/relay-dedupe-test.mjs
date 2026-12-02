#!/usr/bin/env node
// relay-dedupe-test.mjs — P2：同一次注入里，门禁与状态各只出现一次。
// 判据：在 P1 提交（e281ceb）上必须红；本版必须绿。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const REPO = join(import.meta.dirname, "..");
const SB = mkdtempSync(join(tmpdir(), "cp-relay-dedupe-"));
const ROOT = join(SB, "instance");
let passed = 0, failed = 0;
const ok = (label, cond, detail = "") => cond
  ? (passed += 1, console.log(`[PASS] ${label}`))
  : (failed += 1, console.error(`[FAIL] ${label}${detail ? ` — ${String(detail).slice(0, 300)}` : ""}`));
const count = (haystack, needle) => haystack.split(needle).length - 1;

try {
  mkdirSync(join(ROOT, "memories"), { recursive: true });
  mkdirSync(join(ROOT, "daily"), { recursive: true });
  writeFileSync(join(ROOT, "reply-policy.json"), JSON.stringify({
    schemaVersion: 1, revision: 1, opening: "OPENING_MARKER", rules: ["DEDUPE_RULE_MARKER"], forbidden: ["FORBIDDEN_MARKER"],
  }), "utf8");
  writeFileSync(join(ROOT, "MEMORY.md"), "# 画像\n\nPROFILE_MARKER\n", "utf8");
  const state = {
    schemaVersion: 1, revision: 11, updatedAt: new Date().toISOString(), updatedBy: "dedupe", source: "test",
    status: "active", objective: "OBJECTIVE_MARKER", summary: "SUMMARY_MARKER",
    completed: [], nextActions: ["NEXT_MARKER"], blockers: ["BLOCKER_MARKER"],
    decisions: ["DECISION_MARKER"], workingFiles: [], verification: [],
  };
  writeFileSync(join(ROOT, "current-state.json"), JSON.stringify(state, null, 2) + "\n", "utf8");
  writeFileSync(join(ROOT, "state-timestamps.json"), "{}\n", "utf8");

  const run = spawnSync(process.execPath, [join(REPO, "inject.js"), "--hint", "anything", "--bm25-only", "--root", ROOT], { encoding: "utf8", timeout: 60000 });
  const out = run.stdout || "";
  ok("inject 退出 0", run.status === 0, run.stderr);
  ok("输出里有身份卡", out.includes("<identity-card"));
  ok("输出里有恢复胶囊", out.includes("<context-recovery"));

  ok("门禁规则只出现一次", count(out, "DEDUPE_RULE_MARKER") === 1, count(out, "DEDUPE_RULE_MARKER"));
  ok("门禁标题只出现一次", count(out, "回复门禁") === 1, count(out, "回复门禁"));
  ok("状态行只出现一次", count(out, "status: active") === 1, count(out, "status: active"));
  ok("恢复容器只出现一次", count(out, "<context-recovery") === 1, count(out, "<context-recovery"));
  ok("目标只出现一次", count(out, "OBJECTIVE_MARKER") === 1, count(out, "OBJECTIVE_MARKER"));
  ok("摘要只出现一次", count(out, "SUMMARY_MARKER") === 1, count(out, "SUMMARY_MARKER"));
  ok("待办只出现一次", count(out, "NEXT_MARKER") === 1, count(out, "NEXT_MARKER"));

  ok("用户画像保留", out.includes("PROFILE_MARKER"));
  ok("收尾义务保留", out.includes("update_current_state"));
  ok("决定段仍按居民注入策略处理", count(out, "DECISION_MARKER") <= 1, count(out, "DECISION_MARKER"));
} finally {
  rmSync(SB, { recursive: true, force: true });
}

console.log(`\nrelay-dedupe-test: ${passed} passed / ${failed} failed`);
if (failed) process.exitCode = 1; else console.log("relay-dedupe-test: all passed");