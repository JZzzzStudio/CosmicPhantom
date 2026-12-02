#!/usr/bin/env node
// relay-state-shard-test.mjs — P4：状态按项目分片、迁移、回退、无主写入拒绝。
// 判据：在 P3 提交（cbc4e9c）上必须红；本版必须绿。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const REPO = join(import.meta.dirname, "..");
const SB = mkdtempSync(join(tmpdir(), "cp-relay-shard-"));
const ROOT = join(SB, "instance");
let passed = 0, failed = 0;
const ok = (label, cond, detail = "") => cond
  ? (passed += 1, console.log(`[PASS] ${label}`))
  : (failed += 1, console.error(`[FAIL] ${label}${detail ? ` — ${String(detail).slice(0, 300)}` : ""}`));
const parse = (text) => { try { return JSON.parse(text || "{}"); } catch { return {}; } };
const run = (script, argv, input) => spawnSync(process.execPath, ["--experimental-sqlite", script, ...argv], { encoding: "utf8", timeout: 60000, input });
const state = (argv, input) => run(join(REPO, "current-state.js"), [...argv, "--root", ROOT], input);
const cli = (argv) => run(join(REPO, "memory-cli.js"), [...argv, "--root", ROOT]);
const legacy = (nextActions) => JSON.stringify({
  schemaVersion: 1, revision: 4, updatedAt: new Date().toISOString(), updatedBy: "p4", source: "test",
  status: "active", objective: "LEGACY_OBJECTIVE", summary: "",
  completed: [], nextActions, blockers: [], decisions: [], workingFiles: [], verification: [],
});

try {
  mkdirSync(join(ROOT, "memories"), { recursive: true });
  mkdirSync(join(ROOT, "daily"), { recursive: true });
  writeFileSync(join(ROOT, "reply-policy.json"), JSON.stringify({ schemaVersion: 1, revision: 1, opening: "先结论", rules: ["规则一"], forbidden: ["禁用词"] }), "utf8");
  writeFileSync(join(ROOT, "current-state.json"), legacy(["LEGACY_TASK"]), "utf8");
  ok("旧单文件已就位", existsSync(join(ROOT, "current-state.json")));

  const regA = cli(["project", "register", "--id", "alpha", "--name", "甲项目", "--root-path", join(SB, "alpha")]);
  const regB = cli(["project", "register", "--id", "beta", "--name", "乙项目", "--root-path", join(SB, "beta")]);
  ok("两个项目已登记", parse(regA.stdout).ok === true && parse(regB.stdout).ok === true, regA.stdout + regB.stdout);

  // P4-4：登记项目后，未绑定写入必须被拒绝。
  const unboundWrite = state(["update", "--expected-revision", "4"], JSON.stringify({ nextActions: ["ORPHAN_TASK"] }));
  ok("有项目登记后，无主写入被拒绝", /PROJECT_REQUIRED/.test(unboundWrite.stdout || ""), unboundWrite.stdout || unboundWrite.stderr);
  ok("无主写入没有改动旧文件", parse(readFileSync(join(ROOT, "current-state.json"), "utf8")).nextActions[0] === "LEGACY_TASK");

  // P4-2：迁移到 alpha。
  const migrate = cli(["project", "migrate", "--id", "alpha"]);
  const migrated = parse(migrate.stdout);
  ok("迁移成功", migrated.ok === true, migrate.stdout || migrate.stderr);
  ok("迁移留下备份", Boolean(migrated.backup) && existsSync(migrated.backup), String(migrated.backup));
  ok("旧单文件已移除（不留双真源）", !existsSync(join(ROOT, "current-state.json")));
  const alphaFile = join(ROOT, "projects", "alpha.json");
  const alphaRaw = parse(readFileSync(alphaFile, "utf8"));
  ok("项目文件含状态与来源", alphaRaw.state?.revision === 4 && alphaRaw.migration?.from === "current-state.json", JSON.stringify(alphaRaw.migration));

  // 读写按项目隔离。
  const writeA = state(["update", "--project", "alpha", "--expected-revision", "4", "--actor", "p4"], JSON.stringify({ nextActions: ["ALPHA_TASK"] }));
  ok("alpha 写入成功", parse(writeA.stdout).updated === true, writeA.stdout || writeA.stderr);
  // 第二次更新：历史版本的 present 曾会落盘，这里固定住。
  const writeA2 = state(["update", "--project", "alpha", "--expected-revision", "5", "--actor", "p4"], JSON.stringify({ summary: "第二次" }));
  ok("alpha 第二次更新成功", parse(writeA2.stdout).updated === true, writeA2.stdout || writeA2.stderr);

  const writeB = state(["update", "--project", "beta", "--expected-revision", "0", "--actor", "p4"], JSON.stringify({ nextActions: ["BETA_TASK"] }));
  ok("beta 首次写入成功", parse(writeB.stdout).updated === true, writeB.stdout || writeB.stderr);
  const readA = parse(state(["show", "--project", "alpha"]).stdout);
  const readB = parse(state(["show", "--project", "beta"]).stdout);
  ok("alpha 只看到自己的待办", readA.nextActions?.includes("ALPHA_TASK") && !readA.nextActions?.includes("BETA_TASK"), JSON.stringify(readA.nextActions));
  ok("beta 只看到自己的待办", readB.nextActions?.includes("BETA_TASK") && !readB.nextActions?.includes("ALPHA_TASK"), JSON.stringify(readB.nextActions));
  const tsDir = join(ROOT, "state-timestamps");
  const alphaPersisted = parse(readFileSync(alphaFile, "utf8"));
  ok("状态文件不含内部 present 字段", alphaPersisted.state && !("present" in alphaPersisted.state), JSON.stringify(Object.keys(alphaPersisted.state || {})));
  ok("show 输出不含 present", !("present" in parse(state(["show", "--project", "alpha"]).stdout)));
  const badId = state(["show", "--project", "BAD"]);
  ok("非法项目 id 返回 JSON 而非堆栈", badId.status === 1 && parse(badId.stdout).code === "PROJECT_ID_INVALID" && !/^s+at /m.test(badId.stderr || ""), (badId.stdout || "") + (badId.stderr || "").slice(0, 120));

  ok("时间戳也按项目分开", existsSync(join(tsDir, "alpha.json")), existsSync(tsDir) ? readdirSync(tsDir).join(",") : "missing");

  // 未绑定读取不得看到项目状态。
  const unboundRead = parse(state(["show"]).stdout);
  ok("未绑定读取为空状态", unboundRead.revision === 0, JSON.stringify(unboundRead).slice(0, 160));

  // 注入侧也走项目状态。
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n<!-- snapshot-end -->\n", "utf8");
  const injectA = run(join(REPO, "inject.js"), ["--root", ROOT, "--hint", "x", "--bm25-only", "--project", "alpha"]);
  ok("inject 读到项目状态", /ALPHA_TASK/.test(injectA.stdout || "") && !/BETA_TASK/.test(injectA.stdout || ""), (injectA.stdout || "").slice(0, 300));

  // P4-3：回退还原旧文件并移除项目文件。
  const rollback = cli(["project", "rollback", "--id", "alpha"]);
  ok("回退成功", parse(rollback.stdout).ok === true, rollback.stdout || rollback.stderr);
  ok("回退恢复旧单文件", existsSync(join(ROOT, "current-state.json")));
  ok("回退后旧内容一致", existsSync(join(ROOT, "current-state.json")) && parse(readFileSync(join(ROOT, "current-state.json"), "utf8")).nextActions[0] === "LEGACY_TASK");
  ok("回退移除项目状态（保留登记）", existsSync(alphaFile) && !parse(readFileSync(alphaFile, "utf8")).state);

  // 可重跑：再次迁移仍然成功。
  const again = cli(["project", "migrate", "--id", "alpha"]);
  ok("迁移可重跑", parse(again.stdout).ok === true, again.stdout || again.stderr);

  // P4-5：四处数据清单必须收录 projects。
  for (const [file, needle] of [
    ["cp-sync.cjs", "'projects'"], ["doctor.cjs", "'projects'"],
    ["scripts/packaging/install-bundle.cjs", "'projects'"], ["memory-migrate.js", "\"projects\""],
  ]) {
    ok(`${file} 收录 projects`, readFileSync(join(REPO, file), "utf8").includes(needle), needle);
  }
  const packer = readFileSync(join(REPO, "scripts/packaging/check-plugin.cjs"), "utf8");
  ok("插件包禁入清单包含项目状态目录", /FORBIDDEN_INSTANCE_PATH/.test(packer) && /projects|state-timestamps/.test(packer));
} finally {
  rmSync(SB, { recursive: true, force: true });
}

console.log(`\nrelay-state-shard-test: ${passed} passed / ${failed} failed`);
if (failed) process.exitCode = 1; else console.log("relay-state-shard-test: all passed");