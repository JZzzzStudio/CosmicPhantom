import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { assertSourceVisible, sourceVisibility, sourcesVisible } from "./lib/source-visibility.js";

export const MEMORY_DOMAINS = ["project", "preference", "knowledge"];
export const MEMORY_SCOPES = ["global", "workspace"];
const REVIEW_STATUSES = ["pending", "deferred", "rejected", "confirmed"];
const SENSITIVE_RE = /(?:api[_ -]?key|secret|password|token|cookie|authorization)\s*[:=]|\bbearer\s+\S|\bprivate\s+key\b/i;
const README = {
  root: "# 三域记忆数据\n\n## P0 首次必读\n这里保存候选和用户确认后的三域记忆。中央 events.db 仍是原始事件真源；旧 memories/ 与根级 candidates/ 不会被本模块迁移。\n\n## P1 日常使用\n候选必须由用户明确归类并确认。没有主域的候选留在 candidates/unclassified/。默认 search/inject 常驻读取 project(workspace)＋preference(global) 已确认卡；knowledge 与其它 scope 需显式触发（2026-11-28）。\n\n## P2 查阅排障\n使用 memory-cli.js domains status 检查数据；必须显式选择单域或跨域检索。\n",
  candidates: "# 候选\n\n## P0 首次必读\n本目录仅保存尚未激活的候选，不是活跃记忆。\n\n## P1 日常使用\n未归类候选位于 unclassified/；只有用户明确选择主域后才进入对应 domains/<domain>/candidates/。\n\n## P2 查阅排障\n候选状态和审阅状态分离；确认操作需要显式授权。\n",
  unclassified: "# 待归类候选\n\n## P0 首次必读\n没有用户明确选择 primary_domain 的候选只能进入这里，不参与检索或注入。\n\n## P1 日常使用\n使用 domains candidate classify 明确归类，再单独确认候选。\n\n## P2 查阅排障\n候选仍保持 state=candidate；unclassified 不是活跃状态。\n",
  domain: {
    project: "# 项目记忆\n\n## P0 首次必读\n保存长期项目目标、约束和决策；不收跨项目稳定偏好，也不把过程日志当长期决策。domain 与 global/workspace scope 正交。\n\n## P1 日常使用\n新内容先进入候选，由用户归类和确认；正文只在 primary domain 保存一份。\n\n## P2 查阅排障\n用 `memory-cli.js domains search --domain project` 显式检索；默认 search/inject 常驻两域＝project(workspace)＋preference(global)；非常驻组合需显式 --domain/--cross-domain（2026-11-28）。\n",
    preference: "# 个人偏好记忆\n\n## P0 首次必读\n保存跨 Agent 可复用的个人偏好和稳定工作习惯；不收只对单个项目成立的目标、约束或临时决定。domain 与 global/workspace scope 正交。\n\n## P1 日常使用\n新内容先进入候选，由用户归类和确认；正文只在 primary domain 保存一份。\n\n## P2 查阅排障\n用 `memory-cli.js domains search --domain preference` 显式检索；默认 search/inject 常驻两域＝project(workspace)＋preference(global)；非常驻组合需显式 --domain/--cross-domain（2026-11-28）。\n",
    knowledge: "# 知识记忆\n\n## P0 首次必读\n保存用户确认的事实、概念和方法；不把原始资料、未经确认的摘录或引用本身当作活跃知识卡。domain 与 global/workspace scope 正交。\n\n## P1 日常使用\n新内容先进入候选，由用户归类和确认；正文只在 primary domain 保存一份。\n\n## P2 查阅排障\n用 `memory-cli.js domains search --domain knowledge` 显式检索；默认 search/inject 常驻两域＝project(workspace)＋preference(global)；非常驻组合需显式 --domain/--cross-domain（2026-11-28）。\n",
  },
  memories: "# 活跃记忆\n\n## P0 首次必读\n只保存经过用户确认的记忆实体；每个实体在本目录只有一个文件。\n\n## P1 日常使用\n当前版本参与三域显式检索；纠错将旧版本标记为 superseded 并追加新版本。\n\n## P2 查阅排障\nsource_ref 是短来源指针，不在记忆文件中复制原始事件正文。\n",
  domainRoot: "# 三域记忆\n\n## P0 首次必读\n保存三域产品记忆；原始事件仍以实例根 events.db 为唯一真源，旧 memories/ 和根级 candidates/ 不由本模块修改。\n\n## P1 日常使用\n候选须用户确认后才激活。默认 search/inject 读取项目域工作区记忆及偏好域全局记忆，其余组合须显式检索。\n\n## P2 查阅排障\n查看各域 README 和 `memory-cli.js domains status`；旧数据迁移须显式执行。\n",
  auditRoot: "# 三域记忆审计\n\n## P0 首次必读\n此处只保存候选拒绝/确认所需的最小审计字段，不保存拒绝正文；events.db 才是原始事件真源。\n\n## P1 日常使用\n审计记录按候选 ID 保存，内容以 SHA-256 和短来源指针关联。\n\n## P2 查阅排障\n审计记录不是活跃记忆，不参与检索或注入。\n",
  auditCandidates: "# 候选审计\n\n## P0 首次必读\n保存确认或拒绝后的最小生命周期审计，不保存正文。\n\n## P1 日常使用\n记录包含状态、域、scope、来源指针、内容哈希和操作者/时间。\n\n## P2 查阅排障\n该目录不参与检索；原始证据仍由 events.db 管理。\n",
};

function fail(message, code = "MEMORY_ERROR") {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function baseOf(root) { return resolve(root || process.cwd()); }
function sha256(value) { return createHash("sha256").update(value).digest("hex"); }
function canonical(value) { return JSON.stringify(value); }
function now() { return new Date().toISOString(); }
function text(value, field) {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value)) fail(`${field} 必须是非空单行文本`, "MEMORY_INVALID");
  return value;
}
function content(value) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) fail("content 必须是非空文本", "MEMORY_INVALID");
  if (SENSITIVE_RE.test(value)) fail("疑似敏感凭据内容不能进入记忆候选", "SENSITIVE_CONTENT_REJECTED");
  return value;
}
function id(value, field = "id") {
  const result = text(value, field);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(result)) fail(`${field} 格式非法`, "MEMORY_ID_INVALID");
  return result;
}
function domain(value, field = "domain") {
  const result = text(value, field);
  if (!MEMORY_DOMAINS.includes(result)) fail(`${field} 不支持: ${result}`, "DOMAIN_INVALID");
  return result;
}
function scope(value = "workspace") {
  const result = text(value, "scope");
  if (!MEMORY_SCOPES.includes(result)) fail(`记忆 scope 不支持: ${result}`, "MEMORY_SCOPE_INVALID");
  return result;
}
function authorized(options, action) {
  if (options.explicit_user_confirmation !== true) fail(`${action} 必须由调用方提供明确的用户确认`, "USER_AUTHORIZATION_REQUIRED");
  return text(options.actor, "actor");
}
function normalizeDomains(primary, values) {
  const main = domain(primary, "primary_domain");
  const input = values === undefined ? [main] : values;
  if (!Array.isArray(input) || input.length === 0) fail("domains 必须是非空数组", "DOMAINS_INVALID");
  const result = [];
  for (const value of [main, ...input]) {
    const item = domain(value, "domains");
    if (!result.includes(item)) result.push(item);
  }
  return result;
}
function ensureDir(path) { mkdirSync(path, { recursive: true }); }
function writeReadme(path, value) { if (!existsSync(path)) writeFileSync(path, value, "utf8"); }
function atomicWrite(path, value) {
  ensureDir(dirname(path));
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    renameSync(temp, path);
  } catch (error) {
    try { unlinkSync(temp); } catch {}
    throw error;
  }
}
function withWriteLock(root, action) {
  const base = baseOf(root);
  ensureDir(base);
  const lock = join(base, ".memory-domains.lock");
  let fd;
  try {
    fd = openSync(lock, "wx");
    writeSync(fd, String(process.pid));
    closeSync(fd);
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
      try { unlinkSync(lock); } catch {}
    }
    let owner = "unknown";
    try { owner = readFileSync(lock, "utf8").trim() || "unknown"; } catch {}
    fail(`三域记忆写锁已占用（PID ${owner}）；确认进程已退出后可手动移除 .memory-domains.lock`, "MEMORY_BUSY");
  }
  try { return action(base); }
  finally {
    try { if (readFileSync(lock, "utf8").trim() === String(process.pid)) unlinkSync(lock); } catch {}
  }
}

function candidatePath(root, candidate) {
  const base = baseOf(root);
  const folder = candidate.primary_domain
    ? join(base, "domains", candidate.primary_domain, "candidates")
    : join(base, "candidates", "unclassified");
  return join(folder, `${candidate.candidate_id}.json`);
}
function auditCandidatePath(root, candidateId) { return join(baseOf(root), "data", "memory-audit", "candidates", `${candidateId}.json`); }
function entityPath(root, entity) { return join(baseOf(root), "domains", entity.primary_domain, "memories", `${entity.entity_id}.json`); }
function jsonFiles(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isFile() && entry.name.endsWith(".json")).map(entry => join(folder, entry.name));
}
function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch (error) { fail(`产品记忆文件损坏: ${path}: ${error.message}`, "MEMORY_CORRUPT"); }
}
function candidateFiles(root) {
  const base = baseOf(root);
  return [join(base, "candidates", "unclassified"), ...MEMORY_DOMAINS.map(value => join(base, "domains", value, "candidates"))].flatMap(jsonFiles);
}
function candidateRecords(root) { return [...candidateFiles(root), ...jsonFiles(join(baseOf(root), "data", "memory-audit", "candidates"))]; }

function candidateIdPaths(root, candidateId) {
  return [candidatePath(root, { candidate_id: candidateId }),
    ...MEMORY_DOMAINS.map(value => candidatePath(root, { candidate_id: candidateId, primary_domain: value })),
    auditCandidatePath(root, candidateId)];
}
function locateCandidate(root, candidateId) {
  const candidateIdValue = id(candidateId, "candidate_id");
  const matches = candidateIdPaths(root, candidateIdValue).filter(path => existsSync(path));
  if (matches.length > 1) {
    const archivedPath = auditCandidatePath(root, candidateIdValue);
    if (matches.length === 2 && matches.includes(archivedPath) && readJson(archivedPath).review_status === "confirmed") {
      fail("确认审计已写入，请重试原确认以清理待审副本", "CONFIRMATION_RECOVERY_REQUIRED");
    }
    fail(`候选存在多个副本: ${candidateIdValue}`, "CANDIDATE_DUPLICATE");
  }
  if (!matches.length) fail(`候选不存在: ${candidateIdValue}`, "CANDIDATE_NOT_FOUND");
  const candidate = readJson(matches[0]);
  if (candidate.candidate_id !== candidateIdValue) fail("候选文件与 ID 不一致", "CANDIDATE_DUPLICATE");
  return { path: matches[0], candidate };
}
function entityFiles(root) {
  const base = baseOf(root);
  return MEMORY_DOMAINS.flatMap(value => jsonFiles(join(base, "domains", value, "memories")));
}
export function locateEntity(root, memoryId) {
  const wanted = text(memoryId, "memory_id");
  const found = entityFiles(root).map(path => ({ path, entity: readJson(path) }))
    .filter(item => item.entity.entity_id === wanted || item.entity.versions?.some(version => version.memory_id === wanted));
  if (!found.length) fail(`记忆不存在: ${wanted}`, "MEMORY_NOT_FOUND");
  if (found.length > 1) fail(`实体存在多个副本: ${wanted}`, "MEMORY_DUPLICATE");
  return found[0];
}
function reviewStatus(candidate) { return candidate.review_status || (candidate.state === "candidate" ? "pending" : candidate.state); }
function candidateEntityId(candidateId) { return `ent-${sha256(candidateId).slice(0, 24)}`; }
function locateMutableCandidate(root, candidateId) {
  const located = locateCandidate(root, candidateId);
  assertSourceVisible(root, located.candidate.source?.source_ref, located.candidate.scope);
  if (located.candidate.state === "candidate" && reviewStatus(located.candidate) !== "rejected" &&
      MEMORY_DOMAINS.some(primary_domain => existsSync(entityPath(root, { primary_domain, entity_id: candidateEntityId(candidateId) })))) {
    fail("该候选的记忆已写入，请重试原确认以补齐审计", "CONFIRMATION_RECOVERY_REQUIRED");
  }
  return located;
}
function previewHash(root, operation, fields) {
  return sha256(canonical(["cp-domain-preview-v1", baseOf(root), operation, fields]));
}
function requirePreview(actual, expected) {
  if (!actual || !/^[a-f0-9]{64}$/.test(actual)) fail("需要有效的 --preview-hash，请先预览", "PREVIEW_HASH_REQUIRED");
  if (actual !== expected) fail("预览已失效，请重新预览并获得用户授权", "PREVIEW_STALE");
}
function safeSource(input = {}) {
  const sourceRef = text(input.source_ref || `manual:${randomUUID()}`, "source_ref");
  const sourceKind = input.source_kind === undefined ? "manual" : text(input.source_kind, "source_kind");
  if (sourceRef.length > 500 || sourceKind.length > 80) fail("source 超出长度限制", "SOURCE_INVALID");
  return { kind: sourceKind, source_ref: sourceRef };
}
function moveCandidate(root, located, candidate) {
  const target = candidate.review_status === "rejected" ? auditCandidatePath(root, candidate.candidate_id) : candidatePath(root, candidate);
  if (target !== located.path && existsSync(target)) fail(`目标候选已存在: ${candidate.candidate_id}`, "CANDIDATE_EXISTS_CONFLICT");
  atomicWrite(target, candidate);
  if (target !== located.path && existsSync(located.path)) unlinkSync(located.path);
  return target;
}

export function ensureProductLayout(root) {
  const base = baseOf(root);
  ensureDir(join(base, "candidates", "unclassified"));
  writeReadme(join(base, "README-memory-data.md"), README.root);
  writeReadme(join(base, "candidates", "unclassified", "README.md"), README.unclassified);
  ensureDir(join(base, "domains"));
  writeReadme(join(base, "domains", "README.md"), README.domainRoot);
  const auditRoot = join(base, "data", "memory-audit");
  ensureDir(join(auditRoot, "candidates"));
  writeReadme(join(base, "data", "README.md"), README.auditRoot);
  writeReadme(join(auditRoot, "README.md"), README.auditRoot);
  writeReadme(join(auditRoot, "candidates", "README.md"), README.auditCandidates);
  for (const value of MEMORY_DOMAINS) {
    const rootPath = join(base, "domains", value);
    const candidateDir = join(rootPath, "candidates");
    const memoryDir = join(rootPath, "memories");
    ensureDir(candidateDir); ensureDir(memoryDir);
    writeReadme(join(rootPath, "README.md"), README.domain[value]);
    writeReadme(join(candidateDir, "README.md"), README.candidates);
    writeReadme(join(memoryDir, "README.md"), README.memories);
  }
  return { ok: true, root: base };
}

function writePendingCandidate(base, { candidateId, textContent, itemScope, source, actor, kind = null }) {
  const at = now();
  const candidate = {
    schema_version: 1, candidate_id: candidateId, state: "candidate", review_status: "pending",
    kind,
    content: textContent, content_sha256: sha256(textContent), primary_domain: null, domains: [], scope: itemScope,
    source, created_at: at, updated_at: at, audit: [{ event: "created", at, actor }],
  };
  const path = candidatePath(base, candidate);
  atomicWrite(path, candidate);
  return { ok: true, idempotent: false, candidate, path };
}

export function createCandidate(root, input = {}) {
  const actor = authorized(input, "候选创建");
  const textContent = content(input.content);
  const itemScope = scope(input.scope || "workspace");
  const source = safeSource({ source_ref: input.source_ref, source_kind: input.source_kind });
  return withWriteLock(root, base => {
    assertSourceVisible(base, source.source_ref, itemScope);
    ensureProductLayout(base);
    const candidateId = input.candidate_id === undefined ? `cand-${randomUUID()}` : id(input.candidate_id, "candidate_id");
    if (candidateRecords(base).some(path => readJson(path).candidate_id === candidateId)) fail(`candidate_id 已存在: ${candidateId}`, "CANDIDATE_EXISTS_CONFLICT");
    return writePendingCandidate(base, { candidateId, textContent, itemScope, source, actor, kind: input.kind || null });
  });
}

export function hasDomainCandidate(root, candidateId) {
  return candidateIdPaths(root, id(candidateId, "candidate_id")).some(path => existsSync(path));
}

// Event extraction can create an inactive proposal. Classification and confirmation
// still use their own explicit user authorization gates.
export function distillEventCandidate(root, input, apply) {
  const candidateId = id(input.candidate_id, "candidate_id");
  const textContent = content(input.content);
  const itemScope = scope(input.scope);
  const source = safeSource({ source_ref: input.source_ref, source_kind: "user_said" });
  if (!/^events\.db:cp-evt-v2:[a-f0-9]{32}$/.test(source.source_ref)) fail("来源必须是原始事件锚点", "SOURCE_INVALID");
  const check = base => {
    const matches = candidateIdPaths(base, candidateId).filter(path => existsSync(path));
    if (matches.length === 0) return null;
    if (matches.length === 1) {
      const existing = readJson(matches[0]);
      if (existing.candidate_id === candidateId && existing.source?.source_ref === source.source_ref) return { action: "already_exists" };
    }
    return { action: "conflict", reason: "相同候选 ID 已占用；保留现有记录" };
  };
  if (!apply) return check(baseOf(root)) || { action: "would_create" };
  return withWriteLock(root, base => {
    const existing = check(base);
    if (existing) return existing;
    ensureProductLayout(base);
    writePendingCandidate(base, { candidateId, textContent, itemScope, source, actor: "event-distill", kind: input.kind || null });
    return { action: "created" };
  });
}

export function domainStats(root) {
  const allows = sourceVisibility(root);
  const rows = [];
  for (const filePath of entityFiles(root)) {
    const entity = readJson(filePath), version = currentVersion(entity);
    if (!version) continue;
    rows.push({
      domain: entity.primary_domain || "unknown",
      scope: entity.scope || "unknown",
      state: version.state,
      visible: entitySourceVisible(allows, entity),
    });
  }
  const active = rows.filter((row) => row.state === "active");
  const countBy = (list, key) => list.reduce((acc, row) => {
    const value = row[key] || "unknown";
    acc[value] = (acc[value] || 0) + 1;
    return acc;
  }, {});
  return {
    ok: true,
    total: rows.length,
    active: active.length,
    archived: rows.filter((row) => row.state === "archived").length,
    by_domain: countBy(rows, "domain"),
    by_scope: countBy(rows, "scope"),
    active_by_domain: countBy(active, "domain"),
    visible: active.filter((row) => row.visible).length,
    hidden: active.filter((row) => !row.visible).length,
    index_coverage: { legacy_index: "memories-only", domain_entities_indexed: 0 },
  };
}

export function listMemorySummaries(root, options = {}) {
  const requested = options.domain === undefined || options.domain === null || options.domain === "" ? null : domain(options.domain);
  const crossDomain = options.cross_domain === true || options.crossDomain === true;
  if (requested && crossDomain) fail("domain 与 cross_domain 不能同时指定", "INVALID_ARGS");
  const itemScope = options.scope ? scope(options.scope) : null;
  const allows = sourceVisibility(root);
  const rows = [];
  for (const filePath of entityFiles(root)) {
    const entity = readJson(filePath), version = currentVersion(entity);
    if (!version || version.state !== "active") continue;
    if (itemScope && entity.scope !== itemScope) continue;
    if (requested && entity.primary_domain !== requested) continue;
    const resident = (entity.primary_domain === "project" && entity.scope === "workspace") ||
      (entity.primary_domain === "preference" && entity.scope === "global");
    if (!requested && !crossDomain && !resident) continue;
    if (!entitySourceVisible(allows, entity)) continue;
    rows.push({
      entity_id: entity.entity_id,
      memory_id: version.memory_id,
      domain: entity.primary_domain,
      domains: [...(entity.domains || [])],
      scope: entity.scope,
      state: version.state,
      version: version.version,
      summary: String(version.content || "").replace(/\s+/g, " ").slice(0, 160),
      source_ref: sourceRefOf(entity),
      source_kind: entity.source?.kind || null,
      created_at: entity.created_at,
      updated_at: entity.updated_at,
    });
  }
  return rows.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.entity_id.localeCompare(b.entity_id));
}

function legacyActiveDocuments(root) {
  const dir = join(root, "memories");
  if (!existsSync(dir)) return [];
  const allows = sourceVisibility(root);
  const rows = [];
  for (const relative of readdirSync(dir, { recursive: true })) {
    const name = String(relative).split(/[\/]/).pop();
    if (!name || name.startsWith(".") || !name.endsWith(".md")) continue;
    let text = "";
    try { text = readFileSync(join(dir, relative), "utf8").replace(/^\uFEFF/, ""); } catch { continue; }
    for (const block of text.split("§§§")) {
      if (!block.trim().startsWith("---")) continue;
      const match = block.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
      if (!match) continue;
      const meta = {};
      for (const line of match[1].split(/\r?\n/)) {
        const pair = line.match(/^([A-Za-z_]+):\s*(.+)$/);
        if (pair) meta[pair[1]] = pair[2].trim();
      }
      if (meta.status && !meta.status.includes("当前")) continue;
      if (!allows(meta.source, meta.scope || "global")) continue;
      const body = match[2].trim();
      if (!body) continue;
      rows.push({
        id: meta.id || name.replace(/\.md$/, ""), domain: null, scope: meta.scope || "global",
        kind: null, content: body, tokens: comparisonTokens(body),
      });
    }
  }
  return rows;
}

function comparisonText(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, " ").trim();
}

function comparisonTokens(value) {
  const text = comparisonText(value);
  // 中文按单字集合比较：短句里“使用/不要”这类词频差异不应让近似句直接失配。
  const cjk = [...text].filter((ch) => /[㐀-鿿]/u.test(ch));
  const latin = text.match(/[a-z0-9_]+/g) || [];
  return new Set([...cjk, ...latin]);
}

function tokenSimilarity(left, right) {
  if (!left.size || !right.size) return 0;
  let overlap = 0;
  for (const token of left) if (right.has(token)) overlap += 1;
  return overlap / (left.size + right.size - overlap);
}

export function listCandidates(root, options = {}) {
  const requested = options.review_status;
  if (requested !== undefined && requested !== "all" && !REVIEW_STATUSES.includes(requested)) fail("review_status 不支持: " + requested, "REVIEW_STATUS_INVALID");
  const sort = options.sort || "created";
  if (!["created", "updated", "domain", "status"].includes(sort)) fail("sort 不支持: " + sort, "SORT_INVALID");
  const records = new Map();
  const contents = new Map();
  const byContent = new Map();
  const bySource = new Map();
  let activeDocs = [];
  try { activeDocs = activeDomainDocs(root, () => true, { strict: false }); } catch {}
  const activeIndex = activeDocs.map((doc) => ({
    id: doc.meta.id,
    domain: doc.meta.domain,
    scope: doc.meta.scope,
    kind: doc.meta.kind,
    content: doc.body || "",
    tokens: comparisonTokens(doc.body || ""),
  })).concat(legacyActiveDocuments(root));
  const activeByContent = new Map();
  for (const doc of activeIndex) {
    const key = comparisonText(doc.content);
    if (!activeByContent.has(key)) activeByContent.set(key, []);
    activeByContent.get(key).push(doc.id);
  }
  // 大队列不做 O(n²) 近似比较：保留精确重复、同来源冲突和活跃卡完全相同，避免列表卡死。
  let qualityLimited = false;
  const allows = sourceVisibility(root);
  for (const path of candidateRecords(root)) {
    const candidate = readJson(path), status = reviewStatus(candidate);
    const sourceRef = candidate.source?.source_ref || candidate.source_ref || null;
    if (!allows(sourceRef, candidate.scope)) continue;
    if (requested && requested !== "all" && requested !== status) continue;
    if (!requested && status !== "pending") continue;
    // 旧候选没有 content_sha256；读取时按正文回退，避免旧/新同文候选互相看不到。
    const hash = candidate.content_sha256 || (candidate.content ? sha256(candidate.content) : null);
    if (hash) {
      if (!byContent.has(hash)) byContent.set(hash, []);
      byContent.get(hash).push(candidate.candidate_id);
    }
    if (sourceRef) {
      if (!bySource.has(sourceRef)) bySource.set(sourceRef, []);
      bySource.get(sourceRef).push({ id: candidate.candidate_id, hash });
    }
    contents.set(candidate.candidate_id, { id: candidate.candidate_id, content: candidate.content || "", tokens: comparisonTokens(candidate.content), kind: candidate.kind || null, scope: candidate.scope });
    records.set(candidate.candidate_id, {
      candidate_id: candidate.candidate_id, state: candidate.state, review_status: status,
      kind: candidate.kind || null,
      primary_domain: candidate.primary_domain, domains: [...(candidate.domains || [])], scope: candidate.scope,
      summary: candidate.content ? candidate.content.replace(/\s+/g, " ").slice(0, 160) : null,
      source_ref: sourceRef, created_at: candidate.created_at, updated_at: candidate.updated_at || candidate.created_at,
      content_sha256: hash,
    });
  }
  qualityLimited = records.size > 300;
  for (const item of records.values()) {
    const self = contents.get(item.candidate_id);
    const exact = (byContent.get(item.content_sha256) || []).filter((id) => id !== item.candidate_id);
    const activeDuplicate = [...(self ? activeByContent.get(comparisonText(self.content)) || [] : [])];
    const activeNear = [], activeConflict = [];
    if (self && !qualityLimited) {
      for (const doc of activeIndex) {
        if (doc.scope !== self.scope) continue;
        if (item.primary_domain && doc.domain && doc.domain !== item.primary_domain) continue;
        if (self.kind && doc.kind && self.kind !== doc.kind) continue;
        if (activeDuplicate.includes(doc.id)) continue;
        const similarity = tokenSimilarity(self.tokens, doc.tokens);
        if (similarity >= 0.8) activeNear.push(doc.id);
        else if (similarity >= 0.55) activeConflict.push(doc.id);
      }
    }
    item.duplicate_of_active = [...new Set(activeDuplicate)];
    item.possible_duplicate_of_active = [...new Set(activeNear)].filter((id) => !item.duplicate_of_active.includes(id));
    item.possible_conflict_with_active = [...new Set(activeConflict)].filter((id) => !item.duplicate_of_active.includes(id) && !item.possible_duplicate_of_active.includes(id));
    if (qualityLimited) item.quality_limited = true;
    const near = [], possibleConflict = [];
    if (self && !qualityLimited) {
      for (const other of records.values()) {
        if (other.candidate_id === item.candidate_id) continue;
        const peer = contents.get(other.candidate_id);
        if (!peer || peer.kind !== self.kind || peer.scope !== self.scope) continue;
        if (String(peer.content).trim() === String(self.content).trim()) continue;
        const similarity = tokenSimilarity(self.tokens, peer.tokens);
        if (similarity >= 0.8) near.push(other.candidate_id);
        else if (similarity >= 0.55) possibleConflict.push(other.candidate_id);
      }
    }
    item.duplicate_of = exact;
    item.possible_duplicate_of = [...new Set(near)].filter((id) => !exact.includes(id));
    item.conflict_with = (bySource.get(item.source_ref) || [])
      .filter((other) => other.id !== item.candidate_id && other.hash !== item.content_sha256)
      .map((other) => other.id);
    item.possible_conflict_with = [...new Set(possibleConflict)].filter((id) => !exact.includes(id) && !item.conflict_with.includes(id));
  }
  const cmp = {
    created: (a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.candidate_id.localeCompare(b.candidate_id),
    updated: (a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) || a.candidate_id.localeCompare(b.candidate_id),
    domain: (a, b) => String(a.primary_domain || "unclassified").localeCompare(String(b.primary_domain || "unclassified")) || String(a.created_at).localeCompare(String(b.created_at)),
    status: (a, b) => String(a.review_status).localeCompare(String(b.review_status)) || String(a.created_at).localeCompare(String(b.created_at)),
  }[sort];
  return [...records.values()].sort(cmp);
}

export function getCandidate(root, candidateId) {
  const candidate = locateCandidate(root, candidateId).candidate;
  assertSourceVisible(root, candidate.source?.source_ref, candidate.scope);
  return candidate;
}

export function getCandidateSourcePointer(root, candidateId) {
  const candidate = locateCandidate(root, candidateId).candidate;
  return { candidate_id: candidate.candidate_id, source: candidate.source, scope: candidate.scope };
}

export function classifyCandidate(root, options = {}) {
  const actor = authorized(options, "候选归类");
  return withWriteLock(root, base => {
    const located = locateMutableCandidate(base, options.candidate_id), candidate = located.candidate;
    if (candidate.state !== "candidate" || reviewStatus(candidate) !== "pending") fail("只有待审候选可以归类", "CANDIDATE_NOT_PENDING");
    const primary = domain(options.primary_domain, "primary_domain");
    const domains = normalizeDomains(primary, options.domains);
    if (candidate.primary_domain) {
      if (candidate.primary_domain === primary && canonical(candidate.domains) === canonical(domains)) return { ok: true, idempotent: true, candidate, path: located.path };
      fail("已归类候选不能直接改域；请先编辑并重新归类", "CANDIDATE_ALREADY_CLASSIFIED");
    }
    const at = now();
    const updated = { ...candidate, primary_domain: primary, domains, updated_at: at, audit: [...candidate.audit, { event: "classified", at, actor, primary_domain: primary, domains }] };
    const path = moveCandidate(base, located, updated);
    return { ok: true, idempotent: false, candidate: updated, path };
  });
}

export function editCandidate(root, options = {}) {
  const actor = authorized(options, "候选编辑"), updatedContent = content(options.content);
  return withWriteLock(root, base => {
    const located = locateMutableCandidate(base, options.candidate_id), candidate = located.candidate;
    if (candidate.state !== "candidate" || ["confirmed", "rejected"].includes(reviewStatus(candidate))) fail("候选当前不可编辑", "CANDIDATE_NOT_EDITABLE");
    if (updatedContent === candidate.content) return { ok: true, idempotent: true, candidate, path: located.path };
    const at = now(), digest = sha256(updatedContent);
    const updated = {
      ...candidate, content: updatedContent, content_sha256: digest, primary_domain: null, domains: [],
      review_status: "pending", reconfirmation_required: true, updated_at: at,
      audit: [...candidate.audit, { event: "edited_reconfirmation_required", at, actor, previous_content_sha256: candidate.content_sha256, content_sha256: digest }],
    };
    const path = moveCandidate(base, located, updated);
    return { ok: true, idempotent: false, candidate: updated, path };
  });
}

function updateReview(root, options, next, event) {
  const actor = authorized(options, event === "deferred" ? "候选暂缓" : "候选恢复");
  return withWriteLock(root, base => {
    const located = locateMutableCandidate(base, options.candidate_id), candidate = located.candidate;
    if (candidate.state !== "candidate" || ["rejected", "confirmed"].includes(reviewStatus(candidate))) fail("候选当前不可更新审阅状态", "CANDIDATE_NOT_PENDING");
    if (reviewStatus(candidate) === next) return { ok: true, idempotent: true, candidate, path: located.path };
    if (event === "resumed" && reviewStatus(candidate) !== "deferred") fail("只有暂缓候选可以恢复", "CANDIDATE_NOT_DEFERRED");
    const at = now(), updated = { ...candidate, review_status: next, updated_at: at, audit: [...candidate.audit, { event, at, actor }] };
    const path = moveCandidate(base, located, updated);
    return { ok: true, idempotent: false, candidate: updated, path };
  });
}
export function deferCandidate(root, options = {}) { return updateReview(root, options, "deferred", "deferred"); }
export function resumeCandidate(root, options = {}) { return updateReview(root, options, "pending", "resumed"); }

function archiveCandidate(root, located, candidate) {
  const destination = auditCandidatePath(root, candidate.candidate_id);
  if (destination !== located.path && existsSync(destination)) fail(`候选审计记录已存在: ${candidate.candidate_id}`, "CANDIDATE_EXISTS_CONFLICT");
  atomicWrite(destination, candidate);
  if (located.path !== destination && existsSync(located.path)) unlinkSync(located.path);
  return destination;
}

export function rejectCandidate(root, options = {}) {
  const actor = authorized(options, "候选拒绝");
  const reason = options.reason === undefined ? null : content(options.reason);
  return withWriteLock(root, base => {
    const located = locateMutableCandidate(base, options.candidate_id), candidate = located.candidate;
    if (reviewStatus(candidate) === "rejected") return { ok: true, idempotent: true, candidate, path: located.path };
    if (candidate.state !== "candidate" || reviewStatus(candidate) === "confirmed") fail("候选当前不可拒绝", "CANDIDATE_NOT_REJECTABLE");
    const at = now(), digest = candidate.content_sha256 || sha256(candidate.content);
    const rejected = {
      schema_version: candidate.schema_version, candidate_id: candidate.candidate_id, state: "candidate", review_status: "rejected",
      content_sha256: digest, primary_domain: candidate.primary_domain, domains: [...candidate.domains], scope: candidate.scope,
      source: candidate.source ? { kind: candidate.source.kind, source_ref: candidate.source.source_ref } : null,
      created_at: candidate.created_at, updated_at: at, rejected_at: at, rejection_reason: reason,
      audit: [...candidate.audit, { event: "rejected", at, actor, reason, content_sha256: digest }],
    };
    const path = archiveCandidate(base, located, rejected);
    return { ok: true, idempotent: false, candidate: rejected, path };
  });
}

function confirmationPreview(root, candidate) {
  assertSourceVisible(root, candidate.source?.source_ref, candidate.scope);
  if (candidate.state !== "candidate" || reviewStatus(candidate) !== "pending") fail("只有待审候选可以确认", "CANDIDATE_NOT_PENDING");
  if (!candidate.primary_domain) fail("候选必须先由用户明确选择 primary_domain", "PRIMARY_DOMAIN_REQUIRED");
  const domains = normalizeDomains(candidate.primary_domain, candidate.domains);
  if (canonical(domains) !== canonical(candidate.domains)) fail("候选 domains 与 primary_domain 不一致", "DOMAINS_INVALID");
  const preview = {
    candidate_id: candidate.candidate_id, content: content(candidate.content), primary_domain: candidate.primary_domain,
    domains, scope: scope(candidate.scope), source: candidate.source,
  };
  // 2026-12-02（P5）：有显式类别才写入预览与实体。没有类别时不加空字段，
  //   既保持旧预览哈希不变，也让“无类别”保持为真正缺失而不是伪造的 null。
  if (candidate.kind) preview.kind = candidate.kind;
  // Include audit history so edit-then-revert and defer-then-resume invalidate an old preview.
  return { ok: true, preview, preview_hash: previewHash(root, "confirm", [preview, candidate.audit]) };
}

export function previewCandidate(root, candidateId) {
  return confirmationPreview(root, locateCandidate(root, candidateId).candidate);
}

function initialEntity(fields, memoryId, at, confirmation, audit) {
  const { content: body, ...metadata } = fields;
  return {
    schema_version: 1, ...metadata, current_memory_id: memoryId, created_at: at, updated_at: at,
    versions: [{ memory_id: memoryId, version: 1, state: "active", content: body, content_sha256: sha256(body), created_at: at, updated_at: at, confirmation, supersedes_memory_id: null, superseded_by: null }],
    audit: [audit],
  };
}

export function confirmCandidate(root, options = {}) {
  const actor = authorized(options, "候选确认");
  return withWriteLock(root, base => {
    const candidateId = id(options.candidate_id, "candidate_id");
    const auditPath = auditCandidatePath(base, candidateId);
    const pendingPaths = candidateIdPaths(base, candidateId).filter(path => path !== auditPath && existsSync(path));
    if (pendingPaths.length > 1) fail("候选存在多个待审副本", "CANDIDATE_DUPLICATE");
    const archived = existsSync(auditPath) ? readJson(auditPath) : null;
    const entityId = candidateEntityId(candidateId), memoryId = `${entityId}-v1`;
    const entityPaths = MEMORY_DOMAINS.map(primary_domain => entityPath(base, { primary_domain, entity_id: entityId }))
      .filter(path => existsSync(path));
    if (entityPaths.length > 1) fail("候选对应多个记忆实体", "CONFIRMATION_CONFLICT");
    const existing = entityPaths.length ? { path: entityPaths[0], entity: readJson(entityPaths[0]) } : null;
    const first = existing?.entity.versions?.find(version => version.memory_id === memoryId);
    if (archived?.review_status === "confirmed" && pendingPaths.length === 0) {
      if (archived.candidate_id !== candidateId || archived.confirmed_memory_id !== memoryId ||
          existing?.entity.entity_id !== entityId || existing.entity.candidate_id !== candidateId || !first) {
        fail("确认审计缺少对应记忆", "CONFIRMATION_CONFLICT");
      }
      assertEntitySourceVisible(base, existing.entity);
      if (first.confirmation?.preview_hash) requirePreview(options.preview_hash, first.confirmation.preview_hash);
      return { ok: true, write_state: "committed", idempotent: true, candidate: archived, memory: currentVersion(existing.entity), path: existing.path, candidate_audit: auditPath };
    }
    if (!pendingPaths.length) fail("找不到待审候选", archived ? "CANDIDATE_NOT_PENDING" : "CANDIDATE_NOT_FOUND");
    if (archived && archived.review_status !== "confirmed") fail("候选已有不同的审阅结果", "CONFIRMATION_CONFLICT");
    const candidate = readJson(pendingPaths[0]);
    if (candidate.candidate_id !== candidateId) fail("候选文件与 ID 不一致", "CONFIRMATION_CONFLICT");
    const { preview, preview_hash } = confirmationPreview(base, candidate);
    requirePreview(options.preview_hash, preview_hash);
    if (existing && (!first?.confirmation || existing.entity.entity_id !== entityId || existing.entity.candidate_id !== candidateId || first.content !== preview.content ||
        existing.entity.primary_domain !== preview.primary_domain || canonical(existing.entity.domains) !== canonical(preview.domains) ||
        existing.entity.scope !== preview.scope || canonical(existing.entity.source) !== canonical(preview.source) ||
        (first.confirmation.preview_hash && first.confirmation.preview_hash !== preview_hash))) {
      fail("已写入的记忆与候选不一致，请核对实体和审计后再恢复", "CONFIRMATION_CONFLICT");
    }
    const at = first?.confirmation.confirmed_at || now();
    const confirmedBy = first?.confirmation.actor || actor;
    const entity = existing?.entity || initialEntity({ ...preview, entity_id: entityId }, memoryId, at,
      { actor, confirmed_at: at, preview_hash }, { event: "confirmed", at, actor, candidate_id: candidateId });
    const path = existing?.path || entityPath(base, entity);
    const confirmed = {
      schema_version: candidate.schema_version, candidate_id: candidateId, state: "confirmed", review_status: "confirmed",
      content_sha256: sha256(preview.content), primary_domain: preview.primary_domain, domains: preview.domains,
      scope: preview.scope, source: preview.source, created_at: candidate.created_at, updated_at: at,
      confirmed_memory_id: memoryId, confirmed_at: at,
      audit: [...candidate.audit, { event: "confirmed", at, actor: confirmedBy, memory_id: memoryId, preview_hash }],
    };
    if (archived && (archived.candidate_id !== candidateId || archived.confirmed_memory_id !== memoryId ||
        archived.content_sha256 !== confirmed.content_sha256 || archived.audit?.at(-1)?.preview_hash !== preview_hash)) {
      fail("已存在的确认审计与本次确认不一致", "CONFIRMATION_CONFLICT");
    }
    if (!existing) atomicWrite(path, entity);
    try {
      // The entity is the commit. A retry may finish the audit or just remove the pending copy.
      if (!archived) atomicWrite(auditPath, confirmed);
      unlinkSync(pendingPaths[0]);
    } catch (error) {
      return { ok: false, code: "CONFIRMATION_AUDIT_PENDING", error: error.code || "AUDIT_WRITE_FAILED", write_state: "memory_written_audit_pending",
        candidate_id: candidateId, memory_id: memoryId, recovery: "retry_original_confirmation", path };
    }
    return { ok: true, write_state: "committed", idempotent: Boolean(existing), candidate: archived || confirmed, memory: currentVersion(entity), path, candidate_audit: auditPath };
  });
}

function directSource(root, ref, itemScope) {
  const sourceRef = text(ref, "source_ref");
  if (/^manual:[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(sourceRef)) return { kind: "manual", source_ref: sourceRef };
  if (!/^events\.db:cp-evt-v2:[a-f0-9]{32}$/.test(sourceRef)) fail("来源须为 manual:<标识> 或标准事件锚点", "SOURCE_INVALID");
  assertSourceVisible(root, sourceRef, itemScope, { requireUser: true });
  return { kind: "user_said", source_ref: sourceRef };
}

export function previewDirectActivation(root, options = {}) {
  const primary = domain(options.primary_domain, "primary_domain");
  const itemScope = scope(text(options.scope, "scope"));
  const preview = {
    activation_mode: "explicit_direct", candidate_id: null, content: content(options.content), primary_domain: primary,
    domains: normalizeDomains(primary, options.domains), scope: itemScope,
    source: directSource(baseOf(root), options.source_ref, itemScope),
  };
  return { ok: true, preview, preview_hash: previewHash(root, "activate", preview) };
}

export function activateDirect(root, options = {}) {
  const actor = authorized(options, "立即生效");
  return withWriteLock(root, base => {
    const { preview, preview_hash } = previewDirectActivation(base, options);
    requirePreview(options.preview_hash, preview_hash);
    const entityId = `direct-${preview_hash.slice(0, 24)}`, memoryId = `${entityId}-v1`;
    const path = entityPath(base, { entity_id: entityId, primary_domain: preview.primary_domain });
    if (existsSync(path)) {
      const entity = readJson(path);
      if (entity.audit?.[0]?.preview_hash !== preview_hash || entity.activation_mode !== "explicit_direct") fail("直写实体已存在且审计不符", "MEMORY_EXISTS_CONFLICT");
      return { ok: true, idempotent: true, write_state: "committed", memory: currentVersion(entity), path };
    }
    const at = now();
    const entity = initialEntity({ ...preview, entity_id: entityId }, memoryId, at, { actor, confirmed_at: at },
      { event: "activated", activation_mode: "explicit_direct", actor, at, source: preview.source, preview_hash,
        validation: { content: "passed", domains: "passed", scope: "passed", source: "passed" } });
    ensureProductLayout(base);
    // Store the audit and active version in the same atomic replacement.
    atomicWrite(path, entity);
    return { ok: true, idempotent: false, write_state: "committed", memory: currentVersion(entity), path };
  });
}

function currentVersion(entity) { return entity.versions.find(version => version.memory_id === entity.current_memory_id) || null; }

function sourceRefOf(entity) {
  const source = entity.source || {};
  if (typeof source.source_ref === "string" && source.source_ref) return source.source_ref;
  if (source.legacy_id) return `legacy:${source.legacy_id}`;
  if (source.legacy_source) return `legacy-source:${source.legacy_source}`;
  return null;
}

function originalEventRef(entity) {
  const ref = entity.source?.source_ref;
  return /^events\.db:cp-evt-v2:[a-f0-9]{32}$/.test(ref) ? ref : null;
}

function entitySourceVisible(allows, entity) {
  const precise = entity.source?.source_ref;
  // A standard event anchor is the authoritative source. A historical date-only
  // label must not keep hiding a card after its exact origin has been backfilled.
  if (typeof precise === "string" && /^events\.db:cp-evt-v2:[a-f0-9]{32}$/i.test(precise)) {
    return allows(precise, entity.scope);
  }
  return sourcesVisible(allows, entity.scope, precise, entity.source?.legacy_source, entity.source?.legacy_candidate_source_ref);
}

function assertEntitySourceVisible(root, entity) {
  if (!entitySourceVisible(sourceVisibility(root), entity)) fail("来源不可用，或不适用于该作用域", "SOURCE_UNAVAILABLE");
}

export function showMemoryVersion(root, memoryId) {
  const { entity } = locateEntity(root, memoryId);
  assertEntitySourceVisible(root, entity);
  const version = memoryId === entity.entity_id ? currentVersion(entity) : entity.versions.find(item => item.memory_id === memoryId);
  if (!version) fail("找不到指定记忆版本", "MEMORY_NOT_FOUND");
  return {
    ok: true, entity_id: entity.entity_id, primary_domain: entity.primary_domain, scope: entity.scope,
    current_memory_id: entity.current_memory_id, candidate_id: entity.candidate_id,
    original_source_ref: originalEventRef(entity), memory: version,
  };
}
function normalizeQuery(value) { return String(value || "").trim().toLocaleLowerCase(); }
function matches(query, body) {
  if (!query) return true;
  const textValue = String(body || "").toLocaleLowerCase();
  if (textValue.includes(query)) return true;
  const tokens = query.split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every(token => textValue.includes(token));
}

export function listConflicts(root, options = {}) {
  const requested = options.domain === undefined || options.domain === null || options.domain === "" ? null : domain(options.domain);
  const itemScope = options.scope ? scope(options.scope) : null;
  const allows = sourceVisibility(root);
  const groups = new Map();
  for (const filePath of entityFiles(root)) {
    const entity = readJson(filePath), version = currentVersion(entity);
    if (!version || version.state !== "active") continue;
    if (requested && entity.primary_domain !== requested) continue;
    if (itemScope && entity.scope !== itemScope) continue;
    if (!entitySourceVisible(allows, entity)) continue;
    const ref = entity.source?.source_ref;
    if (!ref) continue;
    const key = entity.scope + "|" + ref;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({
      entity_id: entity.entity_id, memory_id: version.memory_id,
      primary_domain: entity.primary_domain, scope: entity.scope,
      content_sha256: version.content_sha256 || sha256(version.content || ""),
      summary: String(version.content || "").replace(/\s+/g, " ").slice(0, 160),
    });
  }
  const conflicts = [...groups.entries()]
    .filter(([, items]) => new Set(items.map((item) => item.content_sha256)).size > 1)
    .map(([key, items]) => ({ source_ref: key.split("|").slice(1).join("|"), items }));
  return { ok: true, count: conflicts.length, groups: conflicts };
}

export function searchMemories(root, options = {}) {
  const crossDomain = options.cross_domain === true;
  const requested = options.domain === undefined || options.domain === null ? null : domain(options.domain);
  if (!requested && !crossDomain) fail("检索必须指定 domain，或显式使用 cross_domain", "DOMAIN_REQUIRED");
  if (requested && crossDomain) fail("domain 与 cross_domain 不能同时指定", "INVALID_ARGS");
  const itemScope = scope(options.scope === undefined ? "workspace" : options.scope);
  const query = normalizeQuery(options.query);
  const results = [];
  const allows = sourceVisibility(root);
  for (const path of entityFiles(root)) {
    const entity = readJson(path), version = currentVersion(entity);
    if (!version || version.state !== "active" || entity.scope !== itemScope) continue;
    if (requested && !entity.domains.includes(requested)) continue;
    if (!entitySourceVisible(allows, entity)) continue;
    if (!matches(query, `${version.content} ${entity.primary_domain} ${entity.domains.join(" ")}`)) continue;
    results.push({
      memory_id: version.memory_id, entity_id: entity.entity_id, version: version.version,
      content: version.content, primary_domain: entity.primary_domain, domains: [...entity.domains],
      scope: entity.scope, state: version.state, source: entity.source, source_ref: sourceRefOf(entity), source_kind: entity.source?.kind || null, score: query ? query.split(/\s+/).filter(token => version.content.toLocaleLowerCase().includes(token)).length : 0,
    });
  }
  results.sort((a, b) => Number(b.primary_domain === requested) - Number(a.primary_domain === requested) || b.score - a.score || a.memory_id.localeCompare(b.memory_id));
  return { ok: true, domain: requested, cross_domain: crossDomain, scope: itemScope, query: options.query || "", results };
}

export function residentDomainDocs(root, options = {}) {
  const crossDomain = options.crossDomain === true || options.cross_domain === true;
  const requested = options.domain === undefined || options.domain === null || options.domain === "" ? null : domain(options.domain);
  if (requested && crossDomain) fail("domain 与 cross_domain 不能同时指定", "INVALID_ARGS");
  // domain 与 scope 正交：显式域/跨域未传 scope 时不做 scope 过滤（原默认 workspace 会静默漏掉 global 偏好卡）。
  const lanes = requested || crossDomain
    ? [{ domain: requested, scope: options.scope === undefined ? null : scope(options.scope), primaryOnly: false }]
    : [{ domain: "project", scope: "workspace", primaryOnly: true }, { domain: "preference", scope: "global", primaryOnly: true }];
  const docs = activeDomainDocs(root, entity => lanes.some(lane =>
    (lane.scope === null || entity.scope === lane.scope) && (lane.domain === null ||
      (lane.primaryOnly ? entity.primary_domain === lane.domain : entity.domains.includes(lane.domain)))));
  return { docs, mode: crossDomain ? "cross" : requested ? "explicit" : "resident", domain: requested, crossDomain };
}

export function activeDomainDocs(root, accepts = () => true, options = {}) {
  const docs = [];
  const allows = sourceVisibility(root);
  for (const filePath of entityFiles(root)) {
    let entity, version;
    try { entity = readJson(filePath); version = currentVersion(entity); } catch (error) { if (options.strict !== false) throw error; continue; }
    if (!version || version.state !== "active" || !accepts(entity) || !entitySourceVisible(allows, entity)) continue;
    const title = String(version.content.split("\n")[0] || "").trim().slice(0, 60) || entity.entity_id;
    const meta = {
      id: version.memory_id, created: version.created_at, status: "🟢当前", scope: entity.scope, title,
      lane: "domain", domain: entity.primary_domain, domains: [...entity.domains], type: entity.primary_domain,
      entity_id: entity.entity_id, state: version.state, kind: entity.kind || null, source: entity.source, source_ref: sourceRefOf(entity), source_kind: entity.source?.kind || null, candidate_id: entity.candidate_id,
      original_event_ref: originalEventRef(entity),
    };
    const raw = `---\nid: ${meta.id}\ncreated: ${meta.created}\nstatus: ${meta.status}\nscope: ${meta.scope}\ntitle: ${title}\ndomain: ${meta.domain}\nlane: domain\n---\n\n${version.content}`;
    docs.push({ id: version.memory_id, path: `${filePath}#${version.memory_id}`, raw, body: version.content, meta });
  }
  return docs;
}

function correctionPreview(root, entity, expectedId, nextContent) {
  assertEntitySourceVisible(root, entity);
  const old = currentVersion(entity);
  if (!old || old.state !== "active") fail("记忆当前不可纠正", "MEMORY_NOT_ACTIVE");
  if (expectedId !== old.memory_id) fail(`当前卡已变更为 ${old.memory_id}，请查看后重新预览`, "MEMORY_VERSION_STALE");
  const preview = { entity_id: entity.entity_id, expected_memory_id: old.memory_id, old_content: old.content, content: content(nextContent),
    primary_domain: entity.primary_domain, domains: entity.domains, scope: entity.scope };
  return { ok: true, preview, preview_hash: previewHash(root, "correct", preview) };
}

export function previewCorrection(root, options = {}) {
  const expectedId = options.memory_id;
  const { entity } = locateEntity(root, expectedId);
  return correctionPreview(root, entity, expectedId, options.content);
}

function verifyCorrection(root, entity, old, next) {
  let verification;
  try {
    const lane = { domain: entity.primary_domain, scope: entity.scope };
    const oldProbe = searchMemories(root, { ...lane, query: old.content });
    const newProbe = searchMemories(root, { ...lane, query: next.content });
    verification = {
      old_version_stopped: !oldProbe.results.some(item => item.memory_id === old.memory_id),
      new_version_retrievable: newProbe.results.some(item => item.memory_id === next.memory_id),
    };
  } catch (error) {
    verification = { old_version_stopped: null, new_version_retrievable: null, probe_error: error.code || "SEARCH_FAILED" };
  }
  const verified = verification.old_version_stopped === true && verification.new_version_retrievable === true;
  return { ok: verified, write_state: "committed", old, memory: next, verification,
    ...(verified ? {} : { code: "VERIFICATION_FAILED", recovery: { action: "reverify_correction", memory_id: next.memory_id } }) };
}

export function reverifyCorrection(root, memoryId) {
  const { entity } = locateEntity(root, memoryId);
  assertEntitySourceVisible(root, entity);
  const next = currentVersion(entity);
  if (next?.memory_id !== memoryId) fail("该卡已不是当前版本", "MEMORY_VERSION_STALE");
  const old = entity.versions.find(version => version.memory_id === next.supersedes_memory_id);
  if (!old) fail("缺少纠错前的版本", "CORRECTION_NOT_FOUND");
  const result = verifyCorrection(root, entity, old, next);
  // The read-only check does not acquire the write lock. Detect a concurrent correction.
  if (locateEntity(root, memoryId).entity.current_memory_id !== memoryId) fail("验证期间当前卡已变更", "MEMORY_VERSION_STALE");
  return result;
}

export function archiveMemory(root, options = {}) {
  const actor = authorized(options, "记忆归档");
  return withWriteLock(root, (base) => {
    const located = locateEntity(base, options.memory_id), entity = located.entity;
    // 归档是**降低**暴露：把当前版本移出默认出口，不向任何检索/注入返回正文。
    // 因此这里**不查来源可见性**——原来查了，导致「来源坏掉的卡永远退不了场」的死结
    // （2026-12-01 实测：无来源活跃卡 archive 返回 SOURCE_UNAVAILABLE，既隐藏不了也归档不了）。
    // 读取/纠错/激活那些**会暴露内容**的操作仍然查。来源状态如实记进审计供追溯。
    const sourceVisibleAtArchive = entitySourceVisible(sourceVisibility(base), entity);
    const current = currentVersion(entity);
    if (current.state === "archived") return { ok: true, write_state: "unchanged", idempotent: true, memory: current, path: located.path };
    if (current.state !== "active") fail("只有活跃版本可以归档", "MEMORY_NOT_ACTIVE");
    const at = now();
    const updated = {
      ...entity, updated_at: at,
      versions: entity.versions.map((version) => version.memory_id === current.memory_id ? { ...version, state: "archived", archived_at: at, updated_at: at } : version),
      audit: [...entity.audit, { event: "archived", at, actor, memory_id: current.memory_id, source_visible: sourceVisibleAtArchive }],
    };
    atomicWrite(located.path, updated);
    return { ok: true, write_state: "committed", idempotent: false, memory_id: current.memory_id, previous_state: current.state, state: "archived", path: located.path };
  });
}

export function correctMemory(root, options = {}) {
  const actor = authorized(options, "记忆纠错");
  return withWriteLock(root, base => {
    const located = locateEntity(base, options.memory_id), entity = located.entity;
    const { preview, preview_hash } = correctionPreview(base, entity, options.memory_id, options.content);
    requirePreview(options.preview_hash, preview_hash);
    const old = currentVersion(entity), nextContent = preview.content;
    if (nextContent === old.content) return { ok: true, write_state: "unchanged", idempotent: true, memory: old, path: located.path };
    const versionNumber = Math.max(...entity.versions.map(item => Number(item.version) || 0)) + 1;
    const at = now(), memoryId = `${entity.entity_id}-v${versionNumber}`;
    const oldVersion = { ...old, state: "superseded", superseded_by: memoryId, updated_at: at };
    const nextVersion = {
      memory_id: memoryId, version: versionNumber, state: "active", content: nextContent, content_sha256: sha256(nextContent),
      created_at: at, updated_at: at, confirmation: { actor, confirmed_at: at }, supersedes_memory_id: old.memory_id, superseded_by: null,
    };
    const updatedEntity = {
      ...entity, current_memory_id: memoryId, updated_at: at,
      versions: [...entity.versions.filter(item => item.memory_id !== old.memory_id), oldVersion, nextVersion],
      audit: [...entity.audit, { event: "corrected", at, actor, from: old.memory_id, to: memoryId, preview_hash }],
    };
    atomicWrite(located.path, updatedEntity);
    return { ...verifyCorrection(base, updatedEntity, oldVersion, nextVersion), idempotent: false, path: located.path };
  });
}

export function inspectProduct(root) {
  const candidates = candidateRecords(root).map(path => readJson(path));
  const entities = entityFiles(root).map(path => readJson(path));
  return {
    ok: true,
    counts: {
      candidates: candidates.length,
      candidate_by_review_status: candidates.reduce((result, candidate) => { const key = reviewStatus(candidate); result[key] = (result[key] || 0) + 1; return result; }, {}),
      entities: entities.length,
      active_memories: entities.filter(entity => currentVersion(entity)?.state === "active").length,
      memories_by_primary_domain: entities.reduce((result, entity) => { result[entity.primary_domain] = (result[entity.primary_domain] || 0) + 1; return result; }, {}),
    },
  };
}

/**
 * 决定查询（P5）：只认显式 kind=decision，不按 type/tag/标题推断。
 * 每条返回内容、时间、当前状态、依据、来源；同主题键的两条活跃决定并排。
 */
export function listDecisions(root, options = {}) {
  const allows = sourceVisibility(root);
  const decisions = [];
  const skipped = { not_decision: 0, hidden: 0 };
  for (const filePath of entityFiles(root)) {
    const entity = readJson(filePath);
    if (entity.kind !== "decision") { skipped.not_decision += 1; continue; }
    if (!sourcesVisible(allows, entity.scope, entity.source?.source_ref, entity.source?.legacy_source)) { skipped.hidden += 1; continue; }
    for (const version of entity.versions || []) {
      if (options.state === "active" && version.state !== "active") continue;
      decisions.push({
        memory_id: version.memory_id,
        entity_id: entity.entity_id,
        content: version.content,
        decided_at: version.created_at,
        state: version.state,
        basis: entity.source?.source_ref || null,
        source: {
          candidate_id: entity.candidate_id || null,
          legacy_id: entity.source?.legacy_id || null,
          legacy_source: entity.source?.legacy_source || null,
        },
        decision_key: entity.decision_key || null,
        scope: entity.scope,
        primary_domain: entity.primary_domain,
      });
    }
  }
  const byKey = new Map();
  for (const item of decisions) {
    if (item.state !== "active" || !item.decision_key) continue;
    if (!byKey.has(item.decision_key)) byKey.set(item.decision_key, []);
    byKey.get(item.decision_key).push(item);
  }
  const conflicts = [...byKey.entries()].filter(([, items]) => items.length > 1).map(([key, items]) => ({ key, items }));
  return { ok: true, count: decisions.length, decisions, conflicts, skipped };
}

/** 给已确认的决定设置主题键（用于冲突并排）；只接受 kind=decision 的实体。 */
export function tagDecisionKey(root, options = {}) {
  const actor = authorized(options, "决定主题键标记");
  const key = String(options.key || "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(key)) fail("决定主题键非法（字母数字与 ._-，2-64 位）", "DECISION_KEY_INVALID");
  return withWriteLock(root, base => {
    const located = locateEntity(base, options.memory_id);
    const entity = located.entity;
    assertEntitySourceVisible(base, entity);
    if (entity.kind !== "decision") fail("只有明确标记为决定的实体才能设置主题键", "NOT_A_DECISION");
    if (entity.decision_key === key) return { ok: true, idempotent: true, decision_key: key };
    const at = now();
    const updated = { ...entity, decision_key: key, updated_at: at, audit: [...entity.audit, { event: "decision_key_set", at, actor, key }] };
    atomicWrite(located.path, updated);
    return { ok: true, idempotent: false, decision_key: key, entity_id: entity.entity_id };
  });
}
