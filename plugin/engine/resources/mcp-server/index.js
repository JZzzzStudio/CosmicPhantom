#!/usr/bin/env node
/**
 * mcp-server/index.js — 宇宙幻影 MCP 服务器（8 工具契约）
 *
 * 零依赖 stdio 实现（JSON-RPC 2.0 over stdio，不依赖 @modelcontextprotocol/sdk）
 * 单实现原则：工具全部转发 memory-cli.js（MCP 只是 CLI 的协议壳，防行为分叉）
 *
 * 安全边界（v3.0 §5.2 关键实现细节）：store_memory 的 scope 只允许 global/workspace
 * 枚举值，不做路径拼接——从根上杜绝路径穿越。
 *
 * 工具:
 *   recall_memory   {query, top?}  检索（转发 CLI search）
 *   store_memory    {content, sourceRef, confidence, ...}  写入提纯候选（不直接激活）
 *   list_candidates {state?}  枚举提纯候选
 *   edit_candidate  {candidateId, content}  修改候选正文（不改来源指针）
 *   confirm_candidates {candidateIds|all}  用户确认后批量激活
 *   reject_candidates {candidateIds}  拒绝候选但保留审计记录
 *   log_turn        {transcript, session?}  写强制入口（转发 CLI log）
 *   list_memories   {scope?, status?}  枚举活跃记忆（不含候选）
 *   verify_memory    {}  审计报告（转发 CLI verify）
 *   get_current_state {}  读取跨窗口接力状态
 *   update_current_state {expectedRevision, patch, actor?, source?}  显式更新接力状态
 *   get_recovery_context {}  读取低 Token 回复规则与当前状态恢复胶囊
 *   —— 以下 4 个为只读双向链接工具（复用 link-graph.js 原语，纯查询无副作用）——
 *   memory_links   {id}      单节点出入边（superseded_by/supersedes/ref/referenced_by）
 *   memory_refs    {id}      反向反查（谁取代了本节点）
 *   memory_lineage {id}      决策演变全链路（最新→最旧）
 *   memory_graph   {entity}  按实体（ref 值子串）反查相关纸条
 */
import { readFileSync, readdirSync, existsSync, statSync, appendFileSync, writeFileSync } from "node:fs";
import { listMemoryEntries, visibleLegacyEntries } from "../../memory-retrieval.js";
import { join, resolve, dirname, sep } from "node:path";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadCurrentState, updateCurrentState } from "../../current-state.js";
import { renderStateBlock } from "../../lib/state-render.js";
import { projectFromArgs } from "../../lib/project.js";
let domainStore = null;
try { domainStore = await import("../../memory-domains.js"); } catch {}

const ENGINE_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
// 双向链接层（P0 只读工具）：直接复用 link-graph.js 原语。
// 与"单实现原则"不冲突——memory-cli 的 links/refs/lineage/graph 命令也只是这些原语的薄壳，
// MCP 直接调用同一函数，零行为分叉；纯读、无副作用、不碰 events.db/memories。
import { queryLinks, queryRefs, queryLineage, queryGraph } from "../../link-graph.js";

const DEFAULT_ROOT = join(homedir(), ".cosmic-phantom");
const rootArgIndex = process.argv.indexOf("--root");
// Command-line configuration wins because some hosts do not forward MCP env values.
const ROOT = (rootArgIndex >= 0 && process.argv[rootArgIndex + 1]) || process.env.CP_ROOT || DEFAULT_ROOT;
const LOG_ROOT = process.env.CP_LOG_DIR || ROOT;
// 私有实例写入授权（P0-04）：公开实例零影响。每次写工具调用重新核验票据，
//   不把启动时的结论缓存到进程生命周期里。
let instanceAuth = null;
try { instanceAuth = await import("../../lib/instance-auth.js"); } catch {}
const AGENT = instanceAuth ? instanceAuth.resolveAgent(undefined, process.argv.slice(2)) : "unknown";
const FORCED_READ_ONLY = process.argv.includes("--read-only");
const WRITE_TOOLS = new Set(["store_memory", "edit_candidate", "defer_candidates", "resume_candidates", "confirm_candidates", "reject_candidates", "log_turn", "update_current_state"]);
function writeGate() {
  if (FORCED_READ_ONLY) return { ok: false, code: "READ_ONLY_SESSION", error: "当前 MCP 会话只读" };
  if (!instanceAuth) {
    // Sandboxes may copy only the MCP entry file. A public instance keeps its old
    // behaviour; a private marker without the module fails closed.
    if (existsSync(join(ROOT, ".cp", "private.json"))) return { ok: false, code: "AUTH_MODULE_MISSING", error: "缺少授权模块 lib/instance-auth.js" };
    return { ok: true, private: false };
  }
  return instanceAuth.verifyGrant(ROOT, { agent: AGENT });
}
const MEM_DIR = join(ROOT, "memories");
const CLI = join(ENGINE_ROOT, "memory-cli.js");
const RESUME_CONTEXT = join(ENGINE_ROOT, "resume-context.js");
const EVENTS = join(ENGINE_ROOT, "events.js");
const NODE = existsSync(join(ENGINE_ROOT, "tools", "node", "node.exe")) ? join(ENGINE_ROOT, "tools", "node", "node.exe") : process.execPath;
let PROJECT_BINDING = null, PROJECT_ERROR = null;
try { PROJECT_BINDING = projectFromArgs(ROOT, process.argv.slice(2)); }
catch (error) { PROJECT_ERROR = error; }
const VALID_STATUS = ["🟢当前", "⏳待验证", "🔜计划", "🕰️过去"];   // ⏳=待验证池（2026-08-28）

// 日志降噪（2026-08-28 反查效率升级 E2）：MCP server 进程频繁重启导致重复行膨胀——
// 同文本 60s 内幂等不重写；append 前体量守卫（>512KB 截半保留新半），防无限膨胀
let lastLog = { text: "", at: 0 };
function logMCP(m) {
  try {
    const now = Date.now();
    if (lastLog.text === m && now - lastLog.at < 60000) return;
    lastLog = { text: m, at: now };
    const f = join(LOG_ROOT, "hook-errors.log");
    try { if (statSync(f).size > 524288) { const lines = readFileSync(f, "utf8").split("\n"); writeFileSync(f, lines.slice(Math.floor(lines.length / 2)).join("\n"), "utf8"); } } catch {}
    appendFileSync(f, `[${new Date().toISOString()}] mcp: ${m}\n`);
  } catch {}
}

function callCli(args) {
  // Preserve the selected instance root across the MCP -> CLI process boundary.
  const fullArgs = [...args, "--root", ROOT];
  const r = spawnSync(NODE, [CLI, ...fullArgs], { encoding: "utf8", timeout: 30000, env: { ...process.env, CP_AGENT: AGENT } });
  return { ok: r.status === 0, out: r.stdout || "", err: r.stderr || "" };
}

// ---------- 工具实现 ----------
function recallMemory(params) {
  const query = (params.query || "").trim();
  if (!query) return text("空查询词", true);
  const top = Number.isInteger(params.top) && params.top > 0 ? Math.min(params.top, 50) : 5;
  const args = ["search", query, "--top", String(top)];
  if (params.since) args.push("--since", String(params.since));
  if (params.until) args.push("--until", String(params.until));
  if (params.scope !== undefined && !["global", "workspace"].includes(params.scope)) return text("scope 非法", true);
  if (params.scope) args.push("--scope", params.scope);
  if (params.domain) args.push("--domain", String(params.domain));
  if (params.cross_domain === true) args.push("--cross-domain");
  const r = callCli(args);
  return r.ok ? text(r.out) : text(r.err || "检索失败", true);
}

function candidateCli(args, invalidMessage = "候选操作失败") {
  const r = callCli(["candidate", ...args]);
  if (!r.ok) return text(r.err || invalidMessage, true);
  const output = r.out || invalidMessage;
  try {
    const value = JSON.parse(output);
    if (value.ok === false || value.added === false || value.updated === false || value.error) return text(output, true);
  } catch {}
  return text(output, false);
}

function storeMemory(params) {
  const content = (params.content || "").trim();
  const sourceRef = String(params.sourceRef || "").trim();
  const confidence = Number(params.confidence);
  if (!content) return text("内容为空", true);
  if (!sourceRef) return text("sourceRef 不能为空：候选必须可回溯到原始事件或工具结果", true);
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return text("confidence 必须是 0~1 的数字", true);
  const sourceKinds = ["user_said", "assistant_said", "told", "imagined", "inferred", "tool"];
  if (params.sourceKind !== undefined && !sourceKinds.includes(params.sourceKind)) return text("sourceKind 非法", true);
  if (params.scope !== undefined && !["global", "workspace"].includes(params.scope)) return text("scope 非法", true);
  const kind = ["term", "decision", "preference", "rule", "correction", "tool_fact", "checkpoint"].includes(params.kind)
    ? params.kind
    : params.type === "偏好" ? "preference" : params.type === "规则" ? "rule" : "decision";
  const args = ["add", content, "--kind", kind, "--source-ref", sourceRef, "--confidence", String(confidence), "--source-kind", params.sourceKind || "user_said", "--scope", params.scope === "workspace" ? "workspace" : "global"];
  if (params.situation) args.push("--situation", String(params.situation));
  if (params.actor) {
    if (/[\r\n]/.test(String(params.actor))) return text("actor 不得包含换行", true);
    args.push("--actor", String(params.actor));
  }
  return candidateCli(args, "候选写入失败");
}

function isDomainCandidate(id) {
  return Boolean(domainStore && domainStore.hasDomainCandidate(ROOT, id));
}
function callDomainCandidate(args) {
  const r = callCli(["domains", "candidate", ...args]);
  if (!r.ok) return { ok: false, error: r.err || "候选操作失败" };
  try { return { ok: true, data: JSON.parse(r.out), raw: r.out }; } catch { return { ok: false, error: "候选输出不是 JSON" }; }
}
function domainConfirmationRequired() {
  return text(JSON.stringify({ ok: false, code: "USER_CONFIRMATION_REQUIRED", error: "三域候选的写操作需要显式 userConfirmed=true" }), true);
}
function domainAggregate(results) {
  return text(JSON.stringify({ ok: results.every((item) => item.ok !== false), results }, null, 2), results.some((item) => item.ok === false));
}
function candidateJson(args, invalidMessage) {
  const r = callCli(["candidate", ...args]);
  if (!r.ok) return { ok: false, error: r.err || invalidMessage };
  try { return JSON.parse(r.out); } catch { return { ok: false, error: invalidMessage }; }
}

function domainCandidates(status) {
  if (!domainStore) return [];
  try { return domainStore.listCandidates(ROOT, status ? { review_status: status } : {}); } catch { return []; }
}

function listCandidatesTool(params) {
  const args = ["list"];
  if (["candidate", "confirmed", "rejected", "conflict"].includes(params.state)) args.push("--state", params.state);
  const legacy = candidateJson(args, "候选列表读取失败");
  const legacyItems = (legacy.items || legacy.candidates || []).map((item) => ({ lane: "legacy", ...item }));
  const domainItems = domainCandidates(params.state === "candidate" ? "pending" : undefined).map((item) => ({ lane: "domain", ...item }));
  const items = [...legacyItems, ...domainItems];
  return text(JSON.stringify({ ok: true, count: items.length, lanes: { legacy: legacyItems.length, domain: domainItems.length }, items }, null, 2));
}

function reviewCandidatesTool(params) {
  const status = params.status || "pending";
  const args = ["review", "--status", status];
  const legacy = candidateJson(args, "候选审阅列表读取失败");
  const legacyItems = (legacy.items || []).map((item) => ({ lane: "legacy", ...item }));
  const domainItems = domainCandidates(status).map((item) => ({ lane: "domain", ...item }));
  const items = [...legacyItems, ...domainItems];
  return text(JSON.stringify({ ok: true, count: items.length, lanes: { legacy: legacyItems.length, domain: domainItems.length }, items }, null, 2));
}

function editCandidateTool(params) {
  const id = String(params.candidateId || "").trim();
  const content = String(params.content || "").trim();
  if (!id || !content) return text("candidateId 和 content 不能为空", true);
  const actor = params.actor == null ? null : String(params.actor);
  if (actor && /[\r\n]/.test(actor)) return text("actor 不得包含换行", true);
  if (isDomainCandidate(id)) {
    if (params.userConfirmed !== true) return domainConfirmationRequired();
    const args = ["edit", "--id", id, "--content", content, "--user-confirmed"];
    if (actor) args.push("--actor", actor);
    const r = callDomainCandidate(args);
    return r.ok ? text(JSON.stringify(r.data, null, 2)) : text(r.error, true);
  }
  const args = ["edit", id, content];
  if (actor) args.push("--actor", actor);
  return candidateCli(args, "候选修改失败");
}

function candidateActor(value) {
  const actor = String(value || "user");
  if (!actor.trim() || /[\r\n]/.test(actor) || actor.length > 120) return null;
  return actor;
}

function confirmCandidatesTool(params) {
  const ids = Array.isArray(params.candidateIds) ? params.candidateIds.map(String).filter(Boolean) : [];
  const actor = candidateActor(params.actor);
  if (!actor) return text("actor 非法：不能为空、不能包含换行且不超过 120 字符", true);
  if (params.all === true && ids.length) return text("candidateIds 与 all=true 不可并用", true);
  if (params.all !== true && !ids.length) return text("candidateIds 不能为空，或显式传 all=true", true);
  const domainIds = ids.filter(isDomainCandidate);
  const legacyIds = ids.filter((id) => !isDomainCandidate(id));
  if (domainIds.length) {
    if (params.all === true) return text("三域候选不支持 all=true，请显式给出候选 ID", true);
    if (params.userConfirmed !== true) return domainConfirmationRequired();
    if (typeof params.previewHash !== "string" || !/^[a-f0-9]{64}$/i.test(params.previewHash)) return text("三域候选确认需要 64 位 previewHash", true);
    const results = domainIds.map((id) => {
      const r = callDomainCandidate(["confirm", "--id", id, "--preview-hash", params.previewHash, "--actor", actor, "--user-confirmed"]);
      return { id, ok: r.ok, ...(r.ok ? r.data : { error: r.error }) };
    });
    if (!legacyIds.length) return domainAggregate(results);
    const legacy = candidateCli(["confirm", ...legacyIds, "--actor", actor, "--preview-hash", params.previewHash], "候选确认失败");
    return text(JSON.stringify({ ok: results.every((item) => item.ok !== false), domain: results, legacy: legacy.content[0].text }, null, 2), results.some((item) => item.ok === false));
  }
  const args = ["confirm", ...(params.all === true ? ["--all"] : ids), "--actor", actor];
  if (params.previewHash !== undefined) {
    if (typeof params.previewHash !== "string" || !/^[a-f0-9]{64}$/i.test(params.previewHash)) return text("previewHash 必须是预览返回的 64 位十六进制指纹", true);
    args.push("--preview-hash", params.previewHash);
  }
  return candidateCli(args, "候选确认失败");
}

function rejectCandidatesTool(params) {
  const ids = Array.isArray(params.candidateIds) ? params.candidateIds.map(String).filter(Boolean) : [];
  const actor = candidateActor(params.actor);
  if (!actor) return text("actor 非法：不能为空、不能包含换行且不超过 120 字符", true);
  if (!ids.length) return text("candidateIds 不能为空", true);
  const domainIds = ids.filter(isDomainCandidate);
  const legacyIds = ids.filter((id) => !isDomainCandidate(id));
  if (domainIds.length) {
    if (params.userConfirmed !== true) return domainConfirmationRequired();
    const results = domainIds.map((id) => {
      const args = ["reject", "--id", id, "--actor", actor, "--user-confirmed"];
      if (params.reason) args.push("--reason", String(params.reason));
      const r = callDomainCandidate(args);
      return { id, ok: r.ok, ...(r.ok ? r.data : { error: r.error }) };
    });
    if (!legacyIds.length) return domainAggregate(results);
    const legacy = candidateCli(["reject", ...legacyIds, "--actor", actor], "候选拒绝失败");
    return text(JSON.stringify({ ok: results.every((item) => item.ok !== false), domain: results, legacy: legacy.content[0].text }, null, 2), results.some((item) => item.ok === false));
  }
  return candidateCli(["reject", ...ids, "--actor", actor], "候选拒绝失败");
}

function candidateSourceTool(params) {
  const id = String(params.candidateId || "").trim();
  if (!id) return text("candidateId 不能为空", true);
  if (isDomainCandidate(id)) {
    const args = ["source", "--id", id];
    if (params.expand === true) {
      args.push("--expand");
      if (params.bytes !== undefined) args.push("--bytes", String(params.bytes));
    }
    const r = callDomainCandidate(args);
    return r.ok ? text(JSON.stringify(r.data, null, 2)) : text(r.error, true);
  }
  const args = ["source", id];
  if (params.expand === true) {
    args.push("--expand");
    if (params.bytes !== undefined) args.push("--bytes", String(params.bytes));
  }
  return candidateCli(args, "候选来源读取失败");
}

function reviewStatusTool(params, action) {
  const ids = Array.isArray(params.candidateIds) ? params.candidateIds.map(String).filter(Boolean) : [];
  const actor = candidateActor(params.actor);
  if (!actor) return text("actor 非法：不能为空、不能包含换行且不超过 120 字符", true);
  if (!ids.length) return text("candidateIds 不能为空", true);
  const domainIds = ids.filter(isDomainCandidate);
  const legacyIds = ids.filter((id) => !isDomainCandidate(id));
  if (domainIds.length) {
    if (params.userConfirmed !== true) return domainConfirmationRequired();
    const results = domainIds.map((id) => {
      const r = callDomainCandidate([action, "--id", id, "--actor", actor, "--user-confirmed"]);
      return { id, ok: r.ok, ...(r.ok ? r.data : { error: r.error }) };
    });
    if (!legacyIds.length) return domainAggregate(results);
    const legacy = candidateCli([action, ...legacyIds, "--actor", actor], "候选审阅失败");
    return text(JSON.stringify({ ok: results.every((item) => item.ok !== false), domain: results, legacy: legacy.content[0].text }, null, 2), results.some((item) => item.ok === false));
  }
  return candidateCli([action, ...ids, "--actor", actor], "候选审阅失败");
}

function previewCandidateConfirmationTool(params) {
  const ids = Array.isArray(params.candidateIds) ? params.candidateIds.map(String).filter(Boolean) : [];
  if (!ids.length) return text("candidateIds 不能为空", true);
  const domainIds = ids.filter(isDomainCandidate);
  const legacyIds = ids.filter((id) => !isDomainCandidate(id));
  if (domainIds.length) {
    if (legacyIds.length) return text("同一批不能混合旧候选与三域候选", true);
    const r = callDomainCandidate(["preview", "--ids", domainIds.join(",")]);
    return r.ok ? text(JSON.stringify(r.data, null, 2)) : text(r.error, true);
  }
  return candidateCli(["preview", ...ids], "候选确认预检失败");
}

// 路径边界校验（v3.0 §5.2 安全边界）：path 类参数只允许落在 baseDir 内，
// 防 ../ 或绝对路径越出记忆库。2026-08-12 ponytail 阶梯审查删除：safeResolve 定义后 0 调用
// （无 path 参数工具，防御性保留 = YAGNI 死代码）；未来新增 path 参数工具时按此模式重建。

function logTurn(params) {
  const tp = params.transcript || "";
  if (!tp || !existsSync(tp)) return text("transcript 不存在", true);
  // §5.2 路径边界：拒绝记忆库内路径（防把 memories/daily 当 transcript 灌入）
  const t = resolve(tp);
  if (t.startsWith(resolve(MEM_DIR) + sep) || t.startsWith(resolve(join(ROOT, "daily")) + sep)) {
    return text("transcript 不得指向记忆库内部", true);
  }
  const r = callCli(["log", "--transcript", tp, "--session", params.session || "anon"]);
  return r.ok ? text(r.out) : text(r.err || "落盘失败", true);
}

function listMemories(params) {
  if (params.scope !== undefined && !["global", "workspace"].includes(params.scope)) return text("scope 非法", true);
  const entries = visibleLegacyEntries(ROOT, listMemoryEntries(MEM_DIR));
  const legacyItems = [];
  for (const e of entries) {
    const meta = e.meta || {};
    if (params.scope && meta.scope !== params.scope) continue;
    if (!params.status && meta.status !== "🟢当前") continue;
    if (params.status && meta.status !== params.status) continue;
    legacyItems.push({
      lane: "legacy", file: e.virtualPath, id: e.id, status: meta.status, scope: meta.scope,
      type: meta.type, title: meta.title, created: meta.created, candidate_id: meta.candidateId,
      candidate_source_ref: meta.candidateSourceRef, confirmed_by: meta.confirmedBy, confirmed_at: meta.confirmedAt,
      size: Buffer.byteLength(e.raw),
    });
  }
  let domainItems = [];
  if (domainStore) {
    try {
      domainItems = domainStore.listMemorySummaries(ROOT, {
        scope: params.scope, domain: params.domain, cross_domain: params.cross_domain === true,
      }).map((item) => ({ lane: "domain", ...item }));
    } catch (error) {
      return text(JSON.stringify({ ok: false, code: error.code || "DOMAIN_LIST_FAILED", error: String(error.message || error) }), true);
    }
  }
  const items = [...legacyItems, ...domainItems];
  return text(JSON.stringify({ count: items.length, lanes: { legacy: legacyItems.length, domain: domainItems.length }, items }, null, 2));
}

function verifyMemory() {
  const r = callCli(["verify"]);
  return r.ok ? text(r.out) : text(r.err || "审计失败", true);
}

function getCurrentState() {
  const projectId = PROJECT_BINDING?.bound ? PROJECT_BINDING.project.id : undefined;
  return text(JSON.stringify(loadCurrentState(ROOT, { projectId }), null, 2));
}

function getRecoveryContext() {
  // 胶囊预算统一读 inject.config.json（2026-09-01：删硬编码 --bytes 3200 第三口径）
  const child = spawnSync(NODE, [RESUME_CONTEXT, "render", "--root", ROOT], { encoding: "utf8", timeout: 30000 });
  return child.status === 0 ? text(child.stdout) : text(child.stderr || "恢复胶囊读取失败", true);
}

function updateCurrentStateTool(params) {
  if (PROJECT_ERROR) return text(JSON.stringify({ ok: false, code: PROJECT_ERROR.code || "PROJECT_INVALID", error: String(PROJECT_ERROR.message || PROJECT_ERROR) }), true);
  if (!Number.isInteger(params.expectedRevision) || params.expectedRevision < 0) return text("expectedRevision 必须是非负整数", true);
  if (!params.patch || typeof params.patch !== "object" || Array.isArray(params.patch)) return text("patch 必须是对象", true);
  try {
    const projectId = PROJECT_BINDING?.bound ? PROJECT_BINDING.project.id : undefined;
    const state = updateCurrentState(ROOT, params.patch, {
      projectId,
      expectedRevision: params.expectedRevision,
      actor: params.actor || "mcp-agent",
      source: params.source || "MCP explicit update",
    });
    return text(JSON.stringify({ updated: true, state }, null, 2));
  } catch (error) {
    return text(JSON.stringify({ updated: false, code: error.code || "CURRENT_STATE_ERROR", error: String(error.message || error) }), true);
  }
}

// ---------- 双向链接只读工具（复用 link-graph.js 原语，纯查询无副作用） ----------
// 透明说明：link-graph.js 的 queryLinks 原语只返回 superseded_by/supersedes/ref，
// 不含 referenced_by（反向边属 queryRefs 原语）。memory_links 要求单节点"出入边"齐全，
// 故组合 queryLinks + queryRefs 两个读原语，未修改 link-graph.js（无静默改）。
// 验收发现（2026-08-29）：links.json 节点键=绝对路径（去 .md），工具描述却引导短 id
// → 短 id 一律 found:false。修法：工具层短 id 解析（文件名即 id 惯例：memories/<id>.md 含
// 过去/ 子目录，递归兜底），已含路径分隔/盘符的入参原样透传。
function resolveCardId(raw) {
  const id = String(raw || "").trim();
  if (!id || /[\\/:]/.test(id)) return id;
  const hit = (p) => { try { return existsSync(p) ? p.slice(0, -3) : null; } catch { return null; } };
  const direct = hit(join(ROOT, "memories", id + ".md")) || hit(join(ROOT, "memories", "过去", id + ".md"));
  if (direct) return direct;
  let found = null;
  const walk = (dir) => {
    if (found) return;
    let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === id + ".md") { found = p.slice(0, -3); return; }
    }
  };
  walk(join(ROOT, "memories"));
  return found || id;
}

function memoryLinks(params) {
  const id = resolveCardId(params.id);
  if (!id) return text("id 为空", true);
  const q = queryLinks(ROOT, id);
  if (!q.found) return text(JSON.stringify({ id: params.id, found: false }), true);
  const r = queryRefs(ROOT, id);
  return text(JSON.stringify({
    id: q.id, found: true,
    superseded_by: q.superseded_by,   // 我取代了谁（旧）
    supersedes: q.supersedes,         // 谁取代了我（新）
    ref: q.ref,                       // 实体引用（人/项目/决策）
    referenced_by: r.referenced_by || [], // 谁 supersedes 了我（反向反查）
  }, null, 2));
}

function memoryRefs(params) {
  const id = resolveCardId(params.id);
  if (!id) return text("id 为空", true);
  const r = queryRefs(ROOT, id);
  if (!r.found) return text(JSON.stringify({ id: params.id, found: false }), true);
  return text(JSON.stringify({ id: r.id, found: true, referenced_by: r.referenced_by }, null, 2));
}

function memoryLineage(params) {
  const id = resolveCardId(params.id);
  if (!id) return text("id 为空", true);
  const r = queryLineage(ROOT, id);
  if (!r.found) return text(JSON.stringify({ id: params.id, found: false }), true);
  return text(JSON.stringify({ id: r.id, found: true, latest: r.latest, chain: r.chain }, null, 2));
}

function memoryGraph(params) {
  const entity = (params.entity || "").trim();
  if (!entity) return text("entity 为空", true);
  const r = queryGraph(ROOT, entity);
  return text(JSON.stringify({ entity: r.entity, found: r.found, ids: r.ids }, null, 2));
}

// ---------- MCP 协议（JSON-RPC 2.0 over stdio） ----------
const TOOLS = [
  { name: "recall_memory", description: "检索已确认活跃记忆（候选和原始事件不进默认检索）", inputSchema: { type: "object", properties: { query: { type: "string", description: "查询词" }, top: { type: "integer", minimum: 1, maximum: 50, description: "返回条数，默认 5" }, since: { type: "string", description: "起始日期（含），YYYY-MM-DD 或 ISO" }, until: { type: "string", description: "截止日期（含），YYYY-MM-DD 或 ISO" }, scope: { type: "string", enum: ["global", "workspace"] }, domain: { type: "string", enum: ["project", "preference", "knowledge"], description: "显式单域检索（覆盖常驻两域）" }, cross_domain: { type: "boolean", description: "显式跨域检索" } }, required: ["query"] } },
  { name: "store_memory", description: "创建提纯候选；必须提供 sourceRef 和 confidence，不会直接写入活跃记忆", inputSchema: { type: "object", properties: { content: { type: "string" }, kind: { type: "string", enum: ["term", "decision", "preference", "rule", "correction", "tool_fact", "checkpoint"] }, sourceRef: { type: "string", description: "原始事件或工具结果指针" }, sourceKind: { type: "string", enum: ["user_said", "assistant_said", "told", "imagined", "inferred", "tool"] }, confidence: { type: "number", minimum: 0, maximum: 1 }, situation: { type: "string" }, scope: { type: "string", enum: ["global", "workspace"] }, actor: { type: "string" } }, required: ["content", "sourceRef", "confidence"] } },
  { name: "list_candidates", description: "列出提纯候选；不读取原始事件正文", inputSchema: { type: "object", properties: { state: { type: "string", enum: ["candidate", "confirmed", "rejected", "conflict"] } } } },
  { name: "review_candidates", description: "按审阅状态列出候选摘要；默认只列待审，不读取原始事件正文", inputSchema: { type: "object", properties: { status: { type: "string", enum: ["pending", "deferred", "confirmed", "rejected", "conflict", "all"] } } } },
  { name: "candidate_source", description: "读取候选的来源摘要；只有显式 expand=true 才返回受字节预算限制的事件流", inputSchema: { type: "object", properties: { candidateId: { type: "string" }, expand: { type: "boolean" }, bytes: { type: "integer", minimum: 2000, maximum: 8000 } }, required: ["candidateId"] } },
  { name: "edit_candidate", description: "修改候选正文；原始 sourceRef 不可覆盖，修改后仍需确认", inputSchema: { type: "object", properties: { candidateId: { type: "string" }, content: { type: "string" }, actor: { type: "string" }, userConfirmed: { type: "boolean", description: "三域候选写操作必须显式传 true" } }, required: ["candidateId", "content"] } },
  { name: "defer_candidates", description: "暂缓候选审阅；不会激活候选", inputSchema: { type: "object", properties: { candidateIds: { type: "array", items: { type: "string" }, minItems: 1 }, actor: { type: "string" }, userConfirmed: { type: "boolean", description: "三域候选写操作必须显式传 true" } }, required: ["candidateIds"] } },
  { name: "resume_candidates", description: "恢复暂缓候选为待审；不会激活候选", inputSchema: { type: "object", properties: { candidateIds: { type: "array", items: { type: "string" }, minItems: 1 }, actor: { type: "string" }, userConfirmed: { type: "boolean", description: "三域候选写操作必须显式传 true" } }, required: ["candidateIds"] } },
  { name: "preview_candidate_confirmation", description: "对候选集合做完整确认预检并返回预览指纹；不激活候选", inputSchema: { type: "object", properties: { candidateIds: { type: "array", items: { type: "string" }, minItems: 1 } }, required: ["candidateIds"] } },
  { name: "confirm_candidates", description: "显式确认候选并批量物化为活跃记忆；推荐先预览，再传 previewHash，预览失效时整批拒绝", inputSchema: { type: "object", properties: { candidateIds: { type: "array", items: { type: "string" }, minItems: 1 }, all: { type: "boolean" }, previewHash: { type: "string", description: "preview_candidate_confirmation 返回的指纹；传入后启用严格预检" }, actor: { type: "string" }, userConfirmed: { type: "boolean", description: "三域候选写操作必须显式传 true" } } } },
  { name: "reject_candidates", description: "拒绝候选但保留候选和历史记录", inputSchema: { type: "object", properties: { candidateIds: { type: "array", items: { type: "string" }, minItems: 1 }, actor: { type: "string" }, userConfirmed: { type: "boolean", description: "三域候选写操作必须显式传 true" } }, required: ["candidateIds"] } },
  { name: "log_turn", description: "写强制入口：从 transcript 派生 daily 条目（幂等）", inputSchema: { type: "object", properties: { transcript: { type: "string" }, session: { type: "string" } }, required: ["transcript"] } },
  { name: "list_memories", description: "枚举旧 lane 与三域活跃记忆；默认常驻 project(workspace)+preference(global)", inputSchema: { type: "object", properties: { scope: { type: "string", enum: ["global", "workspace"] }, status: { type: "string", enum: VALID_STATUS }, domain: { type: "string", enum: ["project", "preference", "knowledge"] }, cross_domain: { type: "boolean" } } } },
  { name: "verify_memory", description: "全库审计报告（噪音率/索引一致性/待修条目）", inputSchema: { type: "object", properties: {} } },
  { name: "get_current_state", description: "读取跨窗口接力状态（目标/进度/决定/阻塞/下一步）", inputSchema: { type: "object", properties: {} } },
  { name: "get_recovery_context", description: "读取低 Token 回复规则与当前状态恢复胶囊", inputSchema: { type: "object", properties: {} } },
  {
    name: "update_current_state",
    description: "显式更新接力状态；必须携带当前 revision 防止覆盖其他 Agent",
    inputSchema: {
      type: "object",
      properties: {
        expectedRevision: { type: "integer", minimum: 0 },
        actor: { type: "string" },
        source: { type: "string" },
        patch: {
          type: "object",
          properties: {
            status: { type: "string", enum: ["active", "blocked", "paused", "completed"] },
            objective: { type: "string" },
            summary: { type: "string" },
            completed: { type: "array", items: { type: "string" } },
            nextActions: { type: "array", items: { type: "string" } },
            blockers: { type: "array", items: { type: "string" } },
            decisions: { type: "array", items: { type: "string" } },
            workingFiles: { type: "array", items: { type: "string" } },
            verification: { type: "array", items: { type: "string" } },
          },
          additionalProperties: false,
        },
      },
      required: ["expectedRevision", "patch"],
    },
  },
  { name: "memory_links", description: "双向链接·单节点出入边（superseded_by/supersedes/ref/referenced_by）；只读，无副作用", inputSchema: { type: "object", properties: { id: { type: "string", description: "记忆纸条 id（支持短 id 如 20260811-0007 或绝对路径，短 id 自动解析）" } }, required: ["id"] } },
  { name: "memory_refs", description: "双向链接·反向反查（谁取代了本节点 referenced_by）；只读，无副作用", inputSchema: { type: "object", properties: { id: { type: "string", description: "记忆纸条 id（支持短 id，自动解析）" } }, required: ["id"] } },
  { name: "memory_lineage", description: "双向链接·决策演变全链路（沿 supersede 展开，最新→最旧）；只读，无副作用", inputSchema: { type: "object", properties: { id: { type: "string", description: "记忆纸条 id（支持短 id，自动解析）" } }, required: ["id"] } },
  { name: "memory_graph", description: "双向链接·按实体（ref 值子串）反查相关纸条；只读，无副作用", inputSchema: { type: "object", properties: { entity: { type: "string", description: "实体关键字，如 <USER> 或 2026-08-13-007" } }, required: ["entity"] } },
];

function text(t, isError = false) {
  return { content: [{ type: "text", text: t }], isError };
}

// ---------- 会话开场自动注入（强执行，2026-08-12） ----------
// MCP 协议标准：initialize 响应的 instructions 字段会被客户端注入系统提示（不靠 Agent 自觉）。
// 每次 MCP 连接（= 每次会话开始）动态生成最新状态摘要，低 Token（~900B）。
function buildInstructions() {
  const parts = [];
  if (PROJECT_ERROR) parts.push(`项目身份错误：${PROJECT_ERROR.code || "PROJECT_INVALID"} ${PROJECT_ERROR.message}`);
  try {
    // P3-02（2026-12-01）：走 loadCurrentState，与快照/recall 同一权威读法。
    //   原先直接 JSON.parse 绕过校验，非法状态会被原样注入每次会话的系统提示。
    const projectId = PROJECT_BINDING?.bound ? PROJECT_BINDING.project.id : undefined;
    const st = loadCurrentState(ROOT, { projectId });
    if (st.present === false) {
      // 缺文件与"读到一份空状态"是两件事：前者必须显式报失败，不能伪装成 revision 0 的正常接力。
      parts.push("接力状态读取失败: 实例尚未建立状态文件");
    } else if (st.invalid) {
      parts.push(`接力状态非法，已拒绝注入: ${st.invalid.join("; ").slice(0, 160)}`);
    } else {
      parts.push(st.revision === 0 && !st.objective && !st.summary
        ? "接力状态尚未建立（revision 0）"
        : `【宇宙幻影接力状态 revision ${st.revision}】`);
      // 2026-12-02：改走唯一渲染器，取消“只取 2 条”与“决定塞入常驻”。
      const block = renderStateBlock(st, { quota: 700, sections: ["nextActions", "blockers", "completed"], freshness: true, root: ROOT, project: PROJECT_BINDING || { bound: false } });
      if (block.text) parts.push(block.text);
    }
  } catch (error) {
    parts.push(`接力状态读取失败: ${String(error.message || error).slice(0, 160)}`);
  }
  // Coverage writes local history; skip it unless this session may write.
  if (!writeGate().ok) return parts.join("\n");
  try {
    const r = spawnSync(NODE, ["--experimental-sqlite", EVENTS, "coverage", "--root", ROOT], { encoding: "utf8", timeout: 20000 });
    if (r.status !== 0 || r.error) {
      parts.push(`吸收覆盖率读取失败: ${String(r.error?.message || r.stderr || `退出码 ${r.status}`).trim().replace(/\s+/g, " ").slice(0, 160)}`);
    } else {
      const raw = (r.stdout || "").split("\n").filter(Boolean).pop() || "";
      const j = JSON.parse(raw);
      if (!Number.isFinite(j.aligned) || !Number.isFinite(j.checked) || !Array.isArray(j.gaps)) throw new Error("覆盖率输出缺少完整字段");
      const bad = j.gaps.filter(g => g.gap !== null && g.gap > 1).map(g => `${g.name}(${g.gap})`).join("、");
      parts.push(`吸收: ${j.aligned}/${j.checked} 源对齐${bad ? `；缺口 ${bad}` : ""}`);
    }
  } catch (error) {
    parts.push(`吸收覆盖率读取失败: ${String(error.message || error).slice(0, 160)}`);
  }
  // daily/events are evidence-layer data. MCP initialize is a default system-prompt
  // surface, so it must not replay raw user decisions before candidate confirmation.
  return parts.join("\n");
}

function handle(method, params, id) {
  try {
    switch (method) {
      case "initialize":
        return { jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion || "2024-11-05", capabilities: { tools: {} }, instructions: buildInstructions(), serverInfo: { name: "cosmic-phantom-mcp", version: "3.0.0" } } };
      case "tools/list": {
        const gate = writeGate();
        return { jsonrpc: "2.0", id, result: { tools: gate.ok ? TOOLS : TOOLS.filter(tool => !WRITE_TOOLS.has(tool.name)) } };
      }
      case "tools/call": {
        const name = params?.name, args = params?.arguments || {};
        let result;
        if (WRITE_TOOLS.has(name)) {
          const gate = writeGate();
          if (!gate.ok) return { jsonrpc: "2.0", id, result: text(JSON.stringify({ ok: false, code: gate.code || "AUTH_REQUIRED", error: gate.error || "私有实例需要授权" }), true) };
        }
        if (name === "recall_memory") result = recallMemory(args);
        else if (name === "store_memory") result = storeMemory(args);
        else if (name === "list_candidates") result = listCandidatesTool(args);
        else if (name === "review_candidates") result = reviewCandidatesTool(args);
        else if (name === "candidate_source") result = candidateSourceTool(args);
        else if (name === "edit_candidate") result = editCandidateTool(args);
        else if (name === "defer_candidates") result = reviewStatusTool(args, "defer");
        else if (name === "resume_candidates") result = reviewStatusTool(args, "resume");
        else if (name === "preview_candidate_confirmation") result = previewCandidateConfirmationTool(args);
        else if (name === "confirm_candidates") result = confirmCandidatesTool(args);
        else if (name === "reject_candidates") result = rejectCandidatesTool(args);
        else if (name === "log_turn") result = logTurn(args);
        else if (name === "list_memories") result = listMemories(args);
        else if (name === "verify_memory") result = verifyMemory(args);
        else if (name === "get_current_state") result = getCurrentState();
        else if (name === "get_recovery_context") result = getRecoveryContext();
        else if (name === "update_current_state") result = updateCurrentStateTool(args);
        else if (name === "memory_links") result = memoryLinks(args);
        else if (name === "memory_refs") result = memoryRefs(args);
        else if (name === "memory_lineage") result = memoryLineage(args);
        else if (name === "memory_graph") result = memoryGraph(args);
        else result = text(`未知工具 ${name}`, true);
        return { jsonrpc: "2.0", id, result };
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      default:
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `未知方法 ${method}` } };
    }
  } catch (e) {
    return { jsonrpc: "2.0", id, error: { code: -32603, message: String(e.message || e) } };
  }
}

// 逐行读 stdin（MCP stdio 传输：每条消息一行 JSON）
import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const t = line.trim();
  if (!t) return;
  let msg;
  try { msg = JSON.parse(t); } catch { return; }
  if (msg.method === "notifications/initialized" || msg.method === "notifications/cancelled") return;  // 通知无响应
  const resp = handle(msg.method, msg.params, msg.id);
  if (resp) process.stdout.write(JSON.stringify(resp) + "\n");
});
rl.on("close", () => process.exit(0));
