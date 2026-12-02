#!/usr/bin/env node
/**
 * scripts/verify-relay.mjs — 接力链路一键验收（P6-6）
 *
 * 回答五个问题，每条都有可观察结果：
 *   R1 新会话能否读到：哪个项目、上次到哪、哪些项过期、省略了什么
 *   R2 两个项目的状态是否互不串
 *   R3 恢复胶囊是否给出同一项目的同一状态
 *   R4 决定能否查到内容/时间/状态/依据/来源；同键冲突是否并排
 *   R5 绑不上、缺时间戳、装不下时，是否明说而不是装作正常
 *
 * 用法：node scripts/verify-relay.mjs [--keep] [--json]
 * 退出码：全部通过 0，任何一项失败 1。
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
const NODE = process.execPath;
const results = [];
const parse = (text) => { try { return JSON.parse(text || "{}"); } catch { return {}; } };
const run = (script, argv, opts = {}) => spawnSync(NODE, ["--experimental-sqlite", join(REPO, script), ...argv], {
  encoding: "utf8", timeout: 90000, env: { ...process.env, ...(opts.env || {}) }, input: opts.input,
});
const cli = (argv) => run("memory-cli.js", [...argv, "--root", ROOT]);
const inject = (argv, env) => run("inject.js", ["--root", ROOT, "--hint", "relay", "--bm25-only", ...argv], { env });
const check = (id, label, condition, detail = "") => {
  results.push({ id, label, ok: Boolean(condition), detail: String(detail).slice(0, 240) });
};

try {
  mkdirSync(join(ROOT, "memories"), { recursive: true });
  mkdirSync(join(ROOT, "daily"), { recursive: true });
  writeFileSync(join(ROOT, "reply-policy.json"), JSON.stringify({ schemaVersion: 1, revision: 1, opening: "先结论", rules: ["规则一"], forbidden: ["禁用词"] }), "utf8");
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n<!-- snapshot-end -->\n", "utf8");

  const old = new Date(Date.now() - 40 * 86400000).toISOString();
  writeFileSync(join(ROOT, "current-state.json"), JSON.stringify({
    schemaVersion: 1, revision: 3, updatedAt: old, updatedBy: "verify", source: "seed",
    status: "active", objective: "RELAY_OBJECTIVE", summary: "RELAY_SUMMARY",
    completed: ["RELAY_DONE"], nextActions: ["RELAY_TASK_1", "RELAY_TASK_2", "RELAY_TASK_3", "RELAY_TASK_4", "RELAY_TASK_5"],
    blockers: ["RELAY_BLOCK"], decisions: ["RELAY_STATE_DECISION"], workingFiles: [], verification: [],
  }), "utf8");
  writeFileSync(join(ROOT, "state-timestamps.json"), JSON.stringify({
    [stateItemKey("nextActions", "RELAY_TASK_1")]: old,
  }, null, 2) + "\n", "utf8");

  writeFileSync(join(ROOT, "memories", "20260101-0001.md"),
    "---\nid: 20260101-0001\ncreated: 2026-01-01T00:00:00+08:00\nsource: manual:legacy\nstatus: 🟢当前\ntype: 事件\ntags: [决策]\nscope: workspace\n---\n旧卡正文：看起来像决定但没有类别字段\n", "utf8");

  cli(["project", "register", "--id", "alpha", "--name", "甲项目", "--root-path", join(SB, "alpha")]);
  cli(["project", "register", "--id", "beta", "--name", "乙项目", "--root-path", join(SB, "beta")]);
  cli(["project", "migrate", "--id", "alpha"]);
  run("current-state.js", ["update", "--project", "beta", "--expected-revision", "0", "--actor", "verify", "--root", ROOT], { input: JSON.stringify({ objective: "BETA_OBJECTIVE", nextActions: ["BETA_TASK"] }) });

  // R1：项目身份 + 状态 + 新鲜度 + 省略说明。
  const r1 = inject(["--project", "alpha"]);
  const r1text = r1.stdout || "";
  check("R1.1", "注入带项目身份", /甲项目 \(alpha\)/.test(r1text), r1text.slice(0, 160));
  check("R1.2", "注入带目标与待办", /RELAY_OBJECTIVE/.test(r1text) && /RELAY_TASK_1/.test(r1text), r1text.slice(0, 200));
  check("R1.3", "过期项标出天数", /40 天未确认/.test(r1text), r1text.slice(0, 240));
  check("R1.4", "缺时间戳的项被标注", /无时间戳/.test(r1text), r1text.slice(0, 240));
  const tight = run("inject.js", ["--root", ROOT, "--hint", "relay", "--bm25-only", "--project", "alpha", "--top", "1"], { env: { CP_PROJECT_ID: "" } });
  const tightBudget = spawnSync(NODE, [join(REPO, "current-state.js"), "render", "--root", ROOT, "--project", "alpha", "--bytes", "260"], { encoding: "utf8", timeout: 60000 });
  check("R1.5", "装不下时报告省略并给展开途径", /\[省略\]/.test(tightBudget.stdout || "") && /展开/.test(tightBudget.stdout || ""), (tightBudget.stdout || "").slice(0, 200));
  check("R1.6", "常驻注入不含决定段", !/^决定:/m.test(r1text), r1text.slice(0, 200));

  // R2：项目隔离。
  const r2 = inject(["--project", "beta"]);
  const r2text = r2.stdout || "";
  check("R2.1", "beta 看不到 alpha 的目标", !/RELAY_OBJECTIVE/.test(r2text), r2text.slice(0, 200));
  check("R2.2", "beta 看到自己的目标", /BETA_OBJECTIVE/.test(r2text), r2text.slice(0, 200));
  check("R2.3", "alpha 看不到 beta 的待办", !/BETA_TASK/.test(r1text), r1text.slice(0, 200));

  // R3：恢复胶囊与状态一致。
  const r3 = run("resume-context.js", ["render", "--root", ROOT, "--project", "alpha", "--bytes", "4000"]);
  const r3text = r3.stdout || "";
  check("R3.1", "恢复胶囊带同一项目", /<context-recovery/.test(r3text) && /甲项目 \(alpha\)/.test(r3text), r3text.slice(0, 240));
  check("R3.2", "恢复胶囊带 revision", /revision="3"/.test(r3text) || /revision 3/.test(r3text), r3text.slice(0, 120));
  check("R3.3", "恢复胶囊保留状态字段", /objective: RELAY_OBJECTIVE/.test(r3text), r3text.slice(0, 200));

  // R4：决定查询五字段 + 冲突并排。
  const made = (content, key) => {
    const created = parse(cli(["domains", "candidate", "create", "--content", content, "--scope", "workspace", "--source-ref", `manual:${key}`, "--kind", "decision", "--user-confirmed", "--actor", "verify"]).stdout);
    const id = created.candidate?.candidate_id;
    cli(["domains", "candidate", "classify", "--id", id, "--domain", "project", "--user-confirmed", "--actor", "verify"]);
    const preview = parse(cli(["domains", "candidate", "preview", "--id", id]).stdout);
    return parse(cli(["domains", "candidate", "confirm", "--id", id, "--preview-hash", preview.preview_hash, "--user-confirmed", "--actor", "verify"]).stdout)?.memory?.memory_id;
  };
  const d1 = made("发布前跑全量测试", "rel");
  const d2 = made("发布前跑全量测试（修订）", "rel2");
  if (d1) cli(["decisions", "tag", "--id", d1, "--key", "release", "--user-confirmed", "--actor", "verify"]);
  if (d2) cli(["decisions", "tag", "--id", d2, "--key", "release", "--user-confirmed", "--actor", "verify"]);
  const r4 = parse(cli(["decisions"]).stdout);
  const item = (r4.decisions || []).find(x => x.memory_id === d1);
  check("R4.1", "决定返回五个字段", item && ["content", "decided_at", "state", "basis", "source"].every(f => item[f] !== undefined && item[f] !== null), JSON.stringify(item));
  check("R4.2", "同主题键冲突并排", (r4.conflicts || []).some(c => c.key === "release" && c.items.length === 2), JSON.stringify(r4.conflicts));
  check("R4.3", "旧卡只标类别未知", (r4.legacy_unknown?.count ?? 0) >= 1
    && (r4.legacy_unknown?.ids || []).includes("20260101-0001")
    && !JSON.stringify(r4.decisions || []).includes("20260101-0001"), JSON.stringify(r4.legacy_unknown));

  // R5：未绑定与不可用必须明说。
  const r5 = inject([], { CP_PROJECT_ID: "" });
  check("R5.1", "未绑定时明确声明", /未绑定/.test(r5.stdout || ""), (r5.stdout || "").slice(0, 200));
  const missing = inject(["--project", "nope"], { CP_PROJECT_ID: "" });
  check("R5.2", "未登记项目被拒绝并列可用项", missing.status === 1 && /PROJECT_NOT_FOUND/.test(missing.stdout || "") && /alpha/.test(missing.stdout || ""), (missing.stdout || "").slice(0, 200));
  const conflict = inject(["--project", "alpha"], { CP_PROJECT_ID: "beta" });
  check("R5.3", "来源冲突被拒绝", conflict.status === 1 && /PROJECT_CONFLICT/.test(conflict.stdout || ""), (conflict.stdout || "").slice(0, 160));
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