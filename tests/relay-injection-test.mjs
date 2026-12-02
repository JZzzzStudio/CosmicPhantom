#!/usr/bin/env node
// relay-injection-test.mjs — P0：状态渲染的条数上限、整条丢弃、省略报告与快照完整性。
// 判据：同一套检查在改动前必须红，改动后必须绿（负对照见报告）。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const REPO = join(import.meta.dirname, "..");
const SB = mkdtempSync(join(tmpdir(), "cp-relay-injection-"));
const ROOT = join(SB, "instance");
let failed = 0;
let passed = 0;

function ok(label, condition, detail = "") {
  if (condition) { passed += 1; console.log(`[PASS] ${label}`); }
  else { failed += 1; console.error(`[FAIL] ${label}${detail ? ` — ${String(detail).slice(0, 300)}` : ""}`); }
}
function check(label, fn) {
  try { fn(); } catch (error) { failed += 1; console.error(`[FAIL] ${label} — ${String(error.message || error).slice(0, 300)}`); }
}
const load = (name) => import(pathToFileURL(join(REPO, name)).href);

try {
  mkdirSync(join(ROOT, "memories"), { recursive: true });
  mkdirSync(join(ROOT, "daily"), { recursive: true });
  writeFileSync(join(ROOT, "reply-policy.json"), JSON.stringify({
    schemaVersion: 1, revision: 1, opening: "先结论", rules: ["规则一"], forbidden: ["禁用词"],
  }), "utf8");
  const now = new Date().toISOString();
  const fixture = {
    schemaVersion: 1, revision: 7, updatedAt: now, updatedBy: "relay-test", source: "test",
    status: "active", objective: "OBJECTIVE_MARKER", summary: "SUMMARY_MARKER",
    completed: ["COMPLETED_1", "COMPLETED_2"],
    nextActions: ["NEXT_1", "NEXT_2", "NEXT_3", "NEXT_4", "NEXT_5", "NEXT_6"],
    blockers: ["BLOCK_1", "BLOCK_2", "BLOCK_3", "BLOCK_4"],
    decisions: ["DECISION_1", "DECISION_2", "DECISION_3"],
    workingFiles: ["FILE_1"],
    verification: ["VERIFY_1"],
  };
  writeFileSync(join(ROOT, "current-state.json"), JSON.stringify(fixture, null, 2) + "\n", "utf8");
  writeFileSync(join(ROOT, "state-timestamps.json"), "{}\n", "utf8");
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n<!-- snapshot-end -->\n", "utf8");

  const stateMod = await load("current-state.js");
  const cardMod = await load("identity-card.js");
  let renderMod = null;
  try { renderMod = await load("lib/state-render.js"); } catch {}
  const render = renderMod?.renderStateBlock || (() => ({ text: "", omitted: [] }));
  ok("P0-0 统一渲染模块可用", Boolean(renderMod && typeof renderMod.renderStateBlock === "function"));

  // P0-1：写入不再有 3 条上限。
  check("P0-1 写入接受 6 条待办与 4 条阻塞", () => {
    const next = stateMod.updateCurrentState(ROOT, {
      nextActions: ["NEXT_1", "NEXT_2", "NEXT_3", "NEXT_4", "NEXT_5", "NEXT_6"],
      blockers: ["BLOCK_1", "BLOCK_2", "BLOCK_3", "BLOCK_4"],
    }, { actor: "relay-test", source: "p0-1" });
    ok("写入后待办保持 6 条", next.nextActions.length === 6, next.nextActions.length);
    ok("写入后阻塞保持 4 条", next.blockers.length === 4, next.blockers.length);
    ok("revision 递增", next.revision === 8, next.revision);
  });

  // 内部 present 标记不能落盘（审查 A-1）：第二次更新后仍然不出现。
  check("P0-1b 内部 present 字段不落盘", () => {
    stateMod.updateCurrentState(ROOT, { completed: ["COMPLETED_1", "COMPLETED_2"] }, { actor: "relay-test", source: "p0-1b" });
    const saved = JSON.parse(readFileSync(join(ROOT, "current-state.json"), "utf8"));
    ok("状态文件不含 present", !("present" in saved), JSON.stringify(Object.keys(saved)));
    const shown = JSON.parse(spawnSync(process.execPath, ["--experimental-sqlite", join(REPO, "current-state.js"), "show", "--root", ROOT], { encoding: "utf8" }).stdout);
    ok("show 输出不含 present", !("present" in shown));
  });

  // P0-2：预算充足时不再按 4/3/2 切片。
  check("P0-2 预算充足时全部条目都进身份卡", () => {
    const card = cardMod.buildIdentityCard(ROOT, { maxBytes: 24000 });
    for (const marker of ["NEXT_4", "NEXT_5", "NEXT_6", "BLOCK_4", "COMPLETED_2"]) {
      ok(`身份卡包含 ${marker}`, card.text.includes(marker), card.text.slice(0, 200));
    }
    ok("预算充足时无省略", (card.stateOmitted || []).length === 0, JSON.stringify(card.stateOmitted));
  });

  // P0-3：预算不足时必须报出“哪一段、几条”，并给展开途径。
  check("P0-3 预算不足时报告省略条数", () => {
    const block = render(stateMod.loadCurrentState(ROOT), { quota: 220, sections: "all" });
    ok("产生省略记录", block.omitted.length > 0, JSON.stringify(block.omitted));
    ok("省略记录带计数", block.omitted.every(item => Number.isInteger(item.count) && item.count > 0), JSON.stringify(block.omitted));
    ok("输出带省略页脚", /\[省略\]/.test(block.text), block.text);
    ok("页脚含展开途径", block.text.includes("current-state.js show"), block.text);
    const card = cardMod.buildIdentityCard(ROOT, { maxBytes: 380 });
    ok("身份卡把省略记录回传调用方", Array.isArray(card.stateOmitted) && card.stateOmitted.length > 0, JSON.stringify(card.stateOmitted));
  });

  // P0-4：不再按字符比例切，任何一行都是完整条目。
  check("P0-4 状态文本只整条丢弃，不切半行", () => {
    const text = stateMod.renderCurrentState(ROOT, 420);
    const body = text.replace(/^<current-state[^>]*>\n/, "").replace(/\n<\/current-state>\n?$/, "");
    ok("有界输出带省略说明", /\[省略\]/.test(body) || /available="false"/.test(text), text.slice(0, 200));
    const allowed = /^(status:|objective:|summary:|updated:|更新:|[A-Za-z\u4e00-\u9fa5]+:|\[省略\]|- )/;
    const broken = body.split("\n").filter(line => line && !allowed.test(line));
    ok("每一行都是完整字段或完整条目", broken.length === 0, JSON.stringify(broken.slice(0, 3)));
    ok("未出现旧的按字符截断标记", !text.includes("[truncated; run current-state.js show for full state]"), text.slice(-160));
  });

  // P0-5：快照带全字段，revision 与状态一致。
  check("P0-5 快照覆盖摘要/已完成/阻塞/验证，revision 对齐", () => {
    const run = spawnSync(process.execPath, [join(REPO, "update-snapshot.js"), "--root", ROOT], { encoding: "utf8", timeout: 60000 });
    ok("快照脚本退出 0", run.status === 0, run.stderr || run.stdout);
    const file = join(ROOT, "AGENTS.md");
    ok("快照文件已生成", existsSync(file));
    if (!existsSync(file)) return;
    const text = readFileSync(file, "utf8");
    const current = JSON.parse(readFileSync(join(ROOT, "current-state.json"), "utf8"));
    ok("revision 与状态一致", text.includes(`revision ${current.revision}`), text.match(/revision \d+/)?.[0]);
    for (const marker of ["SUMMARY_MARKER", "COMPLETED_1", "BLOCK_1", "VERIFY_1"]) {
      ok(`快照包含 ${marker}`, text.includes(marker), text.slice(0, 240));
    }
    ok("不再用旧的“最近决策：”拼接", !text.includes("- 最近决策："), text.slice(0, 240));
  });

  // 回归：无状态时不得写出半截快照。
  check("P0-5b 空实例快照明确写“尚未建立”", () => {
    const empty = join(SB, "empty");
    mkdirSync(empty, { recursive: true });
    writeFileSync(join(empty, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n<!-- snapshot-end -->\n", "utf8");
    const run = spawnSync(process.execPath, [join(REPO, "update-snapshot.js"), "--root", empty], { encoding: "utf8", timeout: 60000 });
    ok("空实例退出 0", run.status === 0, run.stderr);
    const text = readFileSync(join(empty, "AGENTS.md"), "utf8");
    ok("明确写状态尚未建立", text.includes("状态尚未建立"), text.slice(0, 200));
  });
} finally {
  rmSync(SB, { recursive: true, force: true });
}

console.log(`\nrelay-injection-test: ${passed} passed / ${failed} failed`);
if (failed) process.exitCode = 1; else console.log("relay-injection-test: all passed");