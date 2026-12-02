#!/usr/bin/env node
/**
 * scripts/verify-relay.mjs — 接力链路一键验收（2026-12-03 简化版）
 *
 * 一个实例就是一个项目：不再有 --project，项目边界由 --root 决定。
 *
 *   R1 新会话能否读到：到哪了、哪些项过期、省略了什么
 *   R2 两个实例目录是否互不串
 *   R3 恢复胶囊是否给出同一状态
 *   R4 决定能否查到内容/时间/状态/依据/来源；同键冲突是否并排
 *   R5 没有状态、装不下、缺时间戳时，是否明说
 *
 * 用法：node scripts/verify-relay.mjs [--keep] [--json]
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { stateItemKey } from "../lib/state-contract.js";

const REPO = join(import.meta.dirname, "..");
const KEEP = process.argv.includes("--keep");
const JSON_OUT = process.argv.includes("--json");
const SB = mkdtempSync(join(tmpdir(), "cp-relay-verify-"));
const ROOT = join(SB, "instance");
const OTHER = join(SB, "other-instance");
const results = [];
const parse = (text) => { try { return JSON.parse(text || "{}"); } catch { return {}; } };
const run = (script, argv, opts = {}) => spawnSync(process.execPath, ["--experimental-sqlite", join(REPO, script), ...argv], {
  encoding: "utf8", timeout: 90000, env: { ...process.env, ...(opts.env || {}) }, input: opts.input,
});
const cli = (argv, root = ROOT) => run("memory-cli.js", [...argv, "--root", root]);
const inject = (root = ROOT) => run("inject.js", ["--root", root, "--hint", "relay", "--bm25-only"]);
const check = (id, label, condition, detail = "") => {
  results.push({ id, label, ok: Boolean(condition), detail: String(detail).slice(0, 240) });
};

function seed(root, { revision, updatedAt, objective, task }) {
  mkdirSync(join(root, "memories"), { recursive: true });
  mkdirSync(join(root, "daily"), { recursive: true });
  writeFileSync(join(root, "reply-policy.json"), JSON.stringify({ schemaVersion: 1, revision: 1, opening: "先结论", rules: ["规则一"], forbidden: ["禁用词"] }), "utf8");
  writeFileSync(join(root, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n<!-- snapshot-end -->\n", "utf8");
  writeFileSync(join(root, "current-state.json"), JSON.stringify({
    schemaVersion: 1, revision, updatedAt, updatedBy: "verify", source: "seed",
    status: "active", objective, summary: `${objective}_SUMMARY`,
    completed: ["RELAY_DONE"], nextActions: [task, "RELAY_TASK_2", "RELAY_TASK_3", "RELAY_TASK_4", "RELAY_TASK_5"],
    blockers: ["RELAY_BLOCK"], decisions: ["RELAY_STATE_DECISION"], workingFiles: [], verification: [],
  }), "utf8");
}

try {
  const old = new Date(Date.now() - 40 * 86400000).toISOString();
  seed(ROOT, { revision: 3, updatedAt: old, objective: "RELAY_OBJECTIVE", task: "RELAY_TASK_1" });
  seed(OTHER, { revision: 1, updatedAt: new Date().toISOString(), objective: "OTHER_OBJECTIVE", task: "OTHER_TASK_1" });
  writeFileSync(join(ROOT, "state-timestamps.json"), JSON.stringify({
    [stateItemKey("nextActions", "RELAY_TASK_1")]: old,
  }, null, 2) + "\n", "utf8");

  // R1：状态、新鲜度、省略说明。
  const r1text = inject().stdout || "";
  check("R1.1", "注入带目标与待办", /RELAY_OBJECTIVE/.test(r1text) && /RELAY_TASK_1/.test(r1text), r1text.slice(0, 200));
  check("R1.2", "过期项标出天数", /40 天未确认/.test(r1text), r1text.slice(0, 240));
  check("R1.3", "缺时间戳的项被标注", /无时间戳/.test(r1text), r1text.slice(0, 240));
  const tight = run("current-state.js", ["render", "--root", ROOT, "--bytes", "260"]);
  check("R1.4", "装不下时报告省略并给展开途径", /\[省略\]/.test(tight.stdout || "") && /展开/.test(tight.stdout || ""), (tight.stdout || "").slice(0, 200));
  check("R1.5", "常驻注入不含决定段", !/^决定:/m.test(r1text), r1text.slice(0, 200));

  // R2：两个实例目录互不串。
  const r2text = inject(OTHER).stdout || "";
  check("R2.1", "另一个实例看不到本实例目标", !/RELAY_OBJECTIVE/.test(r2text), r2text.slice(0, 200));
  check("R2.2", "另一个实例看到自己的目标", /OTHER_OBJECTIVE/.test(r2text), r2text.slice(0, 200));
  check("R2.3", "本实例看不到另一个实例的待办", !/OTHER_TASK_1/.test(r1text), r1text.slice(0, 200));

  // R3：恢复胶囊。
  const r3text = run("resume-context.js", ["render", "--root", ROOT, "--bytes", "4000"]).stdout || "";
  check("R3.1", "恢复胶囊带容器", /<context-recovery/.test(r3text), r3text.slice(0, 160));
  check("R3.2", "恢复胶囊带 revision", /revision="3"/.test(r3text) || /revision 3/.test(r3text), r3text.slice(0, 120));
  check("R3.3", "恢复胶囊保留状态字段", /objective: RELAY_OBJECTIVE/.test(r3text), r3text.slice(0, 200));

  // R4：决定查询。
  writeFileSync(join(ROOT, "memories", "20260101-0001.md"),
    "---\nid: 20260101-0001\ncreated: 2026-01-01T00:00:00+08:00\nsource: manual:legacy\nstatus: 🟢当前\ntype: 事件\ntags: [决策]\nscope: workspace\n---\n旧卡正文：看起来像决定但没有类别字段\n", "utf8");
  const made = (content, sourceRef) => {
    const created = parse(cli(["domains", "candidate", "create", "--content", content, "--scope", "workspace", "--source-ref", sourceRef, "--kind", "decision", "--user-confirmed", "--actor", "verify"]).stdout);
    const id = created.candidate?.candidate_id;
    cli(["domains", "candidate", "classify", "--id", id, "--domain", "project", "--user-confirmed", "--actor", "verify"]);
    const preview = parse(cli(["domains", "candidate", "preview", "--id", id]).stdout);
    return parse(cli(["domains", "candidate", "confirm", "--id", id, "--preview-hash", preview.preview_hash, "--user-confirmed", "--actor", "verify"]).stdout)?.memory?.memory_id;
  };
  const d1 = made("发布前跑全量测试", "manual:rel1");
  const d2 = made("发布前跑全量测试（修订）", "manual:rel2");
  if (d1) cli(["decisions", "tag", "--id", d1, "--key", "release", "--user-confirmed", "--actor", "verify"]);
  if (d2) cli(["decisions", "tag", "--id", d2, "--key", "release", "--user-confirmed", "--actor", "verify"]);
  const r4 = parse(cli(["decisions"]).stdout);
  const item = (r4.decisions || []).find(x => x.memory_id === d1);
  check("R4.1", "决定返回五个字段", item && ["content", "decided_at", "state", "basis", "source"].every(f => item[f] !== undefined && item[f] !== null), JSON.stringify(item));
  check("R4.2", "同主题键冲突并排", (r4.conflicts || []).some(c => c.key === "release" && c.items.length === 2), JSON.stringify(r4.conflicts));
  check("R4.3", "旧卡只标类别未知", (r4.legacy_unknown?.count ?? 0) >= 1
    && (r4.legacy_unknown?.ids || []).includes("20260101-0001")
    && !JSON.stringify(r4.decisions || []).includes("20260101-0001"), JSON.stringify(r4.legacy_unknown));

  // R5：没有状态、装不下、缺时间戳。
  const EMPTY = join(SB, "empty");
  mkdirSync(EMPTY, { recursive: true });
  check("R5.1", "空实例明确说尚未建立", parse(run("current-state.js", ["show", "--root", EMPTY]).stdout).revision === 0);
  writeFileSync(join(EMPTY, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n<!-- snapshot-end -->\n", "utf8");
  run("update-snapshot.js", ["--root", EMPTY]);
  const emptySnap = spawnSync(process.execPath, [join(REPO, "current-state.js"), "update", "--root", EMPTY, "--expected-revision", "0"], { input: JSON.stringify({ objective: "X" }), encoding: "utf8" });
  check("R5.2", "空实例可建立状态", parse(emptySnap.stdout).updated === true, emptySnap.stdout || emptySnap.stderr);
  const missing = join(SB, "missing");
  mkdirSync(missing, { recursive: true });
  check("R5.3", "缺状态文件时读取不伪造内容", parse(run("current-state.js", ["show", "--root", missing]).stdout).revision === 0);
} finally {
  if (!KEEP) rmSync(SB, { recursive: true, force: true });
}

const failed = results.filter(item => !item.ok);
if (JSON_OUT) {
  process.stdout.write(JSON.stringify({ ok: failed.length === 0, sandbox: KEEP ? SB : null, results }, null, 2) + "\n");
} else {
  for (const item of results) {
    console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.id}  ${item.label}${item.ok ? "" : ` — ${item.detail}`}`);
  }
  console.log(`\n接力验收：${results.length - failed.length}/${results.length} 通过${KEEP ? `（沙箱保留：${SB}）` : ""}`);
}
process.exitCode = failed.length ? 1 : 0;