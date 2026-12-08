/**
 * lib/state-render.js — 接力状态的唯一渲染实现（2026-12-02）
 *
 * 病根：同一份 state 曾由五处各自拼装（身份卡 / 恢复胶囊 / MCP 开场 / AGENTS.md 快照 / recall），
 *   字段子集不同、截断口径不同，且固定取前 N 条（预算充足也在丢）。
 * 本模块只做一件事：把 state 变成有界文本，并**如实报告省略了什么**。
 *
 * 规则：
 *   1. 列表按条装；装不下就整条丢，绝不切半行。
 *   2. 丢了几条、属于哪一段，必须回到调用方，并由本模块写进输出尾部。
 *   3. 启用 freshness 时，超 TTL 或缺时间戳的条目就地标注。
 *   4. 零依赖叶子：只碰 fs / path / state-contract，避免与 current-state.js 形成环。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { STATE_TTL_DAYS, stateItemKey } from "./state-contract.js";

export const STATE_SECTIONS = [
  { key: "nextActions", label: "下一步" },
  // 禁止/已否决清单（2026-12-07，T3 实证）：压缩后新会话对“不许做什么”只能答 UNKNOWN。
  //   放在 blockers 前、nextActions 后：先知道要做什么，再知道不能碰什么。
  { key: "doNot", label: "禁止" },
  { key: "blockers", label: "阻塞" },
  { key: "completed", label: "已完成" },
  { key: "decisions", label: "决定" },
  { key: "verification", label: "验证" },
  { key: "workingFiles", label: "工作文件" },
];
// 默认即“常驻集合”：不含 decisions。要全量必须显式 sections:"all"。
const DEFAULT_SECTIONS = ["nextActions", "doNot", "blockers", "completed", "verification", "workingFiles"];

const escapeXml = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const byteLen = (value) => Buffer.byteLength(value, "utf8");

export function loadStateTimestamps(root, projectId) {
  // 状态按项目分片后，时间戳也分片；没有项目文件时回落旧单文件。
  if (projectId) {
    try { return JSON.parse(readFileSync(join(root, "state-timestamps", `${projectId}.json`), "utf8")); } catch { /* 回落到旧文件 */ }
  }
  try { return JSON.parse(readFileSync(join(root, "state-timestamps.json"), "utf8")); } catch { return {}; }
}

export function stateAgeDays(updatedAt, now = Date.now()) {
  const stamp = Date.parse(updatedAt || "");
  if (!Number.isFinite(stamp)) return null;
  return Math.max(0, Math.floor((now - stamp) / 86400000));
}

function itemAge(timestamps, field, item, now) {
  const raw = timestamps?.[stateItemKey(field, item)];
  const stamp = Date.parse(raw || "");
  if (!Number.isFinite(stamp)) return null;
  return Math.max(0, Math.floor((now - stamp) / 86400000));
}

function freshnessLabel(field, item, timestamps, now) {
  if (!timestamps) return "";
  // doNot 是常驻约束，没有 TTL 也没有“重新确认”语义；给它标「无时间戳」只会刷屏（T3 实证）。
  if (field === "doNot") return "";
  const age = itemAge(timestamps, field, item, now);
  const limit = STATE_TTL_DAYS[field];
  if (age === null) return " ⚠️ 无时间戳";
  if (Number.isFinite(limit) && age >= limit) {
    return field === "blockers" ? ` ⚠️ 阻塞 ${age} 天` : ` ⚠️ ${age} 天未确认`;
  }
  return "";
}

function footerText(omitted, hint = "current-state.js show") {
  if (!omitted.length) return "";
  const parts = omitted.map(entry => `${entry.label} ${entry.count} 条`);
  return `[省略] ${parts.join(" / ")} 未注入；展开: ${hint}`;
}

/**
 * 把 state 渲染成有界文本。
 * @returns {{text:string, omitted:Array<{section:string,label:string,count:number,total:number}>, bytes:number}}
 */
export function renderStateBlock(state, options = {}) {
  const quota = Number.isFinite(options.quota) ? Math.max(0, options.quota) : 3072;
  // "all" = 全部字段；"resident" = 除决定外的常驻字段（决定默认不进常驻注入）。
  const keys = options.sections === "all"
    ? STATE_SECTIONS.map(section => section.key)
    : options.sections === "resident"
      ? STATE_SECTIONS.map(section => section.key).filter(key => key !== "decisions")
      : Array.isArray(options.sections) && options.sections.length ? options.sections : DEFAULT_SECTIONS;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const timestamps = options.freshness ? (options.timestamps || loadStateTimestamps(options.root || ".")) : null;
  const hint = options.expandHint || "current-state.js show";
  const safe = options.escape || escapeXml;
  // 标签风格：identity/快照用人读中文；resume/机器消费者保持原字段名，避免破坏既有输出契约。
  const rawLabels = options.labels === "raw";
  const labelOf = (meta) => rawLabels ? meta.key : meta.label;

  const header = [];
  if (state.status) header.push({ section: "status", label: "状态", line: `status: ${safe(state.status)}` });
  if (state.objective) header.push({ section: "objective", label: "目标", line: `objective: ${safe(state.objective)}` });
  if (state.summary) header.push({ section: "summary", label: "摘要", line: `summary: ${safe(state.summary)}` });
  // 完成判定/验证方式（2026-12-07）：压缩后新会话要知道“做到什么算完”和“怎么证明”，
  //   否则只能答 UNKNOWN（T2 实证 5 题里的 2 题）。
  if (state.doneWhen) header.push({ section: "doneWhen", label: "完成判定", line: `完成判定: ${safe(state.doneWhen)}` });
  if (state.verifyCmd) header.push({ section: "verifyCmd", label: "验证方式", line: `验证方式: ${safe(state.verifyCmd)}` });
  const age = stateAgeDays(state.updatedAt, now);
  if (state.updatedAt) {
    const label = rawLabels ? "updated" : "更新";
    header.push({
      section: "updatedAt", label: rawLabels ? "updatedAt" : "更新时间",
      line: `${label}: ${state.updatedAt}${age === null ? " ⚠️ 时间不可解析" : age > 0 ? `（${age} 天前）` : "（今天）"}`,
    });
  }

  const groups = keys.map(key => {
    const meta = STATE_SECTIONS.find(section => section.key === key) || { key, label: key };
    const values = Array.isArray(state[key]) ? state[key].map(item => String(item ?? "")) : [];
    return { ...meta, values };
  });

  function pack(reserve) {
    const entries = [];
    const omitted = [];
    const addOmitted = (section, label, count, total) => {
      const existing = omitted.find(item => item.section === section);
      if (existing) existing.count += count;
      else omitted.push({ section, label, count, total });
    };
    let used = 0;
    const fits = (line) => used + byteLen(line) + 1 + reserve <= quota;
    for (const field of header) {
      if (fits(field.line)) { entries.push({ line: field.line, section: field.section, label: field.label }); used += byteLen(field.line) + 1; }
      else addOmitted(field.section, field.label, 1, 1);
    }
    for (const group of groups) {
      if (!group.values.length) continue;
      let kept = 0;
      const titleLine = `${labelOf(group)}:`;
      const probe = (value) => `- ${safe(value)}${freshnessLabel(group.key, value, timestamps, now)}`;
      let titleUsed = false;
      for (const value of group.values) {
        const line = probe(value);
        const extra = titleUsed ? byteLen(line) + 1 : byteLen(titleLine) + 1 + byteLen(line) + 1;
        if (used + extra + reserve > quota) break;
        if (!titleUsed) { entries.push({ line: titleLine, section: group.key, label: labelOf(group) }); used += byteLen(titleLine) + 1; titleUsed = true; }
        entries.push({ line, section: group.key, label: labelOf(group) }); used += byteLen(line) + 1; kept += 1;
      }
      if (kept < group.values.length) addOmitted(group.key, labelOf(group), group.values.length - kept, group.values.length);
    }
    return { entries, omitted, used };
  }

  // 先按无页脚装；若确有省略，则固定点迭代预留页脚空间（页脚长度随省略项变化）。
  let result = pack(0);
  if (result.omitted.length) {
    for (let i = 0; i < 4; i += 1) {
      const reserve = byteLen(footerText(result.omitted, hint)) + 1;
      const next = pack(reserve);
      const nextFooterLen = byteLen(footerText(next.omitted, hint)) + 1;
      result = next;
      if (nextFooterLen <= reserve) break;
    }
    // 最终保证：页脚装不下就从尾部整条回退，并计入对应段落的省略数。
    let footer = footerText(result.omitted, hint);
    while (result.entries.length && result.used + byteLen(footer) + 1 > quota) {
      const removed = result.entries.pop();
      result.used -= byteLen(removed.line) + 1;
      const existing = result.omitted.find(item => item.section === removed.section);
      if (existing) existing.count += 1;
      else result.omitted.push({ section: removed.section, label: removed.label, count: 1, total: 1 });
      footer = footerText(result.omitted, hint);
    }
    if (footer && result.used + byteLen(footer) + 1 <= quota) {
      result.entries.push({ line: footer, section: "omitted", label: "省略" });
      result.used += byteLen(footer) + 1;
    } else if (byteLen(footer) + 1 > quota) {
      // 连完整页脚都装不下：至少给出省略事实与展开路径，不能静默。
      const compact = `[省略] 展开: ${hint}`;
      const onlyHint = `展开: ${hint}`;
      if (byteLen(compact) + 1 <= quota) result.entries = [{ line: compact, section: "omitted", label: "省略" }];
      else if (byteLen(onlyHint) + 1 <= quota) result.entries = [{ line: onlyHint, section: "omitted", label: "省略" }];
      else result.entries = [];
    }
  }

  const text = result.entries.map(entry => entry.line).join("\n");
  return { text, omitted: result.omitted, bytes: byteLen(text) };
}