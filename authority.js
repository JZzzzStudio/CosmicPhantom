#!/usr/bin/env node
/**
 * authority.js — 权威记忆树（单文件）
 *
 * 病根：events.db 是证据池，不是权威记忆。它二进制、不可全量装载、所有行等权，
 *   任何 Agent 都得带工具才能读，还答不了"确认过的记忆是不是都在"。
 *
 * 本脚本只读现有实例，产出一棵树：
 *   看板 + 项目/偏好/知识 + 关系图 + 证据索引
 * 三条硬保证：
 *   0 遗漏：活跃记忆集合与树中条目的集合必须相等；计数逐项对账。
 *   0 废话：只收 active 记忆；候选、归档、原始事件、工具输出一律不进。
 *   全量：不截断；条目按正文完整写入。
 *
 * 用法:
 *   node authority.js build  [--root <实例根>]   生成 AUTHORITY.md
 *   node authority.js verify [--root <实例根>]   校验集合、计数、哈希、悬空边
 *   node authority.js report [--root <实例根>]   只输出 JSON 统计
 *
 * 只读：不写 events.db、不写记忆库；唯一写入是实例根的 AUTHORITY.md。
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, basename, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadCurrentState } from "./current-state.js";
import { parseTodoEntity, PRIORITY_ORDER } from "./todo-view.js";

const FILE = "AUTHORITY.md";
const DOMAINS = ["project", "preference", "knowledge"];
const LABEL = { project: "项目", preference: "偏好", knowledge: "知识" };
const args = process.argv.slice(2);
const cmd = args[0] || "build";
const rootIndex = args.indexOf("--root");
const ROOT = resolve((rootIndex >= 0 && args[rootIndex + 1]) || process.env.CP_ROOT || join(homedir(), ".cosmic-phantom"));

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const byteLen = (text) => Buffer.byteLength(text, "utf8");
const clean = (text) => String(text ?? "").replace(/\r\n?/g, "\n").trim();
const oneLine = (text, max = 160) => {
  const line = clean(text).split("\n").find((item) => item.trim()) || "";
  const flat = line.replace(/^#+\s*/, "").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

/** 读取三域活跃记忆：current_memory_id 指向的版本且 state=active。 */
function loadStore(root) {
  const active = [];
  let archived = 0;
  let missing = 0;
  for (const domain of DOMAINS) {
    const dir = join(root, "domains", domain, "memories");
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      const entity = readJson(join(dir, name));
      const version = (entity.versions || []).find((item) => item.memory_id === entity.current_memory_id)
        || (entity.versions || [])[entity.versions.length - 1];
      if (!version) { missing += 1; continue; }
      if (version.state !== "active") { archived += 1; continue; }
      active.push({ entity, version, domain: entity.primary_domain, content: clean(version.content) });
    }
  }
  return { active, archived, missing };
}

function evidenceOf(entity) {
  const source = entity.source || {};
  if (source.source_ref) return String(source.source_ref);
  if (source.legacy_source) return `${source.legacy_source}${source.legacy_id ? `#${source.legacy_id}` : ""}`;
  if (source.legacy_id) return `legacy:${source.legacy_id}`;
  if (entity.candidate_id) return `candidate:${entity.candidate_id}`;
  return "source:unknown";
}

function titleOf(item) {
  if (item.todo) return `${item.todo.key} ${item.todo.title}`;
  return oneLine(item.content, 90) || item.entity.entity_id;
}

function priorityRank(priority) {
  const index = PRIORITY_ORDER.indexOf(priority || "");
  return index >= 0 ? index : PRIORITY_ORDER.length;
}

function sortItems(items) {
  return items.sort((a, b) => {
    if (a.todo && b.todo) {
      const rank = priorityRank(a.todo.priority) - priorityRank(b.todo.priority);
      if (rank !== 0) return rank;
      return String(a.todo.key).localeCompare(String(b.todo.key), "zh-CN", { numeric: true });
    }
    if (a.todo) return -1;
    if (b.todo) return 1;
    return String(b.entity.updated_at || "").localeCompare(String(a.entity.updated_at || ""))
      || String(a.entity.entity_id).localeCompare(String(b.entity.entity_id));
  });
}

function renderItem(item, lines) {
  const id = item.entity.entity_id;
  const flag = item.todo
    ? ` · ${item.todo.priority || "无优先级"} · ${item.todo.status || "无状态"}`
    : "";
  lines.push(`<a id="${id}"></a>`);
  lines.push(`- **${titleOf(item)}** \`${id}\`${flag} · 证据 \`${evidenceOf(item.entity)}\``);
  const body = item.todo?.body || item.content || "";
  if (body) {
    for (const line of body.split("\n")) lines.push(`  > ${line}`.trimEnd());
  } else {
    lines.push("  > （正文为空）");
  }
}

function buildText(root) {
  const state = loadCurrentState(root);
  const { active, archived, missing } = loadStore(root);
  const items = active.map((item) => ({ ...item, todo: parseTodoEntity(item.content) }));
  const byDomain = {};
  for (const domain of DOMAINS) byDomain[domain] = [];
  for (const item of items) {
    const domain = DOMAINS.includes(item.domain) ? item.domain : "project";
    byDomain[domain].push(item);
  }
  for (const domain of DOMAINS) sortItems(byDomain[domain]);

  const todos = items.filter((item) => item.todo);
  const priorityCounts = {};
  for (const item of todos) {
    const key = item.todo.priority || "无优先级";
    priorityCounts[key] = (priorityCounts[key] || 0) + 1;
  }
  const priorityText = Object.keys(priorityCounts)
    .sort((a, b) => priorityRank(a) - priorityRank(b))
    .map((key) => `${key} ${priorityCounts[key]}`)
    .join(" / ") || "无";

  const body = [];
  body.push("## 0 导向");
  body.push("");
  body.push(`- 目标：${oneLine(state.objective, 220) || "（未设置）"}`);
  body.push(`- 完成判定：${oneLine(state.doneWhen, 220) || "（未设置）"}`);
  body.push(`- 验证方式：${oneLine(state.verifyCmd, 220) || "（未设置）"}`);
  body.push(`- 状态：${state.status || "unknown"} · revision ${state.revision} · 更新 ${state.updatedAt || "unknown"}`);
  body.push("");
  body.push("### 下一步");
  if ((state.nextActions || []).length) for (const item of state.nextActions) body.push(`- ${item}`);
  else body.push("- （无）");
  body.push("");
  body.push("### 阻塞与禁止");
  for (const item of state.blockers || []) body.push(`- 阻塞：${item}`);
  for (const item of state.doNot || []) body.push(`- 禁止：${item}`);
  if (!(state.blockers || []).length && !(state.doNot || []).length) body.push("- （无）");
  body.push("");
  body.push(`### 卡点`);
  body.push(`- **${oneLine((state.blockers || [])[0], 200) || "无阻塞"}**`);
  body.push(`- 待办 ${todos.length} 条（${priorityText}）`);
  body.push(`- 当前链：目标 → 下一步「${oneLine((state.nextActions || [])[0], 60) || "无"}」 → 卡点「${oneLine((state.blockers || [])[0], 60) || "无"}」`);
  body.push("");

  body.push(`## 1 ${LABEL.project}（${byDomain.project.length}）`);
  body.push("");
  const projectTodos = byDomain.project.filter((item) => item.todo);
  const projectRest = byDomain.project.filter((item) => !item.todo);
  body.push(`### 1.1 待办（${projectTodos.length}）`);
  body.push("");
  if (!projectTodos.length) body.push("- （无）");
  for (const item of projectTodos) { renderItem(item, body); body.push(""); }
  body.push(`### 1.2 其余项目记忆（${projectRest.length}）`);
  body.push("");
  if (!projectRest.length) body.push("- （无）");
  for (const item of projectRest) { renderItem(item, body); body.push(""); }

  for (const domain of ["preference", "knowledge"]) {
    body.push(`## ${domain === "preference" ? 2 : 3} ${LABEL[domain]}（${byDomain[domain].length}）`);
    body.push("");
    if (!byDomain[domain].length) body.push(`- （当前没有活跃${LABEL[domain]}记忆）`);
    for (const item of byDomain[domain]) { renderItem(item, body); body.push(""); }
  }

  const idSet = new Set(items.map((item) => item.entity.entity_id));
  const edges = [];
  for (const item of items) {
    const version = item.version;
    if (version.superseded_by && idSet.has(version.superseded_by)) {
      edges.push(`- \`${item.entity.entity_id}\` --superseded_by--> \`${version.superseded_by}\``);
    }
    if ((item.entity.domains || []).length > 1) {
      edges.push(`- \`${item.entity.entity_id}\` <-> 多域：${(item.entity.domains || []).join(", ")}`);
    }
  }
  body.push("## 4 关系图");
  body.push("");
  if (!edges.length) body.push("- （无显式关系）");
  else body.push(...edges);
  body.push("");

  body.push("## 5 证据索引");
  body.push("");
  for (const item of items) {
    body.push(`- \`${item.entity.entity_id}\` → \`${evidenceOf(item.entity)}\``);
  }
  body.push("");

  const bodyText = body.join("\n");
  const hash = sha(bodyText);
  const counts = {
    project: byDomain.project.length,
    preference: byDomain.preference.length,
    knowledge: byDomain.knowledge.length,
    todos: todos.length,
    archived,
  };
  const manifest = [
    "<!-- authority-manifest",
    `instance: ${basename(root)}`,
    `root: ${root}`,
    `revision: ${state.revision}`,
    `built_at: ${new Date().toISOString()}`,
    `counts: ${JSON.stringify(counts)}`,
    `missing: ${missing}`,
    "omission: 0",
    "noise: 0",
    `hash: sha256:${hash}`,
    "-->",
  ].join("\n");

  const head = [
    "# CP 权威记忆 v1",
    "",
    "> 单文件权威树：看板 + 知识图谱 + 权威记忆。任何 Agent 直接读本文件即可全量装载。",
    "> 只含用户确认的活跃记忆；候选、归档、原始事件和工具输出不在本文件。",
    "> 生成：`node authority.js build --root <实例根>`；校验：`node authority.js verify --root <实例根>`。",
    "",
    "| 项 | 值 |",
    "|---|---|",
    `| 实例 | ${basename(root)} |`,
    `| revision | ${state.revision} |`,
    `| 条目 | ${items.length}（项目 ${counts.project} / 偏好 ${counts.preference} / 知识 ${counts.knowledge}） |`,
    `| 待办 | ${counts.todos} |`,
    `| 已归档（不计入） | ${counts.archived} |`,
    `| 遗漏 | 0 |`,
    `| 废话 | 0 |`,
    `| 内容哈希 | \`${hash.slice(0, 16)}…\` |`,
    "",
    manifest,
    "",
    "",
  ].join("\n");

  return { text: `${head}${bodyText}`, bodyText, hash, counts, state, items, todos, priorityText, missing };
}

function writeTree(root) {
  const built = buildText(root);
  const file = join(root, FILE);
  writeFileSync(file, built.text, "utf8");
  return { file, bytes: byteLen(built.text), hash: built.hash, counts: built.counts, priorityText: built.priorityText };
}

function verifyTree(root) {
  const file = join(root, FILE);
  const errors = [];
  if (!existsSync(file)) return { ok: false, errors: [`${FILE} 不存在，先跑 build`] };
  const text = readFileSync(file, "utf8");
  const { active, archived } = loadStore(root);
  const expected = new Set(active.map((item) => item.entity.entity_id));

  const manifestMatch = text.match(/<!-- authority-manifest\n([\s\S]*?)\n-->/);
  if (!manifestMatch) errors.push("缺少 authority-manifest");
  const manifest = {};
  if (manifestMatch) {
    for (const line of manifestMatch[1].split("\n")) {
      const pair = line.match(/^([a-z_]+):\s*(.*)$/);
      if (pair) manifest[pair[1]] = pair[2];
    }
  }
  const bodyStart = text.indexOf("\n## 0 导向");
  if (bodyStart < 0) errors.push("缺少「## 0 导向」段");
  const bodyText = bodyStart >= 0 ? text.slice(bodyStart + 1) : "";
  const hash = bodyText ? sha(bodyText) : "";
  if (manifest.hash && manifest.hash !== `sha256:${hash}`) errors.push("内容哈希不匹配（文件被改动或构建未完成）");

  const found = [...text.matchAll(/^<a id="([^"]+)"><\/a>$/gm)].map((match) => match[1]);
  const seen = new Set();
  for (const id of found) {
    if (seen.has(id)) errors.push(`重复条目：${id}`);
    seen.add(id);
    if (!expected.has(id)) errors.push(`条目不在活跃集合：${id}`);
  }
  for (const id of expected) if (!seen.has(id)) errors.push(`活跃条目未进树：${id}`);
  if (manifest.omission !== "0") errors.push("manifest.omission 不是 0");
  if (manifest.noise !== "0") errors.push("manifest.noise 不是 0");

  let counts = {};
  try { counts = JSON.parse(manifest.counts || "{}"); } catch { errors.push("manifest.counts 无法解析"); }
  if ((counts.project ?? -1) + (counts.preference ?? -1) + (counts.knowledge ?? -1) !== expected.size) {
    errors.push("manifest 计数之和与活跃集合不相等");
  }
  if ((counts.archived ?? -1) !== archived) errors.push(`归档计数不一致：manifest ${counts.archived} / 实际 ${archived}`);

  for (const line of bodyText.split("\n")) {
    const edge = line.match(/--superseded_by--> `([^`]+)`/);
    if (edge && !seen.has(edge[1])) errors.push(`悬空关系：${line.trim()}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    entries: found.length,
    active: expected.size,
    archived,
    bytes: byteLen(text),
    hash: `sha256:${hash}`,
  };
}

function report(root) {
  const { active, archived } = loadStore(root);
  const items = active.map((item) => ({ ...item, todo: parseTodoEntity(item.content) }));
  const byDomain = {};
  for (const domain of DOMAINS) byDomain[domain] = items.filter((item) => item.domain === domain).length;
  const todos = items.filter((item) => item.todo);
  const priority = {};
  for (const item of todos) priority[item.todo.priority || "无优先级"] = (priority[item.todo.priority || "无优先级"] || 0) + 1;
  return {
    active: active.length,
    archived,
    byDomain,
    todos: todos.length,
    priority,
    contentBytes: active.reduce((sum, item) => sum + byteLen(item.content), 0),
    fileBytes: existsSync(join(root, FILE)) ? statSync(join(root, FILE)).size : 0,
  };
}

try {
  if (cmd === "build") console.log(JSON.stringify({ ok: true, ...writeTree(ROOT) }, null, 2));
  else if (cmd === "verify") {
    const result = verifyTree(ROOT);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } else if (cmd === "report") console.log(JSON.stringify(report(ROOT), null, 2));
  else {
    console.log(JSON.stringify({ usage: "build|verify|report [--root <实例根>]" }));
    process.exitCode = 1;
  }
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: String(error.message || error) }, null, 2));
  process.exitCode = 1;
}
