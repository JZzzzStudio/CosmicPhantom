#!/usr/bin/env node
/**
 * current-state.js - structured handoff state for context compression and new agents.
 *
 * The JSON file is the single source of truth. Updates are explicit, validated,
 * revision-checked, and atomically committed. inject.js only reads this state.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { STATE_TTL_DAYS, stateItemKey } from "./lib/state-contract.js";
import { projectFromArgs, registeredProjectIds, validateProjectId } from "./lib/project.js";
import { renderStateBlock } from "./lib/state-render.js";

export const STATE_FILE = "current-state.json";
export const STATUS_VALUES = ["active", "blocked", "paused", "completed"];
const ARRAY_FIELDS = ["completed", "nextActions", "blockers", "decisions", "workingFiles", "verification"];
const STRING_FIELDS = ["status", "objective", "summary"];
const MAX_STRING = 4000;
// 文件安全上限，不是内容规则（2026-12-02）：待办/阻塞的“条数上限”属于编辑决策，已移除；
//   这里只防止异常调用把状态文件写成不可读的巨型数组。
const MAX_ITEMS = 500;
// 内容纪律(2026-08-17 定,2026-08-29 实装字节级硬校验;2026-09-09 summary 改字符制 ≤100 字):防注入膨胀。
//   只校验 patch 传入的字段——存量超标不阻塞不相关字段的 update。
//   单位:summary 按字符(中英同权,100 字≈300B,用户拍板放宽);objective 按字节(250B)。
const DISCIPLINE = {
  summary: { unit: "chars", max: 100 },
  objective: { unit: "bytes", max: 250 },
};
const byteLen = (s) => Buffer.byteLength(s, "utf8");

export function emptyState() {
  return {
    schemaVersion: 1,
    revision: 0,
    updatedAt: null,
    updatedBy: null,
    source: null,
    status: "paused",
    objective: "",
    summary: "",
    completed: [],
    nextActions: [],
    blockers: [],
    decisions: [],
    workingFiles: [],
    verification: [],
  };
}

// present 只用于区分“文件不存在”和“空状态”，不进入持久化数据：
//   设成不可枚举，展开(...state)与 JSON.stringify 都不会带它（2026-12-02 审查修复）。
function withPresence(state, present) {
  try { Object.defineProperty(state, "present", { value: present, enumerable: false, configurable: true }); } catch {}
  return state;
}
function statePath(root) { return join(root, STATE_FILE); }
function lockPath(root) { return join(root, ".current-state.lock"); }
// 2026-12-02（P4）：状态按项目分片。一个项目一个文件，与登记信息同文件（project + state）。
//   未绑定仍读旧文件；一旦实例里登记了任何项目，写入必须显式给项目，避免无主状态。
function projectStatePath(root, projectId) { return join(root, "projects", `${validateProjectId(projectId)}.json`); }
function targetOf(root, options = {}) {
  const id = options.projectId ? validateProjectId(options.projectId) : null;
  if (!id) return { kind: "legacy", file: statePath(root), timestamps: join(root, "state-timestamps.json"), lock: lockPath(root) };
  return {
    kind: "project", id,
    file: projectStatePath(root, id),
    timestamps: join(root, "state-timestamps", `${id}.json`),
    lock: join(root, "projects", `.${id}.lock`),
  };
}
export function projectIsolationActive(root) { return registeredProjectIds(root).length > 0; }
function isText(value) { return typeof value === "string" && value.length <= MAX_STRING; }

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

function acquireLock(file) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return file;
    } catch {
      let owner = 0;
      try { owner = Number(readFileSync(file, "utf8").trim()); } catch {}
      if (owner && pidAlive(owner)) {
        const error = new Error(`current state is being updated by PID ${owner}`);
        error.code = "STATE_BUSY";
        throw error;
      }
      try { unlinkSync(file); } catch {}
    }
  }
  const error = new Error("unable to acquire current-state lock");
  error.code = "STATE_BUSY";
  throw error;
}
function cleanText(value) { return value.replace(/\r\n/g, "\n"); }

export function validateState(value) {
  const errors = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, errors: ["state must be an object"] };
  if (value.schemaVersion !== 1) errors.push("schemaVersion must equal 1");
  if (!Number.isInteger(value.revision) || value.revision < 0) errors.push("revision must be a non-negative integer");
  if (!STATUS_VALUES.includes(value.status)) errors.push(`status must be one of ${STATUS_VALUES.join(", ")}`);
  for (const field of ["objective", "summary"]) if (!isText(value[field])) errors.push(`${field} must be a string <= ${MAX_STRING} characters`);
  for (const field of ARRAY_FIELDS) {
    if (!Array.isArray(value[field])) { errors.push(`${field} must be an array`); continue; }
    if (value[field].length > MAX_ITEMS) errors.push(`${field} exceeds ${MAX_ITEMS} items`);
    if (value[field].some(item => !isText(item))) errors.push(`${field} items must be strings <= ${MAX_STRING} characters`);
  }
  for (const field of ["updatedAt", "updatedBy", "source"]) {
    if (value[field] !== null && !isText(value[field])) errors.push(`${field} must be null or a bounded string`);
  }
  return { ok: errors.length === 0, errors };
}

export function loadCurrentState(root, options = {}) {
  const target = targetOf(root, options);
  if (!existsSync(target.file)) return withPresence(emptyState(), false);
  try {
    const parsed = JSON.parse(readFileSync(target.file, "utf8").replace(/^\uFEFF/, ""));
    const state = target.kind === "project" ? parsed?.state : parsed;
    // 已登记但尚未写入状态 = 空状态（revision 0），不是损坏。
    if (!state) return emptyState();
    const checked = validateState(state);
    return checked.ok ? withPresence(state, true) : { ...emptyState(), invalid: checked.errors };
  } catch (error) {
    return { ...emptyState(), invalid: [String(error.message || error)] };
  }
}

function normalizePatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("patch must be an object");
  const allowed = new Set([...STRING_FIELDS, ...ARRAY_FIELDS]);
  const unknown = Object.keys(patch).filter(key => !allowed.has(key));
  if (unknown.length) throw new Error(`unknown patch fields: ${unknown.join(", ")}`);
  const normalized = {};
  for (const field of STRING_FIELDS) if (field in patch) normalized[field] = cleanText(String(patch[field]));
  for (const field of ARRAY_FIELDS) {
    if (!(field in patch)) continue;
    if (!Array.isArray(patch[field])) throw new Error(`${field} must be an array`);
    normalized[field] = patch[field].map(item => cleanText(String(item)));
  }
  for (const [field, rule] of Object.entries(DISCIPLINE)) {
    if (field in normalized) {
      const size = rule.unit === "bytes" ? byteLen(normalized[field]) : Array.from(normalized[field]).length;
      const limitLabel = rule.unit === "bytes" ? `${rule.max}B` : `${rule.max} 字`;
      if (size > rule.max) throw new Error(`content discipline: ${field} is ${size} ${rule.unit} > ${limitLabel} limit (one-line conclusion + pointer, details go to memories/daily)`);
    }
  }
  return normalized;
}

export function updateCurrentState(root, patch, options = {}) {
  const target = targetOf(root, options);
  if (target.kind === "legacy" && projectIsolationActive(root)) {
    // 一旦有项目登记，就不再接受无主写入：否则状态会落到所有项目都看得见的旧文件。
    const error = new Error("实例已登记项目：写入状态必须显式指定项目（--project 或 CP_PROJECT_ID）");
    error.code = "PROJECT_REQUIRED";
    throw error;
  }
  let container = null;
  if (target.kind === "project") {
    if (!existsSync(target.file)) {
      const error = new Error(`项目未登记：${target.id}`);
      error.code = "PROJECT_NOT_FOUND";
      throw error;
    }
    try { container = JSON.parse(readFileSync(target.file, "utf8").replace(/^\uFEFF/, "")); } catch { container = null; }
    if (!container?.project) {
      const error = new Error(`项目登记文件损坏：${target.id}`);
      error.code = "PROJECT_FILE_INVALID";
      throw error;
    }
  }
  const lock = acquireLock(target.lock);
  try {
    const current = loadCurrentState(root, options);
    if (current.invalid) throw new Error(`current state is invalid: ${current.invalid.join("; ")}`);
    if (options.expectedRevision !== undefined && Number(options.expectedRevision) !== current.revision) {
      const error = new Error(`revision conflict: expected ${options.expectedRevision}, current ${current.revision}`);
      error.code = "REVISION_CONFLICT";
      throw error;
    }
    const next = {
      ...current,
      ...normalizePatch(patch),
      schemaVersion: 1,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
      updatedBy: options.actor || "unknown",
      source: options.source || "explicit update",
    };
    const checked = validateState(next);
    if (!checked.ok) throw new Error(checked.errors.join("; "));
    syncTimestamps(target.timestamps, patch, next);   // TTL 语义=最后确认（patch 含该字段=主动保留→刷新）
    const file = target.file;
    // P5-6：状态更新保留旧版，供追溯（append-only 数组，不覆盖历史）。
    const history = target.kind === "project"
      ? [...(Array.isArray(container.history) ? container.history : []), ...(current.revision > 0 ? [{ revision: current.revision, at: current.updatedAt, state: current }] : [])]
      : undefined;
    const payload = target.kind === "project"
      ? { ...container, schemaVersion: 1, project: container.project, state: next, updatedAt: next.updatedAt, history }
      : next;
    const temp = `${file}.tmp-${process.pid}`;
    writeFileSync(temp, JSON.stringify(payload, null, 2) + "\n", "utf8");
    try { renameSync(temp, file); }
    catch (error) { try { unlinkSync(temp); } catch {} throw error; }
    return next;
  } finally {
    try { unlinkSync(lock); } catch {}
  }
}

// TTL 时间戳映射（2026-08-28 P2）：不改 current-state schema（宿主兼容优先），
//   项内容 SHA 前 16 位 → 最后确认时间，落 state-timestamps.json；verify F15 读它报过期。
//   2026-12-01（P3-02）：键推导收敛到 lib/state-contract.js，与守卫侧共用同一份判据。
//   此前三处各存一份公式，只改写入侧即让守卫静默零命中、自检仍绿（沙箱已实证）。
function syncTimestamps(tsFile, patch, next) {
  try {
    mkdirSync(dirname(tsFile), { recursive: true });
    let map = {};
    try { map = JSON.parse(readFileSync(tsFile, "utf8")); } catch {}
    const now = new Date().toISOString();
    const touched = new Set(Object.keys(normalizePatch(patch || {})));   // patch 显式给出的字段 = 主动确认保留
    const nextMap = {};
    for (const field of Object.keys(STATE_TTL_DAYS)) {
      const confirmed = touched.has(field);
      for (const item of (next[field] || [])) {
        const k = stateItemKey(field, item);
        nextMap[k] = confirmed ? now : (map[k] || now);   // 语义=最后确认时间：重述同文也算确认（进行中任务不被误报过期）
      }
    }
    writeFileSync(tsFile, JSON.stringify(nextMap, null, 2), "utf8");
  } catch { /* fail-open：时间戳失败不阻塞状态更新 */ }
}

function xml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * 迁移：旧单文件 → 指定项目。先备份，再写项目文件，最后移除旧文件（不留双真源）。
 */
export function migrateStateToProject(root, projectId) {
  const id = validateProjectId(projectId);
  const projectFile = projectStatePath(root, id);
  if (!existsSync(projectFile)) {
    const error = new Error(`项目未登记：${id}`);
    error.code = "PROJECT_NOT_FOUND";
    throw error;
  }
  let container;
  try { container = JSON.parse(readFileSync(projectFile, "utf8").replace(/^\uFEFF/, "")); }
  catch { container = null; }
  if (!container?.project) {
    const error = new Error(`项目登记文件损坏：${id}`);
    error.code = "PROJECT_FILE_INVALID";
    throw error;
  }
  if (container.state && Number(container.state.revision) > 0) {
    const error = new Error(`项目 ${id} 已有状态（revision ${container.state.revision}），不做覆盖`);
    error.code = "STATE_ALREADY_MIGRATED";
    throw error;
  }
  const legacy = statePath(root);
  if (!existsSync(legacy)) {
    const error = new Error(`没有可迁移的 ${STATE_FILE}`);
    error.code = "LEGACY_STATE_MISSING";
    throw error;
  }
  const state = JSON.parse(readFileSync(legacy, "utf8").replace(/^\uFEFF/, ""));
  const checked = validateState(state);
  if (!checked.ok) {
    const error = new Error(`旧状态不合法，拒绝迁移：${checked.errors.join("; ")}`);
    error.code = "LEGACY_STATE_INVALID";
    throw error;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = join(root, "backup");
  mkdirSync(backupDir, { recursive: true });
  const backup = join(backupDir, `current-state-${stamp}.json`);
  writeFileSync(backup, readFileSync(legacy), "utf8");
  const next = {
    schemaVersion: 1, project: container.project, state,
    updatedAt: new Date().toISOString(),
    migration: { from: STATE_FILE, backup, at: new Date().toISOString() },
  };
  const temp = `${projectFile}.tmp-${process.pid}`;
  writeFileSync(temp, JSON.stringify(next, null, 2) + "\n", "utf8");
  renameSync(temp, projectFile);
  unlinkSync(legacy);
  const legacyTs = join(root, "state-timestamps.json");
  const projectTs = join(root, "state-timestamps", `${id}.json`);
  if (existsSync(legacyTs)) {
    mkdirSync(dirname(projectTs), { recursive: true });
    renameSync(legacyTs, projectTs);
  }
  return { ok: true, project: id, revision: state.revision, backup, removed: STATE_FILE, timestamps: existsSync(projectTs) ? projectTs : null };
}

/** 回退：把备份恢复成旧单文件，并移除项目文件（保留登记）。 */
export function rollbackStateMigration(root, projectId) {
  const id = validateProjectId(projectId);
  const projectFile = projectStatePath(root, id);
  if (!existsSync(projectFile)) {
    const error = new Error(`项目未登记：${id}`);
    error.code = "PROJECT_NOT_FOUND";
    throw error;
  }
  const container = JSON.parse(readFileSync(projectFile, "utf8").replace(/^\uFEFF/, ""));
  const backup = container?.migration?.backup;
  if (!backup || !existsSync(backup)) {
    const error = new Error(`项目 ${id} 没有可用的迁移备份`);
    error.code = "MIGRATION_BACKUP_MISSING";
    throw error;
  }
  writeFileSync(statePath(root), readFileSync(backup), "utf8");
  const projectTs = join(root, "state-timestamps", `${id}.json`);
  if (existsSync(projectTs)) {
    writeFileSync(join(root, "state-timestamps.json"), readFileSync(projectTs), "utf8");
    unlinkSync(projectTs);
  }
  // 保留登记（项目身份不该因回退而丢失），只移除状态与迁移指针。
  delete container.state;
  delete container.migration;
  const temp = `${projectFile}.tmp-${process.pid}`;
  writeFileSync(temp, JSON.stringify(container, null, 2) + "\n", "utf8");
  renameSync(temp, projectFile);
  return { ok: true, project: id, restored: STATE_FILE, backup };
}

export function renderCurrentState(root, maxBytes = 3072, options = {}) {
  const state = loadCurrentState(root, options);
  if (state.invalid) return `<current-state available="false" error="${xml(state.invalid.join("; "))}" />\n`;
  const head = `<current-state source="cosmic-phantom" revision="${state.revision}" updated-at="${xml(state.updatedAt)}">\n`;
  const tail = "\n</current-state>\n";
  const budget = Math.max(0, maxBytes - Buffer.byteLength(head + tail));
  // 2026-12-02：改走唯一渲染器。原实现按字符比例切，会切断半行且不说丢了哪几条。
  const block = renderStateBlock(state, { quota: budget, sections: "all", escape: xml, labels: "raw", freshness: true, root, project: options.project });
  // 状态为空但绑定了项目时，仍要输出项目行：身份不该因“还没写状态”而消失。
  if (state.revision === 0 && !state.objective && !state.summary && !block.text) {
    return `<current-state available="false" />\n`;
  }
  return head + block.text + tail;
}

function output(value) { process.stdout.write(JSON.stringify(value, null, 2) + "\n"); }
function parseArgs(argv) {
  const get = key => { const index = argv.indexOf(key); return index >= 0 ? argv[index + 1] : undefined; };
  return { command: argv[0] || "show", get };
}

function main() {
  const argv = process.argv.slice(2);
  const { command, get } = parseArgs(argv);
  const root = get("--root") || join(homedir(), ".cosmic-phantom");
  const projectId = get("--project") || process.env.CP_PROJECT_ID || undefined;
  let projectBinding;
  try { projectBinding = projectFromArgs(root, argv); }
  catch (error) {
    output({ error: String(error.message || error), code: error.code || "PROJECT_INVALID", ...(error.available ? { available: error.available } : {}) });
    process.exitCode = 1;
    return;
  }
  try {
    if (command === "show") output(loadCurrentState(root, { projectId }));
    else if (command === "history") {
      const target = targetOf(root, { projectId });
      let history = [];
      try { history = JSON.parse(readFileSync(target.file, "utf8")).history || []; } catch { history = []; }
      output({ project: projectId || null, count: history.length, history: history.map(item => ({ revision: item.revision, at: item.at, objective: item.state?.objective || "" })) });
    }
    else if (command === "render") process.stdout.write(renderCurrentState(root, Number(get("--bytes") || 3072), { projectId, project: projectBinding }));
    else if (command === "validate") {
      const file = get("--file");
      if (!file || !existsSync(file)) throw new Error("validate requires --file");
      output(validateState(JSON.parse(readFileSync(file, "utf8"))));
    } else if (command === "update") {
      const file = get("--file");
      const raw = file ? readFileSync(file, "utf8") : readFileSync(0, "utf8");
      const next = updateCurrentState(root, JSON.parse(raw), {
        expectedRevision: get("--expected-revision"),
        actor: get("--actor"),
        source: get("--source"),
        projectId,
      });
      output({ updated: true, state: next });
    } else output({ usage: "show|render|validate --file <json>|update [--file <patch.json>] [--expected-revision N] [--actor A] [--source S]" });
  } catch (error) {
    output({ error: String(error.message || error), code: error.code || "CURRENT_STATE_ERROR" });
    process.exitCode = error.code === "REVISION_CONFLICT" ? 2 : 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) main();
