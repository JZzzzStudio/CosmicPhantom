#!/usr/bin/env node
/**
 * cosmic-phantom — MCP 注册安装器（发布入口）
 *
 * 为什么单独做一层：
 *   MCP 标准只定义协议，不定义“配置写到哪个文件、宿主何时加载”。
 *   这一段交给标准安装器 add-mcp（维护 25 个宿主的路径/格式/转换），
 *   CP 只负责：确认实例、给出启动命令、写后实拉校验、幂等与回滚。
 *
 * 用法：
 *   cosmic-phantom install --root <实例目录> --agent <id> [--local|--global]
 *   cosmic-phantom install --root <实例目录> --all
 *   cosmic-phantom status  --root <实例目录> --agent <id>
 *   cosmic-phantom remove  --root <实例目录> --agent <id>
 *   cosmic-phantom verify  --root <实例目录>
 *
 * 退出码：0 成功；2 参数/实例错误；3 add-mcp 缺失；4 写入失败；5 启动校验失败。
 */
"use strict";

const { parseArgs } = require("node:util");
const { copyFileSync, existsSync, readFileSync, rmSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { homedir } = require("node:os");
const { join, resolve } = require("node:path");

const SERVER_NAME = "cosmic-phantom";
let JSON_OUT = false;
const REQUIRED_TOOLS = [
  "get_current_state",
  "recall_memory",
  "store_memory",
  "list_candidates",
  "preview_candidate_confirmation",
  "confirm_candidates",
];

function fail(code, message, extra = {}) {
  const payload = { ok: false, code, error: message, ...extra };
  if (JSON_OUT) process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
  else process.stderr.write(`❌ ${message}\n`);
  process.exit(exitCodeFor(code));
}

function exitCodeFor(code) {
  if (code === "ADD_MCP_MISSING") return 3;
  if (code === "WRITE_FAILED") return 4;
  if (code === "PROBE_FAILED") return 5;
  return 2;
}

function sha(text) {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function backupConfig(path) {
  if (!path || !existsSync(path)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = `${path}.bak-${stamp}`;
  try { copyFileSync(path, target); return target; } catch { return null; }
}

function fileHash(path) {
  try {
    return sha(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

async function loadAddMcp() {
  try {
    return await import("add-mcp");
  } catch (error) {
    fail(
      "ADD_MCP_MISSING",
      "缺少标准安装器 add-mcp。请在安装本包时一并安装依赖（npm install），或改用 cosmic-phantom verify 只做启动校验。",
      { detail: String(error.message || error) }
    );
  }
}

function resolveRoot(value) {
  const root = resolve(value || join(homedir(), ".cosmic-phantom"));
  const entry = join(root, "resources", "mcp-server", "index.js");
  if (!existsSync(entry)) {
    fail("NOT_AN_INSTANCE", `目标不是 CP 实例（找不到 ${entry}）。请先克隆/升级实例，再运行 install。`, { root });
  }
  const markers = ["events.db", "current-state.json", "domains", "memories"].filter((name) => existsSync(join(root, name)));
  if (!markers.length) {
    fail("NOT_AN_INSTANCE", `目标缺少实例标记（events.db / current-state.json / domains / memories）。拒绝把引擎仓库注册成记忆实例。`, { root });
  }
  return root;
}

function serverConfig(root) {
  const portable = [join(root, "tools", "node", "node.exe"), join(root, "tools", "node.exe")].find((path) => existsSync(path));
  const command = portable ? portable.replace(/\\/g, "/") : process.execPath.replace(/\\/g, "/");
  return {
    type: "stdio",
    command,
    args: [
      "--experimental-sqlite",
      join(root, "resources", "mcp-server", "index.js").replace(/\\/g, "/"),
      "--root",
      root.replace(/\\/g, "/"),
    ],
    env: { CP_ROOT: root.replace(/\\/g, "/") },
  };
}

function probeServer(config, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const child = spawn(config.command, config.args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...(config.env || {}) },
      windowsHide: true,
    });
    let buffer = "";
    let settled = false;
    let stderr = "";
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill(); } catch {}
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, error: `启动校验超时（${timeoutMs}ms）`, stderr }), timeoutMs);
    child.on("error", (error) => finish({ ok: false, error: String(error.message || error) }));
    child.stderr.on("data", (chunk) => { stderr += String(chunk); if (stderr.length > 4000) stderr = stderr.slice(-4000); });
    child.stdout.on("data", (chunk) => {
      buffer += String(chunk);
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id === 1) {
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n");
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
        }
        if (message.id === 2) {
          const names = (message.result?.tools || []).map((tool) => tool.name);
          const missing = REQUIRED_TOOLS.filter((name) => !names.includes(name));
          finish({ ok: missing.length === 0, tools: names.length, missing, names, stderr });
        }
      }
    });
    child.stdin.write(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "cosmic-phantom-installer", version: "1" } },
    }) + "\n");
  });
}

async function selectAgents(addMcp, opts) {
  const detected = opts.local
    ? addMcp.detectProjectAgents(opts.cwd)
    : await addMcp.detectGlobalAgents();
  if (opts.all) {
    if (!detected.length) fail("NO_AGENT", "未检测到可安装的宿主；请用 --agent 显式指定。", { detected });
    return detected;
  }
  if (opts.agent && opts.agent.length) {
    const unknown = opts.agent.filter((name) => !addMcp.agents[name]);
    if (unknown.length) fail("UNKNOWN_AGENT", `不支持的宿主：${unknown.join(", ")}`, { supported: addMcp.getAgentTypes() });
    return [...new Set(opts.agent)];
  }
  if (detected.length === 1) return detected;
  fail(
    "AGENT_REQUIRED",
    detected.length
      ? `检测到多个宿主：${detected.join(", ")}。请用 --agent 指定，或用 --all。`
      : "未检测到宿主。请用 --agent 指定。",
    { detected, supported: addMcp.getAgentTypes() }
  );
}

function printHuman(result) {
  for (const row of result.agents || []) {
    console.log(`${row.success ? "✅" : "❌"} ${row.agent} → ${row.path}${row.changed === false ? "（已是最新）" : ""}`);
    if (row.error) console.log(`   ${row.error}`);
  }
  if (result.probe) {
    console.log(`${result.probe.ok ? "✅" : "❌"} 启动校验：${result.probe.tools ?? 0} 个工具${result.probe.missing?.length ? "，缺少 " + result.probe.missing.join(", ") : ""}`);
    if (!result.probe.ok && result.probe.stderr) console.log(result.probe.stderr.split("\n").slice(-3).join("\n"));
  }
  if (result.restartRequired) {
    console.log("⚠️ 必须彻底退出宿主并重新启动；已存在的会话不会热加载 MCP。新会话再验证工具列表。");
  }
}

(async () => {
  const parsed = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: "string" },
      agent: { type: "string", multiple: true },
      local: { type: "boolean" },
      global: { type: "boolean" },
      all: { type: "boolean" },
      cwd: { type: "string" },
      "dry-run": { type: "boolean" },
      json: { type: "boolean" },
      remove: { type: "boolean" },
      verify: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const opts = parsed.values;
  const command = parsed.positionals[0] || "install";
  global.JSON_OUT = opts.json === true;
  JSON_OUT = opts.json === true;

  if (opts.help || command === "help") {
    console.log(`cosmic-phantom install|status|remove|verify --root <实例目录> [--agent <id>] [--all] [--local|--global] [--cwd <目录>] [--dry-run] [--json]`);
    return;
  }
  if (opts.local && opts.global) fail("INVALID_ARGS", "--local 与 --global 不能同时使用。");
  const local = opts.local === true;
  const cwd = resolve(opts.cwd || process.cwd());
  const root = resolveRoot(opts.root);
  const config = serverConfig(root);

  if (command === "verify") {
    const probe = await probeServer(config);
    const result = { ok: probe.ok, root, config, probe };
    if (JSON_OUT) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    else printHuman(result);
    process.exit(probe.ok ? 0 : 5);
  }

  const addMcp = await loadAddMcp();
  const agents = await selectAgents(addMcp, { ...opts, local, cwd });

  if (command === "status") {
    let all = [];
    try {
      all = await addMcp.listInstalledServers({ global: !local, cwd, agents });
    } catch (error) {
      fail("STATUS_FAILED", String(error.message || error));
    }
    const rows = agents.map((agent) => {
      const entry = all.find((item) => item.agentType === agent);
      const hit = (entry?.servers || []).find((item) => item.serverName === SERVER_NAME);
      return { agent, installed: Boolean(hit), path: hit?.configPath || entry?.configPath || null, error: entry?.error };
    });
    const result = { ok: rows.every((row) => row.installed), root, scope: local ? "local" : "global", agents: rows };
    if (JSON_OUT) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    else rows.forEach((row) => console.log(`${row.installed ? "✅" : "—"} ${row.agent}${row.path ? " → " + row.path : ""}`));
    process.exit(result.ok ? 0 : 1);
  }

  if (command === "remove") {
    const rows = [];
    for (const agent of agents) {
      try {
        const existing = await addMcp.listInstalledServers({ global: !local, cwd, agents: [agent] });
        const entry = existing.find((item) => item.agentType === agent);
        const configPath = entry?.servers?.find((item) => item.serverName === SERVER_NAME)?.configPath || entry?.configPath || null;
        const backup = backupConfig(configPath);
        const result = addMcp.removeServer(agent, SERVER_NAME, { local, cwd });
        rows.push({ agent, ...result, backup });
      } catch (error) {
        rows.push({ agent, success: false, error: String(error.message || error) });
      }
    }
    const ok = rows.every((row) => row.success);
    const result = { ok, root, scope: local ? "local" : "global", agents: rows };
    if (JSON_OUT) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    else rows.forEach((row) => console.log(`${row.success ? "✅" : "❌"} ${row.agent}${row.removed ? " 已移除" : " 未安装"}${row.error ? "：" + row.error : ""}`));
    process.exit(ok ? 0 : 4);
  }

  if (command !== "install") fail("UNKNOWN_COMMAND", `未知命令：${command}`, { usage: "install|status|remove|verify" });

  if (opts["dry-run"]) {
    const result = { ok: true, dryRun: true, root, scope: local ? "local" : "global", cwd, config, agents };
    if (JSON_OUT) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    else {
      console.log(`将注册到：${agents.join(", ")}（${local ? "项目级" : "用户级"}）`);
      console.log(`启动命令：${config.command} ${config.args.join(" ")}`);
    }
    return;
  }

  const rows = [];
  let restartRequired = false;
  for (const agent of agents) {
    let configPath = null;
    let before = null;
    try {
      const existing = await addMcp.listInstalledServers({ global: !local, cwd, agents: [agent] });
      const entry = existing.find((item) => item.agentType === agent);
      configPath = entry?.servers?.find((item) => item.serverName === SERVER_NAME)?.configPath || entry?.configPath || null;
      if (configPath) before = fileHash(configPath);
      const backup = backupConfig(configPath);
      const written = addMcp.upsertServer(agent, SERVER_NAME, config, { local, cwd });
      configPath = written.path || configPath;
      const after = configPath ? fileHash(configPath) : null;
      let confirmed = false;
      try {
        const check = await addMcp.listInstalledServers({ global: !local, cwd, agents: [agent] });
        const entry = check.find((item) => item.agentType === agent);
        confirmed = Boolean(entry?.servers?.some((item) => item.serverName === SERVER_NAME));
      } catch {}
      if (!confirmed) {
        try {
          if (backup) copyFileSync(backup, configPath);
          else rmSync(configPath, { force: true });
        } catch {}
        rows.push({ agent, success: false, path: configPath, changed: false, backup, error: "写入后未读回 cosmic-phantom，已回滚" });
        continue;
      }
      rows.push({
        agent,
        success: written.success !== false,
        path: configPath,
        changed: before !== after,
        backup,
        error: written.error,
      });
      if (written.success !== false) restartRequired = true;
    } catch (error) {
      rows.push({ agent, success: false, path: configPath, error: String(error.message || error) });
    }
  }

  const probe = await probeServer(config);
  if (!probe.ok) restartRequired = false;
  const result = {
    ok: probe.ok && rows.every((row) => row.success),
    root,
    scope: local ? "local" : "global",
    cwd,
    config,
    agents: rows,
    probe,
    restartRequired,
  };
  if (JSON_OUT) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  else printHuman(result);
  process.exit(result.ok ? 0 : probe.ok ? 4 : 5);
})().catch((error) => fail("UNEXPECTED", String(error?.stack || error)));