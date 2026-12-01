#!/usr/bin/env node
/**
 * plugin-unplug-flow-test.mjs — 独立插件拔插的真实用户流程（P1-11，2026-12-01）
 *
 * 台账验收：按「空目录配置来源 → 启用 → 禁用 → 卸载代码 → 重装挂回同一实例」的顺序复跑，
 *   并把**选中的入口、配置取消／回滚、数据保留、domains/ 清点**写进断言。
 *
 * 为什么另立一份而不是改 plugin-p0-test：后者已覆盖包边界与事务恢复，且它的生命周期段
 *   只种了 events.db + memories/keep.md，**从未种 domains/**。三域迁移后 275/276 张卡住在
 *   domains/，拔插契约若不清点它，等于没验到真源。本测试专跑有序全流程 + 逐字清点。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const HERE = import.meta.dirname;
const REPO = join(HERE, "..");
const NODE = process.execPath;
const LAUNCHER = join(REPO, "plugin", "launcher.cjs");
const SB = mkdtempSync(join(tmpdir(), "cp-unplug-flow-"));
const INSTANCE = join(SB, "instance");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
const run = (args, extra = {}) => spawnSync(NODE, [LAUNCHER, ...args], { cwd: REPO, encoding: "utf8", timeout: 120000, env: { ...process.env, ...extra } });
const lastJson = (r) => {
  const text = (r.stdout || "").trim();
  for (let i = text.lastIndexOf("{"); i >= 0; i = text.lastIndexOf("{", i - 1)) { try { return JSON.parse(text.slice(i)); } catch {} }
  return { parseError: text.slice(-300), stderr: String(r.stderr || "").slice(-300), status: r.status };
};
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

/** domains/ 逐字清点：每个域下每张卡的相对路径 + 内容 sha256，排序后序列化。 */
function domainInventory(root) {
  const base = join(root, "domains");
  if (!existsSync(base)) return {};
  const out = {};
  for (const d of readdirSync(base).sort()) {
    const dir = join(base, d, "memories");
    if (!existsSync(dir)) continue;
    out[d] = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => [f, sha(join(dir, f))]);
  }
  return out;
}
const invJson = (root) => JSON.stringify(domainInventory(root));
function seedEntity(root, domain, id, content) {
  const p = join(root, "domains", domain, "memories", id + ".json");
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, JSON.stringify({
    schema_version: 1, entity_id: id, primary_domain: domain, domains: [domain], scope: "workspace",
    source: { kind: "manual" }, current_memory_id: id + "-v1",
    versions: [{ memory_id: id + "-v1", version: 1, state: "active", content, content_sha256: createHash("sha256").update(content).digest("hex") }],
    created_at: "2026-11-01T00:00:00.000Z", updated_at: "2026-11-01T00:00:00.000Z", audit: [],
  }, null, 2) + "\n", "utf8");
}

console.log("\n[1] 空目录：选中的入口 + 配置取消／回滚");
{
  ok("入口是独立启动器（不依赖任何宿主）", existsSync(LAUNCHER), LAUNCHER);
  ok("起点确为空目录", !existsSync(INSTANCE), INSTANCE);
  const dry = lastJson(run(["configure", "--instance", INSTANCE, "--adapter", "manual"]));
  ok("configure 默认 dry-run（取消＝不写）", dry.dryRun === true && !existsSync(join(INSTANCE, ".cp")), JSON.stringify(dry).slice(0, 160));

  // 非法配置必须被拒，且不得留下半份配置（回滚＝ prior 状态不被破坏）
  const bad = run(["configure", "--instance", INSTANCE, "--apply", "--adapter", "不存在的适配器"]);
  const badJson = lastJson(bad);
  ok("非法适配器被拒", bad.status !== 0 && badJson.ok === false, JSON.stringify(badJson).slice(0, 160));
  ok("被拒后没有写出配置文件", !existsSync(join(INSTANCE, ".cp", "instance-config.json")), "留下了半份配置");

  const source = join(SB, "source.jsonl");
  writeFileSync(source, JSON.stringify({ id: "line-1", type: "user", content: "拔插流程来源记录", ts: "2026-11-23T00:00:00Z" }) + "\n", "utf8");
  const cfg = lastJson(run(["configure", "--instance", INSTANCE, "--apply", "--non-interactive", "--adapter", "jsonl", "--source", source, "--source-instance", "unplug-flow", "--scope", "workspace", "--backfill", "none", "--retrieval", "bm25"]));
  ok("配置写入成功", cfg.ok === true && existsSync(join(INSTANCE, ".cp", "instance-config.json")), JSON.stringify(cfg).slice(0, 160));
  ok("选中的来源入口被记录（jsonl + 文件路径）",
    cfg.config?.adapters?.[0]?.id === "jsonl" && cfg.config.adapters[0].config.file === source, JSON.stringify(cfg.config?.adapters));
  ok("配置只写配置，不顺手造真源", !existsSync(join(INSTANCE, "events.db")) && !existsSync(join(INSTANCE, "domains")), "配置阶段越界写了数据");
}

console.log("\n[2] 启用 → 真实摄取建库 → 种入三域真源 → 记下清点基线");
const en = lastJson(run(["enable", "--instance", INSTANCE, "--yes"]));
ok("启用生效", en.state?.effectiveState === "enabled", JSON.stringify(en).slice(0, 160));
// events.db 必须由真实摄取建立（写占位字节会让后续 sync 打不开库，第一版就踩了）
const firstSync = lastJson(run(["sync", "--instance", INSTANCE]));
ok("首次摄取成功并建立真源库", firstSync.ok === true && existsSync(join(INSTANCE, "events.db")), JSON.stringify(firstSync).slice(0, 240));
seedEntity(INSTANCE, "project", "ent-proj", "拔插流程：项目域卡正文");
seedEntity(INSTANCE, "preference", "ent-pref", "拔插流程：偏好域卡正文");
seedEntity(INSTANCE, "knowledge", "ent-know", "拔插流程：知识域卡正文");
mkdirSync(join(INSTANCE, "memories"), { recursive: true });
writeFileSync(join(INSTANCE, "memories", "keep.md"), "keep", "utf8");
mkdirSync(join(INSTANCE, "candidates", "unclassified"), { recursive: true });
writeFileSync(join(INSTANCE, "candidates", "unclassified", "cand.json"), JSON.stringify({ candidate_id: "cand-1", state: "pending" }), "utf8");
const BASE_INV = invJson(INSTANCE);
const BASE_COUNT = Object.values(domainInventory(INSTANCE)).reduce((a, b) => a + b.length, 0);
ok("三域各 1 张卡（清点基线 3）", BASE_COUNT === 3, BASE_INV);
const instanceId = JSON.parse(readFileSync(join(INSTANCE, ".cp", "instance-config.json"), "utf8")).instanceId;
ok("实例身份已确立", typeof instanceId === "string" && instanceId.length > 0, String(instanceId));

console.log("\n[3] 禁用：停摄取，但 domains 逐字不动");
{
  const dry = lastJson(run(["disable", "--instance", INSTANCE]));
  ok("disable 默认 dry-run", dry.dryRun === true, JSON.stringify(dry).slice(0, 120));
  const dis = lastJson(run(["disable", "--instance", INSTANCE, "--yes"]));
  ok("禁用生效", dis.state?.effectiveState === "disabled", JSON.stringify(dis).slice(0, 160));
  ok("禁用后 domains 清点逐字不变", invJson(INSTANCE) === BASE_INV, `${BASE_INV} → ${invJson(INSTANCE)}`);
  ok("禁用后 events.db / memories / candidates 仍在",
    existsSync(join(INSTANCE, "events.db")) && existsSync(join(INSTANCE, "memories", "keep.md")) && existsSync(join(INSTANCE, "candidates", "unclassified", "cand.json")), "");
  const syncBlocked = lastJson(run(["sync", "--instance", INSTANCE]));
  ok("禁用后 sync 拒绝摄取", syncBlocked.code === "PLUGIN_DISABLED", JSON.stringify(syncBlocked).slice(0, 160));
}

console.log("\n[4] 卸载代码：保留承诺必须点名 domains，且实际逐字保留");
{
  const dry = lastJson(run(["uninstall", "--instance", INSTANCE]));
  ok("uninstall 默认 dry-run", dry.dryRun === true, JSON.stringify(dry).slice(0, 120));
  ok("保留承诺里点名 domains（迁移后真源在此）", Array.isArray(dry.preserve) && dry.preserve.includes("domains"), JSON.stringify(dry.preserve));
  ok("保留承诺同时点名候选与事件", dry.preserve.includes("candidates") && dry.preserve.includes("events.db"), JSON.stringify(dry.preserve));
  const un = lastJson(run(["uninstall", "--instance", INSTANCE, "--yes"]));
  ok("卸载标记生效", un.state?.effectiveState === "uninstalled", JSON.stringify(un).slice(0, 160));
  ok("卸载后 domains 清点逐字不变", invJson(INSTANCE) === BASE_INV, `${BASE_INV} → ${invJson(INSTANCE)}`);
  ok("卸载后 events.db / memories / candidates 仍在",
    existsSync(join(INSTANCE, "events.db")) && existsSync(join(INSTANCE, "memories", "keep.md")) && existsSync(join(INSTANCE, "candidates", "unclassified", "cand.json")), "");
  ok("卸载回执把 domains 列进 preserved", Array.isArray(un.preserved) && un.preserved.includes("domains"), JSON.stringify(un.preserved));
}

console.log("\n[5] 重装挂回同一实例：身份不变、真源不变、摄取恢复");
{
  const re = lastJson(run(["configure", "--instance", INSTANCE, "--apply", "--non-interactive", "--adapter", "jsonl", "--source", join(SB, "source.jsonl"), "--source-instance", "unplug-flow"]));
  ok("重配置成功", re.ok === true, JSON.stringify(re).slice(0, 160));
  ok("挂回的是同一实例（instanceId 不变）", re.config?.instanceId === instanceId, `${instanceId} → ${re.config?.instanceId}`);
  ok("重挂后 domains 清点逐字不变", invJson(INSTANCE) === BASE_INV, `${BASE_INV} → ${invJson(INSTANCE)}`);
  const reEn = lastJson(run(["enable", "--instance", INSTANCE, "--yes"]));
  ok("重新启用生效", reEn.state?.effectiveState === "enabled", JSON.stringify(reEn).slice(0, 160));
  const sync = lastJson(run(["sync", "--instance", INSTANCE]));
  ok("重挂后摄取恢复（同一来源幂等：0 新增 1 跳过）",
    sync.ok === true && sync.results?.[0]?.ok === true && sync.results[0].result?.logged === 0 && sync.results[0].result?.skipped === 1,
    JSON.stringify(sync).slice(0, 240));
  ok("摄取恢复后 domains 仍逐字不变（适配器不得直写活跃记忆）", invJson(INSTANCE) === BASE_INV, invJson(INSTANCE));
}

console.log("\n[6] 升级预检同样点名 domains，且不触碰实例数据");
{
  // 最小合法升级包：plugin.json（同 id、更高版本）+ checksums.json（逐文件 sha256）
  const pkg = join(SB, "upgrade-package");
  const manifest = JSON.parse(readFileSync(join(REPO, "plugin", "plugin.json"), "utf8"));
  const parts = String(manifest.version).split(".").map(Number);
  const higher = `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "plugin.json"), JSON.stringify({ ...manifest, version: higher }, null, 2), "utf8");
  writeFileSync(join(pkg, "engine-marker.txt"), "synthetic upgrade payload\n", "utf8");
  const files = {};
  for (const name of ["plugin.json", "engine-marker.txt"]) files[name] = sha(join(pkg, name));
  writeFileSync(join(pkg, "checksums.json"), JSON.stringify({ pluginId: manifest.id, version: higher, files }, null, 2), "utf8");
  const up = lastJson(run(["upgrade", "--instance", INSTANCE, "--package", pkg]));
  ok("upgrade 预检的保留承诺含 domains", Array.isArray(up.preserve) && up.preserve.includes("domains"), JSON.stringify(up).slice(0, 240));
  ok("升级预检后 domains 逐字不变", invJson(INSTANCE) === BASE_INV, invJson(INSTANCE));
}

rmSync(SB, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) { for (const f of failures) console.log("  - " + f); process.exitCode = 1; }
