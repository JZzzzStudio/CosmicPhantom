// scripts/review-memory-cards.mjs — P1-10：活跃卡逐张语义复核初筛 + 归档卡抽样。
// 只读，绝不修改实体。产出报告 + 建议归档候选清单（不可逆操作只列不执行）。
import fs from "node:fs";
import path from "node:path";

const ROOT = process.argv.includes("--root") ? process.argv[process.argv.indexOf("--root") + 1] : process.cwd();
const DOMAINS = ["project", "preference", "knowledge"];

function loadEntities(domain, stateFilter) {
  const dir = path.join(ROOT, "domains", domain, "memories");
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    let e; try { e = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { continue; }
    const cur = (e.versions || []).find(v => v.memory_id === e.current_memory_id);
    if (!cur) continue;
    if (stateFilter && cur.state !== stateFilter) continue;
    out.push({ domain, entity_id: e.entity_id, scope: e.scope, source: e.source || {}, created: e.created_at, updated: cur.updated_at, state: cur.state, content: cur.content || "", version: cur.version });
  }
  return out;
}

function titleOf(content) { return (content.split("\n").find(l => l.trim()) || "").replace(/^#+\s*/, "").trim(); }
function bodyOf(content) { return content.replace(/^---[\s\S]*?---\s*/, "").replace(/^#+\s*[^\n]*\n?/, "").trim(); }
function dice(a, b) {
  const A = new Set(a.replace(/\s/g, "")), B = new Set(b.replace(/\s/g, ""));
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const x of A) if (B.has(x)) inter++;
  return 2 * inter / (A.size + B.size);
}

const active = DOMAINS.flatMap(d => loadEntities(d, "active"));
const archived = DOMAINS.flatMap(d => loadEntities(d, "archived"));
// 待办实体（2026-12-04 新落）不算复核疑点
const isTodo = (e) => /# \[待办\]/.test(e.content);
const reviewable = active.filter(e => !isTodo(e));
const todos = active.filter(isTodo);

const findings = [];
// 1. 无来源：既无 source_ref 也无 legacy_id/legacy_source（legacy 卡存 legacy_id，fallback 在读时算，不算无来源）
for (const e of reviewable) {
  const ref = e.source.source_ref || "";
  const hasLegacy = e.source.legacy_id || e.source.legacy_source;
  if (!ref && !hasLegacy) findings.push({ id: e.entity_id, domain: e.domain, type: "无来源", evidence: `source 无 source_ref/legacy_id/legacy_source`, suggest: "补来源或归档" });
}
// 2. 近似重复（dice ≥ 0.82）
for (let i = 0; i < reviewable.length; i++) for (let j = i + 1; j < reviewable.length; j++) {
  const a = reviewable[i], b = reviewable[j];
  if (a.domain !== b.domain) continue;
  const sim = dice(bodyOf(a.content), bodyOf(b.content));
  if (sim >= 0.82) findings.push({ id: a.entity_id, domain: a.domain, type: "近似重复", evidence: `与 ${b.entity_id} 字符 Dice=${sim.toFixed(2)}`, suggest: "合并或归档其一" });
}
// 3. 推断/摘要当事实（正文含推断标记但 active）
for (const e of reviewable) {
  const body = bodyOf(e.content);
  if (/(推断|推测|自评|摘要|可能|大概|应该是)/.test(body.slice(0, 80)) && !/已确认|用户说|原话/.test(body)) {
    findings.push({ id: e.entity_id, domain: e.domain, type: "推断当事实", evidence: `正文开头含推断词：${body.slice(0, 40)}`, suggest: "降为待验证或补证据" });
  }
}
// 4. 标题与正文关系：本库标题即正文首行（用户原话截断），「标题关键词不在正文」启发式实测全误报，已移除。
//   语义正确性/相关性需人工逐张判断，不假装自动化。

// 归档卡抽样（每域抽 5 张，确认归档理由）
const sample = [];
for (const d of DOMAINS) {
  const arch = archived.filter(e => e.domain === d);
  for (const e of arch.slice(0, 5)) sample.push({ id: e.entity_id, domain: d, title: titleOf(e.content).slice(0, 40), versions: e.version });
}

const byDomain = {};
for (const d of DOMAINS) byDomain[d] = { active: active.filter(e => e.domain === d).length, reviewable: reviewable.filter(e => e.domain === d).length, archived: archived.filter(e => e.domain === d).length };
const byType = {};
for (const f of findings) byType[f.type] = (byType[f.type] || 0) + 1;

const report = {
  generatedAt: new Date().toISOString(),
  totals: { active: active.length, todos: todos.length, reviewable: reviewable.length, archived: archived.length },
  byDomain, findingsCount: findings.length, byType,
  findings, archiveSample: sample,
};
fs.writeFileSync(path.join(ROOT, "pro", "关于记忆卡复核-2026-12-07.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ totals: report.totals, byDomain, findingsCount: findings.length, byType, archiveSampled: sample.length }, null, 2));