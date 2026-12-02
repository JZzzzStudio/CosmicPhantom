#!/usr/bin/env node
// relay-project-test.mjs — P3：项目身份只认显式来源，未绑定就明说，绝不猜。
// 判据：在 P2 提交（1370d53）上必须红；本版必须绿。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const REPO = join(import.meta.dirname, "..");
const SB = mkdtempSync(join(tmpdir(), "cp-relay-project-"));
const ROOT = join(SB, "instance");
const PROJECT_ROOT = join(SB, "code", "demo-project");
let passed = 0, failed = 0;
const ok = (label, cond, detail = "") => cond
  ? (passed += 1, console.log(`[PASS] ${label}`))
  : (failed += 1, console.error(`[FAIL] ${label}${detail ? ` — ${String(detail).slice(0, 300)}` : ""}`));

const parseJson = (text) => { try { return JSON.parse(text || "{}"); } catch { return {}; } };
const run = (script, argv, extraEnv = {}) => spawnSync(process.execPath,
  ["--experimental-sqlite", script, ...argv],
  { encoding: "utf8", timeout: 60000, env: { ...process.env, ...extraEnv } });
const cli = (argv, extraEnv = {}) => run(join(REPO, "memory-cli.js"), [...argv, "--root", ROOT], extraEnv);
const inject = (argv, extraEnv = {}) => run(join(REPO, "inject.js"), ["--root", ROOT, "--hint", "x", "--bm25-only", ...argv], extraEnv);

try {
  mkdirSync(join(ROOT, "memories"), { recursive: true });
  mkdirSync(join(ROOT, "daily"), { recursive: true });
  mkdirSync(PROJECT_ROOT, { recursive: true });
  writeFileSync(join(ROOT, "reply-policy.json"), JSON.stringify({ schemaVersion: 1, revision: 1, opening: "先结论", rules: ["规则一"], forbidden: ["禁用词"] }), "utf8");
  writeFileSync(join(ROOT, "current-state.json"), JSON.stringify({
    schemaVersion: 1, revision: 3, updatedAt: new Date().toISOString(), updatedBy: "p3", source: "test",
    status: "active", objective: "PROJECT_OBJECTIVE", summary: "",
    completed: [], nextActions: ["PROJECT_NEXT"], blockers: [], decisions: [], workingFiles: [], verification: [],
  }), "utf8");

  // P3-4：未绑定必须明说，且不创建项目目录。
  const unbound = inject([]);
  ok("未绑定时 inject 成功", unbound.status === 0, unbound.stderr);
  ok("未绑定时明确声明", /未绑定/.test(unbound.stdout || ""), (unbound.stdout || "").slice(0, 300));
  ok("未绑定不创建 projects 目录", !existsSync(join(ROOT, "projects")));

  // P3-2：登记项目。
  const register = cli(["project", "register", "--id", "demo", "--name", "演示项目", "--root-path", PROJECT_ROOT]);
  const regJson = parseJson(register.stdout);
  ok("登记成功", register.status === 0 && regJson.ok === true, register.stdout || register.stderr);
  ok("登记文件落在 projects/<id>.json", existsSync(join(ROOT, "projects", "demo.json")));
  const listed = parseJson(cli(["project", "list"]).stdout);
  ok("列表包含已登记项目", listed.projects?.some(p => p.id === "demo" && p.name === "演示项目"), JSON.stringify(listed));

  // P3-1/P3-5：显式传 id，注入带项目名。
  const bound = inject(["--project", "demo"]);
  ok("绑定项目后 inject 成功", bound.status === 0, bound.stderr);
  ok("注入出现项目名与 id", /演示项目 \(demo\)/.test(bound.stdout || ""), (bound.stdout || "").slice(0, 300));
  ok("绑定后不再显示未绑定", !/未绑定/.test(bound.stdout || ""), (bound.stdout || "").slice(0, 300));

  // 环境变量入口等价。
  const envBound = inject([], { CP_PROJECT_ID: "demo" });
  ok("环境变量也能绑定", /演示项目 \(demo\)/.test(envBound.stdout || ""), (envBound.stdout || "").slice(0, 300));

  // P3-3：未登记的 id 必须拒绝并列出可用项。
  const missing = inject(["--project", "nope"]);
  const missingJson = parseJson(missing.stdout);
  ok("未登记 id 被拒绝", missing.status === 1 && missingJson.code === "PROJECT_NOT_FOUND", missing.stdout || missing.stderr);
  ok("拒绝时列出可用项目", Array.isArray(missingJson.available) && missingJson.available.includes("demo"), JSON.stringify(missingJson));

  // 两个来源打架 → 拒绝。
  const conflict = inject(["--project", "demo"], { CP_PROJECT_ID: "other" });
  ok("来源冲突被拒绝", conflict.status === 1 && /PROJECT_CONFLICT/.test(conflict.stdout || ""), conflict.stdout || conflict.stderr);

  // 根不一致 → 拒绝。
  const mismatch = inject(["--project", "demo", "--project-root", join(SB, "elsewhere")]);
  ok("项目根不一致被拒绝", mismatch.status === 1 && /PROJECT_ROOT_MISMATCH/.test(mismatch.stdout || ""), mismatch.stdout || mismatch.stderr);

  // P3-7：cwd 指向项目根也不能被当成身份。
  const guess = spawnSync(process.execPath,
    [join(REPO, "inject.js"), "--root", ROOT, "--hint", "x", "--bm25-only"],
    { cwd: PROJECT_ROOT, encoding: "utf8", timeout: 60000, env: { ...process.env, CP_PROJECT_ID: "" } });
  ok("cwd 指向项目根仍视为未绑定", /未绑定/.test(guess.stdout || ""), (guess.stdout || "").slice(0, 200));

  // 快照与 recall 都带项目身份。
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n<!-- snapshot-end -->\n", "utf8");
  const snap = run(join(REPO, "update-snapshot.js"), ["--root", ROOT, "--project", "demo"]);
  ok("快照脚本成功", snap.status === 0, snap.stderr);
  ok("快照带项目名", /演示项目 \(demo\)/.test(readFileSync(join(ROOT, "AGENTS.md"), "utf8")), readFileSync(join(ROOT, "AGENTS.md"), "utf8").slice(0, 300));
  const recall = cli(["recall", "--project", "demo"]);
  ok("recall 带项目名", /演示项目 \(demo\)/.test(recall.stdout || ""), (recall.stdout || "").slice(0, 300));

  // MCP 开场说明也带项目身份；传错 id 时必须报错而不是静默降级。
  const mcp = (argv) => {
    const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "p3", version: "1" } } }) + "\n";
    const r = spawnSync(process.execPath, [join(REPO, "resources", "mcp-server", "index.js"), "--root", ROOT, ...argv], { input, encoding: "utf8", timeout: 60000 });
    const line = (r.stdout || "").trim().split(/\r?\n/).filter(Boolean)[0] || "{}";
    return JSON.parse(line)?.result?.instructions || "";
  };
  ok("MCP 开场带项目名", /演示项目 \(demo\)/.test(mcp(["--project", "demo"])), mcp(["--project", "demo"]).slice(0, 300));
  ok("MCP 传错 id 时明确报错", /PROJECT_NOT_FOUND/.test(mcp(["--project", "nope"])), mcp(["--project", "nope"]).slice(0, 300));

  // use 只说明前后，不改文件。
  const projectFile = join(ROOT, "projects", "demo.json");
  const before = existsSync(projectFile) ? readFileSync(projectFile, "utf8") : "";
  const use = cli(["project", "use", "--id", "demo"]);
  ok("use 返回切换说明", parseJson(use.stdout).to === "demo", use.stdout || use.stderr);
  ok("use 不改登记文件", existsSync(projectFile) && readFileSync(projectFile, "utf8") === before);
} finally {
  rmSync(SB, { recursive: true, force: true });
}

console.log(`\nrelay-project-test: ${passed} passed / ${failed} failed`);
if (failed) process.exitCode = 1; else console.log("relay-project-test: all passed");