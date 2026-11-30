#!/usr/bin/env node
/**
 * mcp-domain-parity-test.mjs — MCP 三域端点对齐（P1-05）
 *
 * list_memories / list_candidates 同时返回 legacy 与 domain lane；
 * 三域候选的 source/preview 可读，写操作必须显式 userConfirmed=true；
 * 确认后出现在 list_memories。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";

const HERE = import.meta.dirname;
const CLI = join(HERE, "..", "memory-cli.js");
const MCP = join(HERE, "..", "resources", "mcp-server", "index.js");
const TMP = mkdtempSync(join(tmpdir(), "cp-mcp-parity-"));
const INST = join(TMP, "instance");
mkdirSync(join(INST, "memories"), { recursive: true });
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
function cli(args) {
  const r = spawnSync(process.execPath, ["--experimental-sqlite", CLI, ...args, "--root", INST], { encoding: "utf8", timeout: 60000 });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: (r.stdout || "") + (r.stderr || "") };
}
function createCandidate(content, sourceRef) {
  const r = cli(["domains", "candidate", "create", "--content", content, "--scope", "global", "--source-ref", sourceRef, "--user-confirmed", "--actor", "test"]);
  return r.data?.candidate?.candidate_id || r.data?.candidate_id;
}
function startMcp() {
  const child = spawn(process.execPath, [MCP, "--root", INST, "--agent", "test"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on("line", (line) => {
    let message; try { message = JSON.parse(line); } catch { return; }
    const waiter = pending.get(message.id);
    if (waiter) { pending.delete(message.id); waiter(message); }
  });
  let nextId = 1;
  function request(name, args) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("MCP timeout: " + name)); }, 10000);
      pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args || {} } }) + "\n");
    });
  }
  return { request, close: () => child.kill() };
}
function payload(response) {
  return JSON.parse(response.result?.content?.[0]?.text || "{}");
}
function isError(response) { return response.result?.isError === true; }

const id = createCandidate("周报用表格。", "manual:parity-1");
ok("三域候选创建成功", Boolean(id), JSON.stringify(id));
const classified = cli(["domains", "candidate", "classify", "--id", id, "--domain", "preference", "--user-confirmed", "--actor", "test"]);
ok("候选归类成功", classified.status === 0 && classified.data?.ok !== false, classified.out.slice(0, 200));

const mcp = startMcp();
try {
  console.log("\n[1] 列表同时返回 legacy 与 domain lane");
  {
    const list = payload(await mcp.request("list_candidates"));
    ok("list_candidates 有 domain lane", list.lanes?.domain === 1, JSON.stringify(list.lanes));
    ok("候选带 lane=domain", list.items?.some((item) => item.lane === "domain" && item.candidate_id === id), JSON.stringify(list.items));
    const review = payload(await mcp.request("review_candidates", { status: "pending" }));
    ok("review_candidates 有 domain lane", review.lanes?.domain === 1, JSON.stringify(review.lanes));
  }

  console.log("\n[2] 来源与预览可读");
  {
    const source = await mcp.request("candidate_source", { candidateId: id });
    ok("candidate_source 成功", !isError(source), String(source.result?.content?.[0]?.text || "").slice(0, 200));
    const preview = payload(await mcp.request("preview_candidate_confirmation", { candidateIds: [id] }));
    const hash = preview.previews?.[0]?.result?.preview_hash;
    ok("预览返回指纹", /^[a-f0-9]{64}$/.test(hash || ""), JSON.stringify(preview).slice(0, 300));
  }

  console.log("\n[3] 三域写操作必须显式用户确认");
  {
    const denied = await mcp.request("edit_candidate", { candidateId: id, content: "周报用表格（修订）。" });
    ok("未确认编辑被拒", isError(denied) && /USER_CONFIRMATION_REQUIRED/.test(String(denied.result?.content?.[0]?.text || "")), String(denied.result?.content?.[0]?.text || "").slice(0, 200));
    const edited = await mcp.request("edit_candidate", { candidateId: id, content: "周报用表格（修订）。", userConfirmed: true, actor: "test" });
    ok("显式确认编辑成功", !isError(edited), String(edited.result?.content?.[0]?.text || "").slice(0, 200));
  }

  console.log("\n[4] 暂缓/恢复走三域存储");
  {
    const deferred = await mcp.request("defer_candidates", { candidateIds: [id], userConfirmed: true, actor: "test" });
    ok("暂缓成功", !isError(deferred), String(deferred.result?.content?.[0]?.text || "").slice(0, 200));
    const list = payload(await mcp.request("list_candidates"));
    ok("默认列表不含暂缓候选", !list.items?.some((item) => item.candidate_id === id), JSON.stringify(list.items?.map((item) => item.candidate_id)));
    const deferredList = payload(await mcp.request("review_candidates", { status: "deferred" }));
    ok("deferred 列表含候选", deferredList.items?.some((item) => item.candidate_id === id), JSON.stringify(deferredList.items));
    const resumed = await mcp.request("resume_candidates", { candidateIds: [id], userConfirmed: true, actor: "test" });
    ok("恢复成功", !isError(resumed), String(resumed.result?.content?.[0]?.text || "").slice(0, 200));
  }

  console.log("\n[5] 确认后进入 list_memories 域 lane");
  {
    const reclassified = cli(["domains", "candidate", "classify", "--id", id, "--domain", "preference", "--user-confirmed", "--actor", "test"]);
    ok("编辑后重新归类", reclassified.status === 0 && reclassified.data?.ok !== false, reclassified.out.slice(0, 200));
    const preview = payload(await mcp.request("preview_candidate_confirmation", { candidateIds: [id] }));
    const hash = preview.previews?.[0]?.result?.preview_hash;
    const denied = await mcp.request("confirm_candidates", { candidateIds: [id], previewHash: hash, actor: "test" });
    ok("未确认确认被拒", isError(denied) && /USER_CONFIRMATION_REQUIRED/.test(String(denied.result?.content?.[0]?.text || "")), String(denied.result?.content?.[0]?.text || "").slice(0, 200));
    const confirmed = await mcp.request("confirm_candidates", { candidateIds: [id], previewHash: hash, userConfirmed: true, actor: "test" });
    ok("显式确认成功", !isError(confirmed), String(confirmed.result?.content?.[0]?.text || "").slice(0, 300));
    const memories = payload(await mcp.request("list_memories", { domain: "preference" }));
    ok("list_memories 含新实体", memories.items?.some((item) => item.lane === "domain" && String(item.summary || "").includes("周报用表格")), JSON.stringify(memories).slice(0, 400));
  }
} finally {
  mcp.close();
  rmSync(TMP, { recursive: true, force: true });
}

console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const failure of failures) console.log("  - " + failure);
  process.exitCode = 1;
}
