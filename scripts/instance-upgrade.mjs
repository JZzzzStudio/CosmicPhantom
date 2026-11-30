#!/usr/bin/env node
/**
 * instance-upgrade.mjs — 实例引擎升级与回退（P0-06）
 *
 * 只替换引擎文件，不碰实例数据（memories、domains、candidates、daily、distilled、
 * pro、work、.context、events.db）。每次升级先备份被替换的文件和数据哈希，
 * 回退按清单恢复；升级新增的文件只有在内容仍等于升级结果时才删除。
 *
 * 用法：
 *   node scripts/instance-upgrade.mjs plan --root <instance> --from <engine-root>
 *   node scripts/instance-upgrade.mjs backup --root <instance> --from <engine-root>
 *   node scripts/instance-upgrade.mjs apply --root <instance> --from <engine-root> [--backup <dir>]
 *   node scripts/instance-upgrade.mjs rollback --root <instance> --backup <dir>
 *   node scripts/instance-upgrade.mjs verify --root <instance>
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, copyFileSync, rmSync } from "node:fs";
import { join, dirname, relative, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DATA_PATHS = [
  "memories", "domains", "candidates", "daily", "distilled", "pro", "work", ".context", "backup", "views",
  "events.db", "current-state.json", "sources.json", "memory-index.db", "links.json", "event-index.json",
];
const EXCLUDED_ENGINE_FILES = new Set(["package.json", "package-lock.json"]);

function walk(dir, base, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      walk(full, base, acc);
    } else {
      const rel = relative(base, full).split(sep).join("/");
      if (!EXCLUDED_ENGINE_FILES.has(rel)) acc.push(rel);
    }
  }
  return acc;
}

function sha(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function engineFiles(from) {
  if (!existsSync(from)) throw new Error("引擎目录不存在: " + from);
  return walk(from, from).sort();
}

function compare(root, from) {
  const rows = [];
  for (const rel of engineFiles(from)) {
    const src = join(from, rel);
    const dst = join(root, rel);
    const after = sha(src);
    if (!existsSync(dst)) {
      rows.push({ file: rel, state: "missing", after });
      continue;
    }
    const before = sha(dst);
    rows.push({ file: rel, state: before === after ? "same" : "different", before, after });
  }
  return {
    root: resolve(root),
    from: resolve(from),
    total: rows.length,
    same: rows.filter((r) => r.state === "same").length,
    different: rows.filter((r) => r.state === "different").length,
    missing: rows.filter((r) => r.state === "missing").length,
    rows: rows.filter((r) => r.state !== "same"),
  };
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function backup(root, from) {
  const plan = compare(root, from);
  const dir = join(root, "backup", "upgrade-" + stamp());
  mkdirSync(join(dir, "files"), { recursive: true });
  for (const row of plan.rows) {
    if (row.state !== "different") continue;
    const dst = join(dir, "files", row.file);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(join(root, row.file), dst);
  }
  const dataHashes = {};
  for (const rel of DATA_PATHS) {
    const full = join(root, rel);
    if (!existsSync(full)) continue;
    const stat = statSync(full);
    if (stat.isFile()) dataHashes[rel] = { kind: "file", sha256: sha(full), bytes: stat.size };
    else dataHashes[rel] = { kind: "directory", entries: readdirSync(full).length };
  }
  const manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    root: resolve(root),
    from: resolve(from),
    engine: plan,
    dataHashes,
  };
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return { ok: true, backup: dir, plan, dataHashes };
}

function apply(root, from, backupDir = null) {
  const plan = compare(root, from);
  const dir = backupDir || join(root, "backup", "upgrade-" + stamp());
  if (!backupDir) {
    mkdirSync(join(dir, "files"), { recursive: true });
    for (const row of plan.rows) {
      if (row.state !== "different") continue;
      const dst = join(dir, "files", row.file);
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(join(root, row.file), dst);
    }
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({
      version: 1, createdAt: new Date().toISOString(), root: resolve(root), from: resolve(from), engine: plan,
    }, null, 2) + "\n", "utf8");
  }
  for (const row of plan.rows) {
    const src = join(from, row.file);
    const dst = join(root, row.file);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    if (sha(dst) !== row.after) throw new Error("复制后哈希不一致: " + row.file);
  }
  writeFileSync(join(dir, "applied.json"), JSON.stringify({
    appliedAt: new Date().toISOString(), from: resolve(from), replaced: plan.different, added: plan.missing,
  }, null, 2) + "\n", "utf8");
  return { ok: true, backup: dir, replaced: plan.different, added: plan.missing, rows: plan.rows };
}

function rollback(root, backupDir) {
  const manifestPath = join(backupDir, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error("备份清单不存在: " + manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const restored = [];
  const removed = [];
  for (const row of manifest.engine.rows) {
    const dst = join(root, row.file);
    if (row.state === "different") {
      const src = join(backupDir, "files", row.file);
      if (!existsSync(src)) throw new Error("备份文件缺失: " + row.file);
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(src, dst);
      if (sha(dst) !== row.before) throw new Error("回退后哈希不一致: " + row.file);
      restored.push(row.file);
    } else if (row.state === "missing") {
      if (existsSync(dst) && sha(dst) === row.after) {
        rmSync(dst, { force: true });
        removed.push(row.file);
      }
    }
  }
  return { ok: true, restored: restored.length, removed: removed.length, files: restored, addedFiles: removed };
}

function verify(root) {
  const cli = join(root, "memory-cli.js");
  if (!existsSync(cli)) throw new Error("实例缺少 memory-cli.js");
  const run = (args) => {
    const r = spawnSync(process.execPath, ["--experimental-sqlite", cli, ...args, "--root", root], { encoding: "utf8", timeout: 120000 });
    let data = null;
    try { data = JSON.parse(r.stdout); } catch {}
    return { status: r.status, data, stderr: (r.stderr || "").trim().slice(0, 500) };
  };
  return { status: run(["domains", "status"]), verify: run(["verify"]) };
}

function parseArgs() {
  const args = process.argv.slice(2);
  const command = args[0];
  const get = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  return { command, root: get("--root"), from: get("--from"), backup: get("--backup") };
}

const { command, root, from, backup: backupDir } = parseArgs();
if (!command || !root) {
  process.stderr.write("用法: instance-upgrade.mjs plan|backup|apply|rollback|verify --root <instance> [--from <engine>] [--backup <dir>]\n");
  process.exit(2);
}
try {
  let result;
  if (command === "plan") result = compare(root, from);
  else if (command === "backup") result = backup(root, from);
  else if (command === "apply") result = apply(root, from, backupDir);
  else if (command === "rollback") result = rollback(root, backupDir);
  else if (command === "verify") result = verify(root);
  else throw new Error("未知命令: " + command);
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} catch (error) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(error.message || error) }, null, 2) + "\n");
  process.exitCode = 2;
}
