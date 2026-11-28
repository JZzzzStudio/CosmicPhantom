#!/usr/bin/env node
/**
 * instance-auth-mcp-test.mjs — MCP 侧私有实例写入授权（P0-04）
 *
 * 证明三件事：公开实例行为不变；私有实例无票据时工具列表与写调用都只读；
 * 票据在进程内过期后，同一个 MCP 进程的下一次写调用会被拒绝。
 */
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const HERE = import.meta.dirname;
const MCP = join(HERE, "..", "resources", "mcp-server", "index.js");
const auth = await import(pathToFileURL(join(HERE, "..", "lib", "instance-auth.js")).href);
const TMP = mkdtempSync(join(tmpdir(), "cp-auth-mcp-"));
const REPO = "JZzzzStudio/cosmic-phantom";

let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
function freshInstance() {
  const dir = mkdtempSync(join(TMP, "inst-"));
  mkdirSync(join(dir, "memories"), { recursive: true });
  mkdirSync(join(dir, "candidates"), { recursive: true });
  return dir;
}
function writeGrant(root, { agent = "codex", expiresIn = 3600 } = {}) {
  mkdirSync(join(root, ".cp"), { recursive: true });
  const now = new Date();
  writeFileSync(join(root, ".cp", "auth-grant.json"), JSON.stringify({
    version: 1, kind: "instance-write", repo: REPO,
    github_user: { id: 312397815, login: "JZzzzStudio" },
    permissions: { push: true, admin: true },
    machine: auth.machineId(), agent,
    verified_at: now.toISOString(),
    expires_at: new Date(now.getTime() + expiresIn * 1000).toISOString(),
    nonce: "mcp-test",
  }, null, 2) + "\n");
}
function start(root) {
  const child = spawn(process.execPath, [MCP, "--root", root, "--agent", "codex"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on("line", (line) => {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    const waiter = pending.get(msg.id);
    if (waiter) { pending.delete(msg.id); waiter(msg); }
  });
  let nextId = 1;
  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("MCP 响应超时: " + method)); }, 8000);
      pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  return { request, close: () => child.kill() };
}
function toolNames(response) {
  return (response.result?.tools || []).map(t => t.name);
}
function callText(response) {
  return String(response.result?.content?.[0]?.text || "");
}
function isError(response) {
  return response.result?.isError === true;
}

try {
  console.log("\n[1] 公开实例：工具与写入不变");
  {
    const inst = freshInstance();
    const mcp = start(inst);
    await mcp.request("initialize", { protocolVersion: "2024-11-05" });
    const list = await mcp.request("tools/list", {});
    ok("tools/list 含 store_memory", toolNames(list).includes("store_memory"), toolNames(list).join(","));
    const call = await mcp.request("tools/call", { name: "store_memory", arguments: { content: "公开实例 MCP 候选", sourceRef: "mcp:public", confidence: 0.9 } });
    ok("公开实例 store_memory 成功", !isError(call) && /"added": true/.test(callText(call)), callText(call).slice(0, 160));
    mcp.close();
  }

  console.log("\n[2] 私有实例无票据：列表与写调用都只读");
  {
    const inst = freshInstance();
    auth.writePolicy(inst, { repo: REPO, owner: "312397815" });
    const mcp = start(inst);
    await mcp.request("initialize", { protocolVersion: "2024-11-05" });
    const list = await mcp.request("tools/list", {});
    ok("tools/list 不含 store_memory", !toolNames(list).includes("store_memory"), toolNames(list).join(","));
    ok("tools/list 仍含 recall_memory", toolNames(list).includes("recall_memory"));
    const call = await mcp.request("tools/call", { name: "store_memory", arguments: { content: "未授权 MCP 候选", sourceRef: "mcp:denied", confidence: 0.9 } });
    ok("store_memory 返回只读错误", isError(call) && /AUTH_REQUIRED/.test(callText(call)), callText(call).slice(0, 200));
    mcp.close();
  }

  console.log("\n[3] 私有实例 + 票据：可写，过期后同一进程立即拒绝");
  {
    const inst = freshInstance();
    auth.writePolicy(inst, { repo: REPO, owner: "312397815" });
    writeGrant(inst);
    const mcp = start(inst);
    await mcp.request("initialize", { protocolVersion: "2024-11-05" });
    const list = await mcp.request("tools/list", {});
    ok("tools/list 含 store_memory", toolNames(list).includes("store_memory"), toolNames(list).join(","));
    const first = await mcp.request("tools/call", { name: "store_memory", arguments: { content: "授权候选一", sourceRef: "mcp:granted-1", confidence: 0.9 } });
    ok("票据有效时写入成功", !isError(first) && /"added": true/.test(callText(first)), callText(first).slice(0, 160));

    const grantPath = join(inst, ".cp", "auth-grant.json");
    const grant = JSON.parse(readFileSync(grantPath, "utf8"));
    grant.expires_at = new Date(Date.now() - 1000).toISOString();
    writeFileSync(grantPath, JSON.stringify(grant, null, 2) + "\n");

    const second = await mcp.request("tools/call", { name: "store_memory", arguments: { content: "过期后候选", sourceRef: "mcp:expired", confidence: 0.9 } });
    ok("同一进程票据过期后立即拒绝", isError(second) && /AUTH_EXPIRED/.test(callText(second)), callText(second).slice(0, 200));
    const listAfter = await mcp.request("tools/list", {});
    ok("过期后 tools/list 也不含 store_memory", !toolNames(listAfter).includes("store_memory"));
    mcp.close();
  }
} finally {
  rmSync(TMP, { recursive: true, force: true });
}

console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const f of failures) console.log("  - " + f);
  process.exitCode = 1;
}
