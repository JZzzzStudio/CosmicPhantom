#!/usr/bin/env node
/**
 * current-state.js - structured handoff state for context compression and new agents.
 *
 * The JSON file is the single source of truth. Updates are explicit, validated,
 * revision-checked, and atomically committed. inject.js only reads this state.
 */
import { closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { STATE_TTL_DAYS, stateItemKey } from "./lib/state-contract.js";
import { renderStateBlock } from "./lib/state-render.js";

export const STATE_FILE = "current-state.json";
export const STATUS_VALUES = ["active", "blocked", "paused", "completed"];
const ARRAY_FIELDS = ["completed", "nextActions", "blockers", "decisions", "workingFiles", "verification", "doNot"];
const STRING_FIELDS = ["status", "objective", "summary", "doneWhen", "verifyCmd"];
const MAX_STRING = 4000;
// 文件安全上限，不是内容规则（2026-12-02）：待办/阻塞的“条数上限”属于编辑决策，已移除；
//   这里只防止异常调用把状态文件写成不可读的巨型数组。
const MAX_ITEMS = 500;
// 内容纪律(2026-08-17 定,2026-08-29 字节级硬校验,2026-09-09 summary 用户拍板放宽 100 字,2026-12-09 P-K 统一字节制+超限截断声明+预算联动):防注入膨胀。
//   只校验 patch 传入的字段——存量超标不阻塞不相关字段的 update。
//   单位:summary 字符制 1000 字(2026-12-09 用户放开,只摘要);objective 250B;doneWhen/verifyCmd 240B(字节制)。
//   写侧超限截断+显式标记(不拒收);读侧开场预算分配由 lib/state-render.js(header 让位+每段最新保底)——两层联动均不静默。细节落 pro/,状态栏一行结论+指针。
// 2026-12-07 加 doneWhen/verifyCmd（T2 实证）：5 题接力测试里「完成判定」「验证方式」只能答 UNKNOWN——
//   目标只有一句话，没有可检查的验收条件；这两个字段是“可执行”与“读起来连贯”的分界。
const DISCIPLINE = {
  summary: { unit: "chars", max: 1000 },
  objective: { unit: "bytes", max: 250 },
  doneWhen: { unit: "bytes", max: 240 },
  verifyCmd: { unit: "bytes", max: 240 },
};
const byteLen = (s) => Buffer.byteLength(s, "utf8");
function truncateBytes(s, max) {
  if (byteLen(s) <= max) return s;
  let out = "";
  for (const ch of String(s)) { if (byteLen(out + ch) > max) break; out += ch; }
  return out;
}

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
    doneWhen: "",
    verifyCmd: "",
    completed: [],
    nextActions: [],
    blockers: [],
    doNot: [],
    decisions: [],
    workingFiles: [],
    verification: [],
  };
}

// present 只用于区分“文件不存在”和“空状态”，不进入持久化数据。
function withPresence(state, present) {
  try { Object.defineProperty(state, "present", { value: present, enumerable: false, configurable: true }); } catch {}
  return state;
}
function statePath(root) { return join(root, STATE_FILE); }
function lockPath(root) { return join(root, ".current-state.lock"); }
function isText(value) { return typeof value === "string" && value.length <= MAX_STRING; }

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch { return false; }
}

function acquireLock(root) {
  const file = lockPath(root);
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
  // doneWhen/verifyCmd 可选：旧状态文件没有这两个键也必须合法（向后兼容）。
  for (const field of ["doneWhen", "verifyCmd"]) if (value[field] !== undefined && !isText(value[field])) errors.push(`${field} must be a string <= ${MAX_STRING} characters`);
  for (const field of ARRAY_FIELDS) {
    // doNot 是 2026-12-07 新增的可选字段：旧状态文件没有这个键也必须合法（向后兼容）。
    if (field === "doNot" && value[field] === undefined) continue;
    if (!Array.isArray(value[field])) { errors.push(`${field} must be an array`); continue; }
    if (value[field].length > MAX_ITEMS) errors.push(`${field} exceeds ${MAX_ITEMS} items`);
    if (value[field].some(item => !isText(item))) errors.push(`${field} items must be strings <= ${MAX_STRING} characters`);
  }
  for (const field of ["updatedAt", "updatedBy", "source"]) {
    if (value[field] !== null && !isText(value[field])) errors.push(`${field} must be null or a bounded string`);
  }
  return { ok: errors.length === 0, errors };
}

export function loadCurrentState(root) {
  const file = statePath(root);
  if (!existsSync(file)) return withPresence(emptyState(), false);
  try {
    const state = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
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
      if (size > rule.max) {
        // 超限自动截断＋显式声明（不静默、不拒收）：留 3 个字符/字节给省略号；一行结论＋指针，细节放 pro/。
        const kept = rule.unit === "bytes" ? truncateBytes(normalized[field], rule.max - 3) : Array.from(normalized[field]).slice(0, rule.max - 3).join("");
        normalized[field] = kept + "...";
        const unitLabel = rule.unit === "bytes" ? "B" : " 字";
        console.error(`[content-discipline] ${field} ${size}${unitLabel} 超 ${rule.max}${unitLabel}，已截断标记...；状态栏一行结论＋指针，细节放 pro/`);
      }
    }
  }
  return normalized;
}

export function updateCurrentState(root, patch, options = {}) {
  const lock = acquireLock(root);
  try {
    const current = loadCurrentState(root);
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
    syncTimestamps(root, patch, next);   // TTL（2026-08-28）：时间戳语义=最后确认（patch 含该字段=主动保留→刷新）
    const file = statePath(root);
    const temp = `${file}.tmp-${process.pid}`;
    writeFileSync(temp, JSON.stringify(next, null, 2) + "\n", "utf8");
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
function syncTimestamps(root, patch, next) {
  try {
    const tsFile = join(root, "state-timestamps.json");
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
function renderList(label, values) {
  if (!values.length) return `${label}: none`;
  return `${label}:\n${values.map(item => `- ${xml(item)}`).join("\n")}`;
}

export function renderCurrentState(root, maxBytes = 3072) {
  const state = loadCurrentState(root);
  if (state.invalid) return `<current-state available="false" error="${xml(state.invalid.join("; "))}" />\n`;
  if (state.revision === 0 && !state.objective && !state.summary) return `<current-state available="false" />\n`;
  const head = `<current-state source="cosmic-phantom" revision="${state.revision}" updated-at="${xml(state.updatedAt)}">\n`;
  const tail = "\n</current-state>\n";
  const budget = Math.max(0, maxBytes - Buffer.byteLength(head + tail));
  // 2026-12-02：改走唯一渲染器。原实现按字符比例切，会切断半行且不说丢了哪几条。
  const block = renderStateBlock(state, { quota: budget, sections: "all", escape: xml, labels: "raw", freshness: true, root });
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
  try {
    if (command === "show") output(loadCurrentState(root));
    else if (command === "render") process.stdout.write(renderCurrentState(root, Number(get("--bytes") || 3072)));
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
      });
      output({ updated: true, state: next });
    } else output({ usage: "show|render|validate --file <json>|update [--file <patch.json>] [--expected-revision N] [--actor A] [--source S]" });
  } catch (error) {
    output({ error: String(error.message || error), code: error.code || "CURRENT_STATE_ERROR" });
    process.exitCode = error.code === "REVISION_CONFLICT" ? 2 : 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase()) main();
