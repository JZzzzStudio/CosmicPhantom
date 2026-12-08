#!/usr/bin/env node
// legacy-seal-test.mjs — P0 金丝雀常驻回归（2026-12-09）
// 缝：旧 memories/ 月报封存后，默认读取入口不得返回旧存储卡；MCP 写入必须落三域候选管线（3-7 防复发）。
// 判据：往旧存储放金丝雀卡 → mergeDomainDocs/retrieveMemories/MCP list_memories 零命中；
//       MCP store_memory → 候选落 candidates/unclassified（cand-*），memories/ 不被写入。
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { retrieveMemories, mergeDomainDocs, loadMemoryDocs } from "../memory-retrieval.js";

const REAL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NODE = process.execPath;
const SB = fs.mkdtempSync(path.join(os.tmpdir(), "cp-legacy-seal-"));
const ROOT = path.join(SB, "root");
for (const dir of ["memories", "candidates", "daily", "backup", "lib"]) fs.mkdirSync(path.join(ROOT, dir), { recursive: true });
for (const f of ["memory-cli.js", "memory-domains.js", "memory-retrieval.js", "validate.js", "candidates.js", "package.json", "current-state.js", "reply-policy.json", "resume-context.js", "inject-config.js", "inject.config.json", "identity-card.js", "inject.js", "skills-sync.js"]) fs.copyFileSync(path.join(REAL, f), path.join(ROOT, f));
for (const f of ["failopen.js", "state-render.js", "source-visibility.js", "text-budget.js", "state-contract.js", "context-contract.cjs", "always-inject.js"]) fs.copyFileSync(path.join(REAL, "lib", f), path.join(ROOT, "lib", f));
fs.writeFileSync(path.join(ROOT, "current-state.json"), JSON.stringify({ schemaVersion: 1, revision: 1, updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: "seal-test", source: "fixture", status: "active", objective: "seal", summary: "seal", completed: [], nextActions: [], blockers: [], decisions: [], workingFiles: [], verification: [] }, null, 2));

let pass = 0, fail = 0;
const ok = (n, c, d = "") => { c ? (pass++, console.log("  ✓ " + n)) : (fail++, console.log("  ✗ " + n + (d ? " — " + d : ""))); };
const run = (args, script = "memory-cli.js") => { const r = spawnSync(NODE, [path.join(ROOT, script), ...args, "--root", ROOT], { encoding: "utf8", timeout: 30000 }); let out = null; try { out = JSON.parse((r.stdout || "").trim() || "{}"); } catch {} return { status: r.status, out, stdout: r.stdout || "", stderr: r.stderr || "" }; };

// 建一张三域活跃卡（真实确认门管线）
const created = run(["domains", "candidate", "create", "--content", "三域活跃卡 ALPHAUNIQUE 检索锚点", "--source-ref", "manual:seal:1", "--user-confirmed", "--actor", "user"]);
const cid = created.out?.candidate?.candidate_id;
run(["domains", "candidate", "classify", "--id", cid, "--domain", "project", "--user-confirmed", "--actor", "user"]);
const pv = run(["domains", "candidate", "preview", "--id", cid, "--user-confirmed", "--actor", "user"]);
const conf = run(["domains", "candidate", "confirm", "--id", cid, "--preview-hash", pv.out?.preview_hash, "--user-confirmed", "--actor", "user"]);
ok("三域活跃卡建成", conf.out?.ok === true && conf.out?.memory?.state === "active", JSON.stringify(conf.out).slice(0, 200));

// 旧存储放金丝雀（🟢当前，distinctive token）
const CANARY = "CANARYSEDIMENT";
fs.writeFileSync(path.join(ROOT, "memories", "2026-12.md"), `# 2026-12 记忆桶\n\n§§§\n\n---\nid: canary-1\ncreated: 2026-12-09T00:00:00+08:00\nstatus: 🟢当前\ntype: 事件\nscope: workspace\n---\n金丝雀沉淀物 ${CANARY}\n\n§§§\n`);
const memBefore = fs.readFileSync(path.join(ROOT, "memories", "2026-12.md"), "utf8");

// 1) mergeDomainDocs：旧 lane 置空，金丝雀不入文档集
const merged = mergeDomainDocs(loadMemoryDocs(path.join(ROOT, "memories")), { root: ROOT });
const mergedRaw = merged.docs.map(d => d.raw || "").join("\n");
ok("mergeDomainDocs 不含金丝雀", !mergedRaw.includes(CANARY), mergedRaw.slice(0, 120));
ok("mergeDomainDocs 含三域活跃卡", mergedRaw.includes("ALPHAUNIQUE"));

// 2) retrieveMemories 查金丝雀 → 零命中
const rCanary = retrieveMemories(`金丝雀沉淀物 ${CANARY}`, { root: ROOT, memoryDir: path.join(ROOT, "memories"), top: 5 });
const hitCanary = (rCanary.results || []).some(x => JSON.stringify(x).includes(CANARY));
ok("retrieveMemories 金丝雀零命中", !hitCanary, JSON.stringify(rCanary.results || []).slice(0, 150));

// 3) retrieveMemories 查三域卡 → 命中
const rAlpha = retrieveMemories("三域活跃卡 ALPHAUNIQUE", { root: ROOT, memoryDir: path.join(ROOT, "memories"), top: 5 });
ok("retrieveMemories 三域卡命中", (rAlpha.results || []).some(x => JSON.stringify(x).includes("ALPHAUNIQUE")));

// 4/5) MCP：store_memory 路由三域 + list_memories 无 legacy
function mcpSession(requests) {
  return new Promise((resolve) => {
    const child = spawn(NODE, [path.join(REAL, "resources", "mcp-server", "index.js"), "--root", ROOT], { env: { ...process.env, CP_ROOT: ROOT }, stdio: ["pipe", "pipe", "pipe"] });
    let buf = ""; const responses = [];
    child.stdout.on("data", d => { buf += d.toString(); let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; try { responses.push(JSON.parse(line)); } catch {} } });
    child.on("close", () => resolve(responses));
    const payload = requests.map(r => JSON.stringify(r)).join("\n") + "\n";
    child.stdin.write(payload); child.stdin.end();
    setTimeout(() => { try { child.kill(); } catch {} resolve(responses); }, 20000);
  });
}
const mcpResp = await mcpSession([
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "seal-test", version: "1" } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "store_memory", arguments: { content: "MCP路由测试卡 BETAROUTE", sourceRef: "manual:seal:mcp", confidence: 0.9, kind: "decision", scope: "workspace", actor: "user" } } },
  { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_memories", arguments: {} } },
]);
const storeResp = mcpResp.find(r => r.id === 2);
const storeText = storeResp?.result?.content?.[0]?.text || "";
let storeJson = null; try { storeJson = JSON.parse(storeText); } catch {}
const newCandId = storeJson?.candidate?.candidate_id || storeJson?.candidate_id;
ok("MCP store_memory 返回三域候选", Boolean(newCandId) && String(newCandId).startsWith("cand-"), storeText.slice(0, 200));
const unclassified = fs.existsSync(path.join(ROOT, "candidates", "unclassified")) ? fs.readdirSync(path.join(ROOT, "candidates", "unclassified")) : [];
ok("候选落 candidates/unclassified", unclassified.some(f => f.includes(newCandId)), JSON.stringify(unclassified));
const rootCand = fs.readdirSync(path.join(ROOT, "candidates")).filter(f => f.endsWith(".json"));
ok("根级旧候选目录无新 uuid 文件", rootCand.length === 0, JSON.stringify(rootCand));
ok("memories/ 月报未被 MCP 写入", fs.readFileSync(path.join(ROOT, "memories", "2026-12.md"), "utf8") === memBefore);
const listResp = mcpResp.find(r => r.id === 3);
let listJson = null; try { listJson = JSON.parse(listResp?.result?.content?.[0]?.text || "{}"); } catch {}
ok("MCP list_memories 无 legacy lane", !listJson?.lanes?.legacy && (listJson?.items || []).every(it => it.lane !== "legacy"), JSON.stringify(listJson?.lanes));
ok("MCP list_memories 不含金丝雀", !(listJson?.items || []).some(it => JSON.stringify(it).includes(CANARY)));

console.log(`legacy-seal-test: ${pass} passed / ${fail} failed (sandbox ${SB})`);
try { fs.rmSync(SB, { recursive: true, force: true }); } catch {}
process.exit(fail ? 1 : 0);