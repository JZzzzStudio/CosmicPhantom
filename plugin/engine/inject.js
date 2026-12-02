#!/usr/bin/env node
/**
 * inject.js — 读强制：代码检索 + 预注入（模型无选择）
 *
 * 用法:
 *   node inject.js --hint "<当前上下文关键词>" [--top 3] [--bytes 2048]
 *
 * 输出: 固定格式注入块 <memory-injected>...</memory-injected>
 * 语义: fail-open——任何异常输出空块，进程退出码 0，绝不阻塞主流程
 *
 * 吸收点 C（TencentDB Agent Memory 实测）：文档数 <10 时 IDF 失真（每词都显稀有），
 * 放弃 IDF 直接按 TF 排序——东西少时用笨办法反而更准。
 */
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { renderRecovery, renderRecoveryReport } from "./resume-context.js";
import { buildIdentityCard } from "./identity-card.js";
import { loadInjectConfig } from "./inject-config.js";
import { projectFromArgs } from "./lib/project.js";
import { retrieveMemories, retrieveMemoriesHybrid, truncateUtf8 } from "./memory-retrieval.js";

// K17/K18 同族补丁：支持 --root（INSTALL §4.1"所有脚本支持 --root"契约一致化）
const rootIndex = process.argv.indexOf("--root");
const ROOT = (rootIndex >= 0 && process.argv[rootIndex + 1]) || process.env.CP_ROOT || join(homedir(), ".cosmic-phantom");
const MEM_DIR = join(ROOT, "memories");

const INJECT_BLOCK = (items, meta, memoryBytes) => {
  const head = `<memory-injected source="cosmic-phantom" count="${items.length}">\n${meta || ""}`;
  const tail = "\n（如需更多相关记忆，可用 search 命令扩大检索）\n</memory-injected>\n";
  const budget = Math.max(0, memoryBytes - Buffer.byteLength(head + tail));
  const inner = truncateUtf8(items.map(i => `- [${i.status}${i.domain ? `|${i.domain}` : ""}] ${i.title} (${i.path})\n  ${i.snippet}`).join("\n"), budget);
  return head + inner + tail;
};

// §4.6 心跳（镜像最近时间）+ §3.1 ④ 最近日志摘要（压缩恢复兜底）：fail-open，失败返回空串
function buildMeta() {
  try {
    const parts = [];
    const lm = join(ROOT, "backup", "last-mirror.txt");
    if (existsSync(lm)) parts.push(`（系统心跳：镜像 ${readFileSync(lm, "utf8").trim()}）`);
    // daily/events are evidence-layer data. Never copy even session headings into the
    // default injection block; explicit expand remains the evidence access path.
    return parts.length ? parts.join("\n") + "\n" : "";
  } catch { return ""; }
}

function verify() {
  const config = loadInjectConfig(ROOT);
  const card = buildIdentityCard(ROOT);
  const recovery = renderRecovery(ROOT, config.recoveryBytes);
  const report = {
    ok: card.bytes <= card.budget && card.errors.length === 0 && Buffer.byteLength(recovery) <= config.recoveryBytes,
    identityCard: { bytes: card.bytes, budget: card.budget, stateRevision: card.stateRevision, truncated: card.truncated, stateTruncated: card.stateTruncated, errors: card.errors },
    recoveryBytes: Buffer.byteLength(recovery),
    configErrors: config.errors,
  };
  // 预算告警消费方（2026-08-17）：warn/truncated 落 stderr，跑 inject 的 Agent 必见（此前 warn 字段无人消费，静默降级）
  if (card.truncated || card.stateTruncated) {
    process.stderr.write(`⚠️ 身份卡截断（bytes ${card.bytes}/${card.budget}，truncated=${card.truncated} stateTruncated=${card.stateTruncated}）——profile/recent 被缩放，最近工作可能缺失；考虑精简 reply-policy/状态摘要\n`);
  } else if (card.bytes > card.budget * config.warnAt) {
    process.stderr.write(`⚠️ 身份卡接近预算（${card.bytes}/${card.budget}B，warnAt ${config.warnAt}）——随内容增长将触发截断\n`);
  }
  if (Buffer.byteLength(recovery) > config.recoveryBytes * config.warnAt) {
    process.stderr.write(`⚠️ 恢复胶囊接近预算（${Buffer.byteLength(recovery)}/${config.recoveryBytes}B）\n`);
  }
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  process.exitCode = report.ok ? 0 : 1;
}

function reportUsage() {
  const config = loadInjectConfig(ROOT);
  const card = buildIdentityCard(ROOT);
  const recovery = renderRecovery(ROOT, config.recoveryBytes);
  const cardWarn = card.bytes > card.budget * config.warnAt;
  const recWarn = Buffer.byteLength(recovery) > config.recoveryBytes * config.warnAt;
  if (cardWarn || recWarn) {
    process.stderr.write(`⚠️ 注入预算告警：身份卡 ${card.bytes}/${card.budget}B${cardWarn ? " ⚠️接近上限" : ""}；恢复 ${Buffer.byteLength(recovery)}/${config.recoveryBytes}B${recWarn ? " ⚠️接近上限" : ""}\n`);
  }
  process.stdout.write(JSON.stringify({
    identityCard: { bytes: card.bytes, budget: card.budget, warn: card.bytes > card.budget * config.warnAt },
    recovery: { bytes: Buffer.byteLength(recovery), budget: config.recoveryBytes, warn: Buffer.byteLength(recovery) > config.recoveryBytes * config.warnAt },
    memory: { budget: config.memoryBytes, top: config.memoryTop, warnAt: config.warnAt },
    configErrors: config.errors,
  }, null, 2) + "\n");
}

function escapeXmlLens(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function main() {
  const args = process.argv.slice(2);
  const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const hint = get("--hint") || "";
  const lens = get("--lens") || "";
  const scope = get("--scope");
  if (args.includes("--scope") && !["global", "workspace"].includes(scope)) {
    process.stderr.write("--scope 仅支持 global 或 workspace\n");
    process.exitCode = 1;
    return;
  }
  let projectBinding;
  try { projectBinding = projectFromArgs(ROOT, args); }
  catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, code: error.code || "PROJECT_INVALID", error: String(error.message || error), ...(error.available ? { available: error.available } : {}) }, null, 2) + "\n");
    process.exitCode = 1;
    return;
  }
  const identityOptions = { scope: scope || ((get("--domain") || args.includes("--cross-domain")) ? "workspace" : "global"), project: projectBinding };
  const config = loadInjectConfig(ROOT);
  const topValue = Number(get("--top"));
  const top = Number.isInteger(topValue) && topValue > 0 ? Math.min(topValue, 50) : config.memoryTop;

  if (args.includes("--verify")) { verify(); return; }
  if (args.includes("--report")) { reportUsage(); return; }

  const query = hint || lens || "当前工作";
  const opts = {
    memoryDir: MEM_DIR,
    root: ROOT,
    domain: get("--domain"),
    crossDomain: args.includes("--cross-domain"),
    scope,
    top,
    snippetBytes: Math.max(160, Math.floor(config.memoryBytes / Math.max(1, top))),
  };
  // 混合检索（2026-08-13）：向量层就绪自动启用；null/异常回退纯 BM25（top-level await）
  const hybrid = args.includes("--bm25-only") ? Promise.resolve(null) : retrieveMemoriesHybrid(query, opts);
  hybrid.then(result => renderInject(result || retrieveMemories(query, opts)))
    .catch(() => renderInject(retrieveMemories(query, opts)));

  function renderInject(result) {
    try {
      if (result.domain_fallback) process.stderr.write(`⚠️ 三域检索已回退到旧记忆（${result.domain_fallback.reason}）\n`);
      // 2026-12-02（P2）：同一次输出只留一份。门禁归身份卡，状态/来源新鲜度归恢复胶囊。
      const card = buildIdentityCard(ROOT, { ...identityOptions, includeState: false });
      const recovery = renderRecoveryReport(ROOT, config.recoveryBytes, { includePolicy: false, project: projectBinding });
      // 2026-12-02：省略必须外报。原先丢弃项算完即弃，调用方无从知道少了什么。
      const omitted = [...(card.stateOmitted || []), ...(recovery.omitted || [])];
      if (omitted.length) {
        const detail = omitted.map(item => `${item.label} ${item.count} 条`).join(" / ");
        process.stderr.write(`⚠️ 注入省略：${detail}；展开：memory-cli.js current show\n`);
      }
      const items = result.results.map(item => ({ status: item.status, title: item.title, path: item.path, snippet: item.snippet, domain: item.meta?.lane === "domain" ? item.meta.domain : undefined }));
      const memoryBlock = INJECT_BLOCK(items, buildMeta(), config.memoryBytes);
      const lensBlock = lens
        ? `<task-lens task="${escapeXmlLens(lens)}">\n围绕当前任务推进；回复门禁与接力状态必须遵守，不要遗忘近期工作。\n</task-lens>\n`
        : "";
      // 预算告警（2026-08-17）：默认文本模式也落 stderr（Agent 跑 inject 必见，不再静默降级）
      if (card.truncated || card.stateTruncated) {
        process.stderr.write(`⚠️ 身份卡截断（bytes ${card.bytes}/${card.budget}，truncated=${card.truncated} stateTruncated=${card.stateTruncated}）——profile/recent 被缩放；考虑精简 reply-policy/状态摘要\n`);
      } else if (card.bytes > card.budget * config.warnAt) {
        process.stderr.write(`⚠️ 身份卡接近预算（${card.bytes}/${card.budget}B，warnAt ${config.warnAt}）\n`);
      }
      if (recovery.bytes > config.recoveryBytes * config.warnAt) {
        process.stderr.write(`⚠️ 恢复胶囊接近预算（${recovery.bytes}/${config.recoveryBytes}B）\n`);
      }
      process.stdout.write(`${card.text}\n${lensBlock}${recovery.text}\n${memoryBlock}`);
    } catch (error) {
      const card = buildIdentityCard(ROOT, { ...identityOptions, includeState: false });
      process.stdout.write(`${card.text}\n<!-- inject-error: ${String(error.message || error).replace(/</g, "&lt;")} -->\n`);
    }
  }
}
main();
