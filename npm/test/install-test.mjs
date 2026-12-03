// npm/test/install-test.mjs — 发布入口 + 标准安装器接入验收
// 覆盖：写入、探针 17 工具、幂等、状态、移除、未知宿主、非实例拒绝。
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const HERE = import.meta.dirname;
const CLI = join(HERE, "..", "cli.cjs");
const STUB = join(HERE, "fixtures", "stub-mcp.cjs");
const root = mkdtempSync(join(tmpdir(), "cp-install-root-"));
const work = mkdtempSync(join(tmpdir(), "cp-install-work-"));
let passed = 0;
const failures = [];

function ok(name, cond, detail = "") {
  if (cond) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failures.push(name); console.log(`  ✗ ${name}${detail ? " — " + detail : ""}`); }
}
function run(args, env = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: work, timeout: 60000, env: { ...process.env, ...env } });
  let json = null;
  try { json = JSON.parse((result.stdout || "").trim()); } catch {}
  return { status: result.status, json, out: (result.stdout || "") + (result.stderr || "") };
}

mkdirSync(join(root, "resources", "mcp-server"), { recursive: true });
copyFileSync(STUB, join(root, "resources", "mcp-server", "index.js"));
writeFileSync(join(root, "events.db"), "");
// 已有其他服务器：安装器只能合并自己的键，不能覆盖别人的配置。
writeFileSync(join(work, ".mcp.json"), JSON.stringify({ mcpServers: { other: { command: "other", args: [] } } }, null, 2) + "\n");

console.log("[1] 安装 + 探针");
const installed = run(["install", "--root", root, "--agent", "claude-code", "--local", "--cwd", work, "--json"]);
ok("install 退出 0", installed.status === 0, installed.out.slice(0, 300));
ok("返回 ok=true", installed.json?.ok === true, JSON.stringify(installed.json).slice(0, 300));
ok("探针 17 工具", installed.json?.probe?.tools === 17, String(installed.json?.probe?.tools));
ok("报告首次变更", installed.json?.agents?.[0]?.changed === true, JSON.stringify(installed.json?.agents));
const configPath = join(work, ".mcp.json");
ok("写入 .mcp.json", existsSync(configPath), configPath);
const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, "utf8")) : null;
ok("配置含 cosmic-phantom", Boolean(config?.mcpServers?.["cosmic-phantom"]));
ok("配置带 root 参数", (config?.mcpServers?.["cosmic-phantom"]?.args || []).includes(root.replace(/\\/g, "/")));
ok("保留已有其他服务器", Boolean(config?.mcpServers?.other));
ok("写入前已备份", Boolean(installed.json?.agents?.[0]?.backup) && existsSync(installed.json.agents[0].backup), String(installed.json?.agents?.[0]?.backup));

console.log("[2] 幂等");
const again = run(["install", "--root", root, "--agent", "claude-code", "--local", "--cwd", work, "--json"]);
ok("重复安装退出 0", again.status === 0);
ok("报告 changed=false", again.json?.agents?.[0]?.changed === false, JSON.stringify(again.json?.agents));

console.log("[3] status / remove");
const status = run(["status", "--root", root, "--agent", "claude-code", "--local", "--cwd", work, "--json"]);
ok("status 已安装", status.status === 0 && status.json?.agents?.[0]?.installed === true, JSON.stringify(status.json));
const removed = run(["remove", "--root", root, "--agent", "claude-code", "--local", "--cwd", work, "--json"]);
ok("remove 成功", removed.status === 0 && removed.json?.agents?.[0]?.removed === true, JSON.stringify(removed.json));
const after = run(["status", "--root", root, "--agent", "claude-code", "--local", "--cwd", work, "--json"]);
ok("移除后 status 未安装", after.status === 1 && after.json?.agents?.[0]?.installed === false, JSON.stringify(after.json));
const afterConfig = JSON.parse(readFileSync(configPath, "utf8"));
ok("移除后保留其他服务器", Boolean(afterConfig?.mcpServers?.other));

console.log("[2b] 多宿主矩阵（同一命令写两份配置）");
const multiWork = mkdtempSync(join(tmpdir(), "cp-install-multi-"));
const multi = run(["install", "--root", root, "--agent", "claude-code", "--agent", "cursor", "--local", "--cwd", multiWork, "--json"]);
ok("多宿主 install 退出 0", multi.status === 0, JSON.stringify(multi.json).slice(0, 300));
ok("claude-code 配置存在", existsSync(join(multiWork, ".mcp.json")));
ok("cursor 配置存在", existsSync(join(multiWork, ".cursor", "mcp.json")), "cursor 本地配置缺失");
const multiRemove = run(["remove", "--root", root, "--agent", "claude-code", "--agent", "cursor", "--local", "--cwd", multiWork, "--json"]);
ok("多宿主 remove 成功", multiRemove.status === 0, JSON.stringify(multiRemove.json).slice(0, 200));
rmSync(multiWork, { recursive: true, force: true });

console.log("[3b] dry-run 不落盘");
const dryWork = mkdtempSync(join(tmpdir(), "cp-install-dry-"));
const dry = run(["install", "--root", root, "--agent", "claude-code", "--local", "--cwd", dryWork, "--dry-run", "--json"]);
ok("dry-run 退出 0", dry.status === 0 && dry.json?.dryRun === true, JSON.stringify(dry.json).slice(0, 200));
ok("dry-run 不写配置", !existsSync(join(dryWork, ".mcp.json")));
rmSync(dryWork, { recursive: true, force: true });

console.log("[3c] 启动校验失败必须报错");
const bad = run(["verify", "--root", root, "--json"], { STUB_TOOLS: "one" });
ok("缺工具时退出 5", bad.status === 5, `${bad.status} ${bad.out.slice(0, 160)}`);
ok("缺工具时 probe.ok=false", bad.json?.probe?.ok === false, JSON.stringify(bad.json?.probe));

console.log("[4] 拒绝错误输入");
const unknown = run(["install", "--root", root, "--agent", "nope", "--local", "--cwd", work, "--json"]);
ok("未知宿主退出 2", unknown.status === 2 && unknown.json?.code === "UNKNOWN_AGENT", JSON.stringify(unknown.json).slice(0, 200));
const notInstance = run(["install", "--root", work, "--agent", "claude-code", "--local", "--cwd", work, "--json"]);
ok("非实例退出 2", notInstance.status === 2 && notInstance.json?.code === "NOT_AN_INSTANCE", JSON.stringify(notInstance.json).slice(0, 200));

rmSync(root, { recursive: true, force: true });
rmSync(work, { recursive: true, force: true });
console.log(failures.length ? `\nFAIL — ${failures.length} 项未通过` : `\nPASS — ${passed} 项通过`);
process.exit(failures.length ? 1 : 0);