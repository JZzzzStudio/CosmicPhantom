#!/usr/bin/env node
/**
 * link-tree-domain-test.mjs — 链接图与主题树覆盖三域（P1-09）
 *
 * 节点集合 = 旧卡 + 域实体全部版本；坏资产跳过并计数；
 * 删除实体后重建减少，恢复后重建还原；主题树包含域活跃卡。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const HERE = import.meta.dirname;
const CLI = join(HERE, "..", "memory-cli.js");
const TMP = mkdtempSync(join(tmpdir(), "cp-link-tree-"));
const INST = join(TMP, "instance");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
function sha(value) { return createHash("sha256").update(value).digest("hex"); }
function entity(id, content, supersedes) {
  return {
    schema_version: 1, entity_id: id, primary_domain: "project", domains: ["project"], scope: "workspace",
    source: { kind: "manual", source_ref: "manual:" + id }, current_memory_id: id + "-v1",
    versions: [{ memory_id: id + "-v1", version: 1, state: "active", content, content_sha256: sha(content), supersedes_memory_id: supersedes || null, superseded_by: null }],
    created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", audit: [],
  };
}
function run(args) {
  const r = spawnSync(process.execPath, ["--experimental-sqlite", CLI, ...args, "--root", INST], { encoding: "utf8", timeout: 60000 });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: (r.stdout || "") + (r.stderr || "") };
}
mkdirSync(join(INST, "memories"), { recursive: true });
mkdirSync(join(INST, "domains", "project", "memories"), { recursive: true });
writeFileSync(join(INST, "memories", "m1.md"), "---\nid: m1\nstatus: 🟢当前\nscope: workspace\ntype: 决策\ntags: legacy\n---\n旧卡正文\n", "utf8");
writeFileSync(join(INST, "domains", "project", "memories", "ent-a.json"), JSON.stringify(entity("ent-a", "alpha domain card"), null, 2) + "\n");
writeFileSync(join(INST, "domains", "project", "memories", "ent-b.json"), JSON.stringify(entity("ent-b", "beta domain card", "ent-a-v1"), null, 2) + "\n");
writeFileSync(join(INST, "domains", "project", "memories", "bad.json"), "{not json", "utf8");

console.log("\n[1] 链接图合并旧卡与域版本，坏资产跳过");
{
  const relink = run(["relink"]);
  ok("relink 成功", relink.status === 0, relink.out.slice(0, 240));
  const links = JSON.parse(readFileSync(join(INST, "links.json"), "utf8"));
  ok("旧卡节点存在", Boolean(links.nodes.m1), JSON.stringify(Object.keys(links.nodes)));
  ok("域版本节点存在", Boolean(links.nodes["ent-a-v1"]) && Boolean(links.nodes["ent-b-v1"]), JSON.stringify(Object.keys(links.nodes)));
  ok("域版本替代关系入图", links.nodes["ent-b-v1"]?.supersedes?.includes("ent-a-v1"), JSON.stringify(links.nodes["ent-b-v1"]));
  ok("坏资产不阻断构建", Object.keys(links.nodes).length === 3, JSON.stringify(Object.keys(links.nodes)));
}

console.log("\n[2] 主题树包含域活跃卡");
{
  const tree = run(["tree"]);
  ok("tree 成功", tree.status === 0, tree.out.slice(0, 240));
  const index = JSON.parse(readFileSync(join(INST, "views", "topics", "index.json"), "utf8"));
  ok("树语料 3 张", index.total === 3, JSON.stringify(index.total));
  ok("树包含 project 域节点", index.nodes.some((node) => String(node.path).includes("project")), JSON.stringify(index.nodes.map((node) => node.path)));
}

console.log("\n[3] 删除与恢复实体后重建跟随");
{
  const file = join(INST, "domains", "project", "memories", "ent-a.json");
  const backup = readFileSync(file, "utf8");
  unlinkSync(file);
  run(["relink"]);
  const removed = JSON.parse(readFileSync(join(INST, "links.json"), "utf8"));
  ok("删除后节点减少", !removed.nodes["ent-a-v1"] && Boolean(removed.nodes["ent-b-v1"]), JSON.stringify(Object.keys(removed.nodes)));
  writeFileSync(file, backup, "utf8");
  run(["relink"]);
  const restored = JSON.parse(readFileSync(join(INST, "links.json"), "utf8"));
  ok("恢复后节点还原", Boolean(restored.nodes["ent-a-v1"]), JSON.stringify(Object.keys(restored.nodes)));
}

console.log("\n[4] 显式查询域节点");
{
  const links = run(["links", "ent-b-v1"]);
  ok("links 查到域节点", links.status === 0 && links.data?.found !== false, links.out.slice(0, 240));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const failure of failures) console.log("  - " + failure);
  process.exitCode = 1;
}
