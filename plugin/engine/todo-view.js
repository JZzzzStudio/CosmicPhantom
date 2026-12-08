#!/usr/bin/env node
/**
 * todo-view.js — 待办视图（只派生，不写）
 *
 * 真源 = project 域里的待办实体（2026-12-04 由 pro/cp-backlog-20261203.md 落库）。
 * 本模块把实体正文解析成结构化视图，供注入块、CLI、MCP 共用。
 *
 * 正文约定（落库时固定，改格式要同步改这里和测试）:
 *   # [待办] <编号> <标题>
 *   编号：<编号>
 *   父项：<编号>        （可选）
 *   优先级：P0|P1|P2|P3|待定|暂缓|运营
 *   状态：未完成|进行中|待裁决|暂缓
 *   子项：N 条          （可选）
 *   来源：<path>
 *
 * 解析失败不抛：进 view.errors / view.orphans，由消费方决定怎么显示。
 */

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const PRIORITY_ORDER = ["P0", "P1", "P2", "P3", "待定", "暂缓", "运营"];
const CLOSED_STATUS = /已完成|已取消|已作废|关闭/;

function priorityRank(priority) {
  const index = PRIORITY_ORDER.indexOf(priority);
  return index >= 0 ? index : PRIORITY_ORDER.length;
}

function keyCompare(a, b) {
  // P1-06 在 P1-10 前；同一父项的子项按出现顺序稳定排序
  return String(a).localeCompare(String(b), "zh-CN", { numeric: true });
}

/** 解析单个实体正文；不是待办返回 null。 */
export function parseTodoEntity(content) {
  const text = String(content || "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const head = lines.find((line) => line.trim()) || "";
  const match = head.match(/^#\s*\[待办\]\s*(\S+)\s+(.+?)\s*$/);
  if (!match) return null;
  const [, headKey, headTitle] = match;
  const fields = {};
  const rest = [];
  for (const line of lines) {
    const field = line.match(/^(编号|父项|优先级|状态|子项|来源)[：:]\s*(.*)$/);
    // 只认首次出现的字段：正文里再写「编号：」不覆盖头部真值
    if (field && !(field[1] in fields)) fields[field[1]] = field[2].trim();
    else if (line.trim() && !line.startsWith("# ")) rest.push(line);
  }
  const item = {
    key: fields["编号"] || headKey,
    title: headTitle,
    parent: fields["父项"] || null,
    priority: fields["优先级"] || null,
    status: fields["状态"] || null,
    childCount: Number(fields["子项"]?.match(/\d+/)?.[0] || 0),
    sourcePath: fields["来源"] || null,
    body: rest.join("\n").trim(),
    errors: [],
  };
  item.key = String(item.key).replace(/\r$/, "").trim();
  item.priority = item.priority ? String(item.priority).replace(/\r$/, "").trim() : null;
  item.status = item.status ? String(item.status).replace(/\r$/, "").trim() : null;
  if (!item.priority) item.errors.push("缺少优先级");
  if (!item.status) item.errors.push("缺少状态");
  if (item.key !== headKey) item.errors.push(`编号与标题不一致：${headKey} ≠ ${item.key}`);
  if (item.priority && !PRIORITY_ORDER.includes(item.priority)) item.errors.push(`未知优先级：${item.priority}`);
  return item;
}

/**
 * 从实体数组构建视图。
 * items: [{ entity_id, content, source, updated_at }]
 */
export function buildTodoView(items) {
  const parsed = [];
  const errors = [];
  const seen = new Map();
  for (const raw of items || []) {
    const item = parseTodoEntity(raw.content);
    if (!item) continue;
    item.entityId = raw.entity_id || null;
    if (seen.has(item.key)) {
      errors.push({ key: item.key, error: "编号重复", entityId: item.entityId });
      continue;
    }
    seen.set(item.key, item);
    for (const error of item.errors) errors.push({ key: item.key, error, entityId: item.entityId });
    parsed.push(item);
  }
  const byKey = new Map(parsed.map((item) => [item.key, item]));
  const children = new Map();
  const roots = [];
  const orphans = [];
  for (const item of parsed) {
    if (!item.parent) { roots.push(item); continue; }
    const parent = byKey.get(item.parent);
    if (!parent) { orphans.push(item); continue; }
    if (!children.has(parent.key)) children.set(parent.key, []);
    children.get(parent.key).push(item);
  }
  const sortSiblings = (list) => [...list].sort((a, b) =>
    priorityRank(a.priority) - priorityRank(b.priority) || keyCompare(a.key, b.key));
  const tree = sortSiblings(roots).map((root) => ({
    ...root,
    children: sortSiblings(children.get(root.key) || []),
  }));
  const all = [...tree.flatMap((root) => [root, ...root.children]), ...sortSiblings(orphans)];
  const open = all.filter((item) => !CLOSED_STATUS.test(item.status || ""));
  const counts = {
    total: all.length,
    open: open.length,
    byPriority: Object.fromEntries(PRIORITY_ORDER.map((p) => [p, open.filter((i) => i.priority === p).length])),
    byStatus: open.reduce((acc, item) => { acc[item.status || "未知"] = (acc[item.status || "未知"] || 0) + 1; return acc; }, {}),
  };
  const focus = tree
    .filter((item) => item.priority === "P0" && !CLOSED_STATUS.test(item.status || ""))
    .slice(0, 5);
  return { counts, focus, tree, orphans: orphans.map((item) => item.key), errors, updatedAt: null };
}

/** 扫实例的 project 域实体，构建视图。只读。 */
export function loadTodoView(root) {
  const dir = join(root, "domains", "project", "memories");
  const items = [];
  if (!existsSync(dir)) return { ...buildTodoView([]), sourceDir: dir, scanned: 0 };
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    let entity;
    try { entity = JSON.parse(readFileSync(join(dir, name), "utf8")); } catch { continue; }
    if (entity.primary_domain !== "project") continue;
    const current = (entity.versions || []).find((v) => v.memory_id === entity.current_memory_id);
    if (!current || current.state !== "active") continue;
    items.push({ entity_id: entity.entity_id, content: current.content, source: entity.source, updated_at: current.updated_at });
  }
  const view = buildTodoView(items);
  view.updatedAt = items.reduce((latest, item) => (item.updated_at > latest ? item.updated_at : latest), "");
  return { ...view, sourceDir: dir, scanned: items.length };
}

if (process.argv[1] && process.argv[1].endsWith("todo-view.js")) {
  const root = process.argv.includes("--root") ? process.argv[process.argv.indexOf("--root") + 1] : process.cwd();
  const view = loadTodoView(root);
  console.log(JSON.stringify({
    scanned: view.scanned,
    counts: view.counts,
    focus: view.focus.map((item) => `${item.key} ${item.title}`),
    roots: view.tree.map((root) => ({ key: root.key, children: root.children.length })),
    orphans: view.orphans,
    errors: view.errors,
  }, null, 2));
}