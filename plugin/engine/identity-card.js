import { existsSync, readFileSync } from "node:fs";
import { listMemoryEntries, visibleLegacyEntries } from "./memory-retrieval.js";
import { join } from "node:path";
import { loadCurrentState } from "./current-state.js";
import { renderStateBlock } from "./lib/state-render.js";
import { loadInjectConfig } from "./inject-config.js";
// 可选模块（P3-02R/P2-04 沙箱兼容）：测试沙箱可能只复制部分依赖；缺失时降级（无待办段、门禁内联回退），不崩。
//   生产与完整沙箱仍加载共享模块（单一实现）；回退逻辑与 lib/policy-render.js 逐字一致。
let loadTodoView = () => ({ counts: { open: 0, byPriority: {} }, focus: [], errors: [], orphans: [] });
let renderTodoBlock = () => ({ text: "", omitted: [], bytes: 0 });
let renderPolicyGate = (policy, options = {}) => {
  const escape = typeof options.escape === "function" ? options.escape : (v) => String(v ?? "");
  const p = policy && typeof policy === "object" ? policy : {};
  const lines = ["回复门禁:", escape(p.opening || "先复述理解并确认，再给结论。")];
  const rules = Array.isArray(p.rules) ? p.rules.map((r, i) => `${i + 1}.${escape(r)}`).join("\n") : "";
  if (rules) lines.push(rules);
  if (Array.isArray(p.forbidden) && p.forbidden.length) lines.push(`禁用词: ${escape(p.forbidden.join(" / "))}`);
  return lines.join("\n");
};
try { ({ loadTodoView } = await import("./todo-view.js")); } catch {}
try { ({ renderTodoBlock } = await import("./lib/todo-render.js")); } catch {}
try { ({ renderPolicyGate } = await import("./lib/policy-render.js")); } catch {}

function escapeXml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function truncateUtf8(value, maxBytes) {
  if (Buffer.byteLength(value) <= maxBytes) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(value.slice(0, middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return value.slice(0, low);
}

function compactLines(value, maxBytes) {
  const text = String(value ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) return "";
  const lines = text.split("\n").filter(line => line.trim() && !line.startsWith("#") && !line.startsWith(">"));
  return truncateUtf8(lines.join("\n"), maxBytes);
}

// 状态段按优先级截断：下一步 > 阻塞 > 决定；summary 最后裁。
// 字段内按条保留：nextActions 第一条永远优先装入（F3 截断语义）。
// 2026-12-02：状态块改由 lib/state-render.js 统一渲染。
//   原实现固定取 nextActions≤4 / blockers≤3 / decisions≤2，预算充足也在丢，且丢弃信息不外传。

// 默认身份卡只读取人工维护的画像、结构化接力状态和已确认活跃卡。
// daily 是原始/派生证据层，不能因为“最近”就绕过候选确认门进入默认上下文。
function activeMemoryBlock(root, scope) {
  const memoryDir = join(root, "memories");
  if (!existsSync(memoryDir)) return "";
  try {
    const lines = [];
    const entries = visibleLegacyEntries(root, listMemoryEntries(memoryDir));
    for (const entry of entries) {
      if (entry.meta?.status !== "🟢当前") continue;
      if ((entry.meta.scope || "global") !== scope) continue;
      const body = entry.raw.replace(/^---[\s\S]*?---\s*/, "");
      const first = body.split("\n").map(line => line.trim()).find(Boolean);
      if (first) lines.push(`- ${escapeXml(truncateUtf8(first, 140))}`);
    }
    return lines.slice(-6).join("\n");
  } catch (error) {
    return `<!-- identity-card-error: active memories unavailable: ${escapeXml(error.message || error)} -->`;
  }
}

function policyBlock(root, quota = 520) {
  try {
    const policy = JSON.parse(readFileSync(join(root, "reply-policy.json"), "utf8").replace(/^\uFEFF/, ""));
    // P3-02R：门禁单一渲染，与 cmdRecall 共用 lib/policy-render.js
    return truncateUtf8(renderPolicyGate(policy, { escape: escapeXml }), quota);
  } catch (error) {
    return `<!-- identity-card-error: reply-policy unavailable: ${escapeXml(error.message || error)} -->`;
  }
}

// 不再从 daily 提取“最近工作”。当前工作只能经 current-state 显式接力，
// 长期信息只能经用户确认后的 activeMemoryBlock 进入身份卡。

function profileBlock(root, quota = 400) {
  const file = join(root, "MEMORY.md");
  if (!existsSync(file)) return "";
  try { return compactLines(readFileSync(file, "utf8"), quota); }
  catch (error) { return `<!-- identity-card-error: MEMORY.md unavailable: ${escapeXml(error.message || error)} -->`; }
}

export function buildIdentityCard(root, options = {}) {
  const config = loadInjectConfig(root);
  const budget = Number(options.maxBytes || config.identityCardBytes);
  const state = loadCurrentState(root);
  const errors = [];
  const head = `<identity-card source="cosmic-phantom" state-revision="${state.revision}">\n`;
  // 权威声明（2026-12-07）：压缩后模型会同时看到摘要和注入块；不声明优先级就会双真源摇摆。
  const authority = "权威声明: 本块来自磁盘真源；与对话摘要冲突时以本块为准，摘要只作背景。";
  const tail = "\n</identity-card>\n";
  const available = Math.max(200, budget - Buffer.byteLength(head + tail));

  // 门禁全文和状态更新义务是刚性块；画像、状态、最近工作、今日索引按剩余预算等比缩放。
  // 这样规则增加时不会被固定 policy 配额静默截断。
  const policy = policyBlock(root, Number.MAX_SAFE_INTEGER);
  if (policy.includes("identity-card-error")) errors.push(policy);
  const obligation = `会话收尾: 如工作状态变化，必须调用 update_current_state，expectedRevision=${state.revision}。`;
  const flexible = { profile: 350, state: 600, todo: 420, active: 520 };

  // 待办视图只读一次：二分预算会重复拼文本，但不能再扫一遍实体库。失败 fail-open。
  let todoView = null;
  if (options.includeTodo !== false) {
    try { todoView = loadTodoView(root); }
    catch (error) { errors.push(`<!-- identity-card-error: todo view unavailable: ${escapeXml(error.message || error)} -->`); }
  }

  const activeMemory = activeMemoryBlock(root, options.scope || "global");
  const buildBody = (scale) => {
    const quotas = {};
    for (const [key, value] of Object.entries(flexible)) quotas[key] = Math.floor(value * scale);
    const profile = profileBlock(root, quotas.profile);
    const stateBlock = options.includeState === false ? { text: "", omitted: [] } : renderStateBlock(state, {
      quota: quotas.state,
      sections: ["nextActions", "doNot", "blockers", "completed"],
      escape: escapeXml, freshness: true, root,
    });
    const active = truncateUtf8(activeMemory, quotas.active);
    const todoBlock = todoView ? renderTodoBlock(todoView, { quota: quotas.todo, escape: escapeXml }) : { text: "", omitted: [] };
    const body = [
      profile ? `用户画像:\n${profile}` : "",
      policy,
      authority,
      stateBlock.text,
      todoBlock.text,
      obligation,
      active ? `已确认活跃记忆:\n${active}` : "",
    ].filter(Boolean).join("\n\n");
    return { body, stateBlock, todoBlock };
  };

  let low = 0, high = 1, selected = buildBody(0);
  // 2026-08-17 修复：high 硬编码 1 导致预算提升时 flexible 配额永不增长（state 永远只分 600B，
  //   状态装不下 → stateTruncated 顽固；3000→6000 预算实际无效）。改为随预算动态：
  //   scale 上限 = 可用空间 / flexible 满额（预算越大，flexible 越能放大）
  const flexibleTotal = Object.values(flexible).reduce((a, b) => a + b, 0);
  high = Math.max(1, available / Math.max(1, flexibleTotal));
  for (let i = 0; i < 20; i += 1) {
    const middle = (low + high) / 2;
    const candidate = buildBody(middle);
    if (Buffer.byteLength(candidate.body) <= available) { low = middle; selected = candidate; }
    else high = middle;
  }
  let { body, stateBlock, todoBlock } = selected;
  if (Buffer.byteLength(policy) > available) {
    errors.push("<!-- identity-card-error: reply policy exceeds identity card budget -->");
    body = truncateUtf8(policy, available);
  }

  return {
    text: head + body + tail,
    stateRevision: state.revision,
    budget,
    bytes: Buffer.byteLength(head + body + tail),
    truncated: Buffer.byteLength(body) > available,
    stateTruncated: stateBlock.omitted.length > 0,
    stateOmitted: stateBlock.omitted,
    todoTruncated: (todoBlock?.omitted || []).length > 0,
    todoOmitted: todoBlock?.omitted || [],
    todoBytes: Buffer.byteLength(todoBlock?.text || ""),
    errors,
  };
}
