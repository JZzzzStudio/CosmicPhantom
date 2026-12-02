#!/usr/bin/env node
// relay-decisions-test.mjs — P5：决定只认显式类别；常驻注入不带决定；同键并排；状态保留旧版。
// 判据：在 P4 提交（9559b93）上必须红；本版必须绿。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const REPO = join(import.meta.dirname, "..");
const SB = mkdtempSync(join(tmpdir(), "cp-relay-decisions-"));
const ROOT = join(SB, "instance");
let passed = 0, failed = 0;
const ok = (label, cond, detail = "") => cond
  ? (passed += 1, console.log(`[PASS] ${label}`))
  : (failed += 1, console.error(`[FAIL] ${label}${detail ? ` — ${String(detail).slice(0, 320)}` : ""}`));
const parse = (text) => { try { return JSON.parse(text || "{}"); } catch { return {}; } };
const cli = (argv) => spawnSync(process.execPath, ["--experimental-sqlite", join(REPO, "memory-cli.js"), ...argv, "--root", ROOT], { encoding: "utf8", timeout: 60000 });
const AUTH = ["--user-confirmed", "--actor", "p5"];

function makeDecision(content, kind = "decision", sourceRef = "manual:p5") {
  const created = parse(cli(["domains", "candidate", "create", "--content", content, "--scope", "workspace",
    "--source-ref", sourceRef, "--kind", kind, ...AUTH]).stdout);
  const id = created.candidate?.candidate_id;
  if (!id) return { error: created };
  cli(["domains", "candidate", "classify", "--id", id, "--domain", "project", ...AUTH]);
  const preview = parse(cli(["domains", "candidate", "preview", "--id", id]).stdout);
  const confirmed = parse(cli(["domains", "candidate", "confirm", "--id", id, "--preview-hash", preview.preview_hash, ...AUTH]).stdout);
  return { id, memory: confirmed.memory?.memory_id, confirmed };
}

try {
  mkdirSync(join(ROOT, "memories"), { recursive: true });
  mkdirSync(join(ROOT, "daily"), { recursive: true });
  writeFileSync(join(ROOT, "reply-policy.json"), JSON.stringify({ schemaVersion: 1, revision: 1, opening: "先结论", rules: ["规则一"], forbidden: ["禁用词"] }), "utf8");
  writeFileSync(join(ROOT, "current-state.json"), JSON.stringify({
    schemaVersion: 1, revision: 1, updatedAt: new Date().toISOString(), updatedBy: "p5", source: "test",
    status: "active", objective: "P5_OBJECTIVE", summary: "",
    completed: [], nextActions: ["P5_NEXT"], blockers: [], decisions: ["DECISION_IN_STATE"], workingFiles: [], verification: [],
  }), "utf8");
  // 旧卡：没有 kind 字段，只能算“类别未知”。
  writeFileSync(join(ROOT, "memories", "20260101-0001.md"),
    "---\nid: 20260101-0001\ncreated: 2026-01-01T00:00:00+08:00\nsource: manual:p5-legacy\nstatus: 🟢当前\ntype: 事件\ntags: [决策]\nscope: workspace\n---\nLEGACY_DECISION_LOOKING_CARD\n", "utf8");

  const d1 = makeDecision("决定一：发布前先跑全量测试");
  const d2 = makeDecision("决定二：发布前先跑全量测试（修订）");
  const pref = makeDecision("偏好：回复只给结论", "preference");
  ok("两条决定已确认", Boolean(d1.memory && d2.memory), JSON.stringify({ d1: d1.error || d1.confirmed, d2: d2.error || d2.confirmed }));
  ok("偏好实体已确认", Boolean(pref.memory), JSON.stringify(pref.error || pref.confirmed));

  const listed = parse(cli(["decisions"]).stdout);
  ok("决定查询成功", listed.ok === true, JSON.stringify(listed).slice(0, 200));
  ok("只列出显式决定（不含偏好）", listed.decisions?.some(x => x.memory_id === d1.memory) && !listed.decisions?.some(x => x.memory_id === pref.memory), JSON.stringify(listed.decisions?.map(x => x.memory_id)));
  const one = listed.decisions?.find(x => x.memory_id === d1.memory);
  for (const field of ["content", "decided_at", "state", "basis", "source"]) {
    ok(`返回字段 ${field}`, one && one[field] !== undefined && one[field] !== null, JSON.stringify(one));
  }
  ok("旧卡不在决定列表里", !JSON.stringify(listed.decisions || []).includes("20260101-0001"), "");
  ok("旧卡单独标为类别未知", listed.legacy_unknown?.count >= 1 && listed.legacy_unknown?.ids?.includes("20260101-0001"), JSON.stringify(listed.legacy_unknown));

  // 主题键：只允许显式决定；同键两条活跃 → 并排。
  const badTag = parse(cli(["decisions", "tag", "--id", pref.memory, "--key", "release-test", ...AUTH]).stdout);
  ok("偏好实体不能设决定主题键", badTag.code === "NOT_A_DECISION", JSON.stringify(badTag));
  const tag1 = parse(cli(["decisions", "tag", "--id", d1.memory, "--key", "release-test", ...AUTH]).stdout);
  const tag2 = parse(cli(["decisions", "tag", "--id", d2.memory, "--key", "release-test", ...AUTH]).stdout);
  ok("两条决定设置同一主题键", tag1.ok === true && tag2.ok === true, JSON.stringify({ tag1, tag2 }));
  const conflicted = parse(cli(["decisions"]).stdout);
  const pair = conflicted.conflicts?.find(x => x.key === "release-test");
  ok("同键冲突并排返回", pair && pair.items.length === 2, JSON.stringify(conflicted.conflicts));

  // 常驻注入不再带决定。
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n<!-- snapshot-end -->\n", "utf8");
  const inject = spawnSync(process.execPath, [join(REPO, "inject.js"), "--root", ROOT, "--hint", "unrelated", "--bm25-only"], { encoding: "utf8", timeout: 60000 });
  ok("身份卡不注入决定段", !/决定:/.test(inject.stdout || ""), (inject.stdout || "").slice(0, 300));
  ok("状态里的决定不进入常驻", !/DECISION_IN_STATE/.test(inject.stdout || ""), (inject.stdout || "").slice(0, 300));
  const snap = spawnSync(process.execPath, [join(REPO, "update-snapshot.js"), "--root", ROOT], { encoding: "utf8", timeout: 60000 });
  ok("快照脚本成功", snap.status === 0, snap.stderr);
  ok("快照不含决定段", !/决定:/.test(readFileSync(join(ROOT, "AGENTS.md"), "utf8")), readFileSync(join(ROOT, "AGENTS.md"), "utf8").slice(0, 300));

  // P5-6：状态更新保留旧版。
  const stateCli = (argv, input) => spawnSync(process.execPath, ["--experimental-sqlite", join(REPO, "current-state.js"), ...argv, "--root", ROOT], { encoding: "utf8", timeout: 60000, input });
  cli(["project", "register", "--id", "demo", "--name", "演示", "--root-path", join(SB, "demo")]);
  cli(["project", "migrate", "--id", "demo"]);
  const u1 = parse(stateCli(["update", "--project", "demo", "--expected-revision", "1", "--actor", "p5"], JSON.stringify({ summary: "第一次更新" })).stdout);
  ok("项目状态第一次更新", u1.updated === true, JSON.stringify(u1).slice(0, 200));
  const u2 = parse(stateCli(["update", "--project", "demo", "--expected-revision", "2", "--actor", "p5"], JSON.stringify({ summary: "第二次更新" })).stdout);
  ok("项目状态第二次更新", u2.updated === true, JSON.stringify(u2).slice(0, 200));
  const history = parse(stateCli(["history", "--project", "demo"]).stdout);
  ok("历史保留两次旧版", history.count === 2 && history.history.map(x => x.revision).join(",") === "1,2", JSON.stringify(history));
  const projectFile = join(ROOT, "projects", "demo.json");
  const projectRaw = existsSync(projectFile) ? parse(readFileSync(projectFile, "utf8")) : {};
  ok("旧版内容可追溯", projectRaw.history?.[0]?.state?.summary === "" && projectRaw.history?.[1]?.state?.summary === "第一次更新", JSON.stringify(projectRaw.history?.map(x => x.state?.summary)));
} finally {
  rmSync(SB, { recursive: true, force: true });
}

console.log(`\nrelay-decisions-test: ${passed} passed / ${failed} failed`);
if (failed) process.exitCode = 1; else console.log("relay-decisions-test: all passed");