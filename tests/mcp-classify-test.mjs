// MCP 写入链闭环守卫（2026-12-09 点8）：store→classify→confirm 全在 MCP 内，不必切 CLI。
// 隔离临时根夹具；归类缺 userConfirmed / 非法 domain 必须被拒。
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { emptyState } from "../current-state.js";

const ENGINE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = mkdtempSync(join(tmpdir(), "cp-mcp-classify-"));
for (const d of ["domains/project/memories", "domains/preference/memories", "domains/knowledge/memories", "candidates/unclassified", "data/memory-audit/candidates"]) mkdirSync(join(root, d), { recursive: true });
writeFileSync(join(root, "current-state.json"), JSON.stringify(emptyState(), null, 2));
cpSync(join(ENGINE, "reply-policy.json"), join(root, "reply-policy.json"));
cpSync(join(ENGINE, "inject.config.json"), join(root, "inject.config.json"));

let pass = 0, fail = 0;
const ok = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"} ${n}${x ? " | " + x : ""}`); };
const server = spawn(process.execPath, [join(ENGINE, "resources/mcp-server/index.js"), "--root", root], { stdio: ["pipe", "pipe", "pipe"] });
let buf = ""; const pending = new Map();
server.stdout.on("data", d => { buf += d.toString(); let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l) continue; try { const m = JSON.parse(l); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } } catch {} } });
let seq = 0;
const rpc = (method, params) => new Promise((res, rej) => { const id = ++seq; pending.set(id, res); server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error("timeout " + method)); } }, 30000); });
const tool = async (name, args) => { const r = await rpc("tools/call", { name, arguments: args }); const t = r.result?.content?.[0]?.text || ""; try { return JSON.parse(t); } catch { return { raw: t, isError: r.result?.isError }; } };

try {
  await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  const list = await rpc("tools/list", {});
  ok("tools/list 含 classify_candidate", (list.result?.tools || []).some(t => t.name === "classify_candidate"));

  const stored = await tool("store_memory", { content: "归类闭环守卫测试候选", kind: "decision", sourceRef: "manual:mcp-classify-test", sourceKind: "user_said", confidence: 0.9, scope: "workspace", actor: "test" });
  const cid = stored.candidate_id || stored.candidate?.candidate_id;
  ok("store 返回候选 ID", !!cid);

  const noConfirm = await tool("classify_candidate", { candidateId: cid, domain: "project", actor: "test" });
  ok("归类缺 userConfirmed 被拒", noConfirm.ok === false || /USER_/.test(JSON.stringify(noConfirm)));
  const badDom = await tool("classify_candidate", { candidateId: cid, domain: "bogus", userConfirmed: true, actor: "test" });
  ok("归类非法 domain 被拒", /project\/preference\/knowledge/.test(JSON.stringify(badDom)));

  const classified = await tool("classify_candidate", { candidateId: cid, domain: "project", userConfirmed: true, actor: "test" });
  ok("MCP 归类成功", classified.ok === true || classified.candidate?.primary_domain === "project");

  const pv = await tool("preview_candidate_confirmation", { candidateIds: [cid] });
  const hash = pv.previews?.[0]?.result?.preview_hash || pv.preview_hash;
  const confirmed = await tool("confirm_candidates", { candidateIds: [cid], previewHashes: { [cid]: hash }, userConfirmed: true, actor: "test" });
  const cr = confirmed.results || [];
  ok("归类后 MCP 确认成功（写入链 MCP 内闭环）", cr.length === 1 && cr[0].ok === true, JSON.stringify(confirmed).slice(0, 100));
} finally {
  server.kill();
  rmSync(root, { recursive: true, force: true });
}
console.log(`\n${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);