#!/usr/bin/env node
/**
 * lib/todo-render.js — 待办段的注入渲染（只拼文本，不读库）
 *
 * 输入是 todo-view.js 的视图，输出一段带预算的文本。
 * 截断顺序：先砍焦点条目（从末位往前），计数和全量指针永远保留。
 * 失败口径：视图为空或全关时返回空串，调用方不显示空段。
 */

const DEFAULT_QUOTA = 420;

function byteLen(value) {
  return Buffer.byteLength(String(value));
}

function truncateUtf8(value, maxBytes) {
  const text = String(value);
  if (byteLen(text) <= maxBytes) return text;
  let low = 0, high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (byteLen(text.slice(0, middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, low);
}

export function clipTitle(value, maxChars = 30) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  return chars.length <= maxChars ? text : `${chars.slice(0, maxChars - 1).join("")}…`;
}

/**
 * @param {{counts:{open:number,byPriority:Record<string,number>}, focus:Array<{key:string,title:string}>, errors:Array, orphans:Array}} view
 * @returns {{text:string, omitted:string[], bytes:number}}
 */
export function renderTodoBlock(view, options = {}) {
  const quota = Number.isFinite(options.quota) ? Math.max(120, options.quota) : DEFAULT_QUOTA;
  const escape = typeof options.escape === "function" ? options.escape : (value) => String(value ?? "");
  const open = Number(view?.counts?.open || 0);
  if (!open) return { text: "", omitted: [], bytes: 0 };

  const byPriority = view.counts.byPriority || {};
  const p0 = byPriority.P0 || 0, p1 = byPriority.P1 || 0, p2 = byPriority.P2 || 0;
  const rest = Math.max(0, open - p0 - p1 - p2);
  const head = `待办: ${open} 项未完成（P0 ${p0} / P1 ${p1} / P2 ${p2}${rest ? ` / 其他 ${rest}` : ""}）`;
  const tail = `全量: node todo-view.js`;
  const wrapper = (lines) => `<todo-state source="cosmic-phantom" count="${open}">\n${lines.join("\n")}\n</todo-state>`;

  const omitted = [];
  const warnings = [];
  if (Array.isArray(view.errors) && view.errors.length) warnings.push(`⚠️ ${view.errors.length} 条解析异常`);
  if (Array.isArray(view.orphans) && view.orphans.length) warnings.push(`⚠️ ${view.orphans.length} 条父项缺失`);

  const fixed = [head, ...warnings, tail];
  const reserve = byteLen(wrapper(fixed)) + 1;
  const focusLines = [];
  const focus = Array.isArray(view.focus) ? view.focus : [];
  for (const item of focus) {
    const line = `- ${escape(item.key)} ${escape(clipTitle(item.title))}`;
    const candidate = wrapper([head, ...warnings, "焦点:", ...focusLines, line, tail]);
    if (byteLen(candidate) <= quota) focusLines.push(line);
    else omitted.push(item.key);
  }

  let lines = [head, ...warnings];
  if (focusLines.length) lines.push("焦点:", ...focusLines);
  else if (focus.length) lines.push(`焦点: 已省略 ${focus.length} 条（超预算）`);
  else lines.push("焦点: 无");
  lines.push(tail);

  let text = wrapper(lines);
  if (byteLen(text) > quota) text = truncateUtf8(text, quota);
  return { text, omitted, bytes: byteLen(text) };
}