#!/usr/bin/env node
/**
 * eval-retrieval.js — 检索黄金集跑分器（P1-1，2026-08-28）
 *
 * 用法：node eval-retrieval.js [--root <r>] [--k 5] [--case G-001,G-002]
 *                            [--bm25-only] [--abstain] [--legacy-only]
 *
 * P2-01（2026-12-01）：
 *   · 检索选项带 root → 与建库侧同判据合并 domains/。原来只传 memoryDir，
 *     三域迁移后等于「在 1 张旧卡上跑黄金集」，分数不代表活跃卡集合。
 *   · scope.docSet 记录本次文档集（总数/旧 lane/域 lane/模式/降级原因），
 *     两次跑分必须对同一集合才可比。
 *   · 逐题记 ms，汇总 avgMs/p95Ms；--abstain 时记 no-answer 题的弃权率。
 *   · --legacy-only 为逃生开关，用于隔离域层影响做同集对比。
 *
 * 指标（0812 对标 P0-P1 建议）：
 *   Recall@K      期望集合命中率（逐题：|命中|/|期望|，宏平均）
 *   MRR           首个期望结果的排名倒数均值
 *   NDCG@K        二元相关度的归一化折损累计增益
 *   无关召回率     期望空题中"top1 仍出结果"的占比（越低越好）
 *   冲突命中率     fold 代表为 🕰️过去 但存在 🟢当前 期望的题数（越低越好）
 *   token 成本代理 逐题 topK snippet 字节量总和均值（量级监控，非精确 token）
 *
 * 检索链与 search 命令同口径：retrieveMemoriesHybrid → 回退 retrieveMemories（fail-open）。
 * 真源只读：本脚本零写入，可随时跑；改库/改检索链后重跑，作为验收门槛。
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { retrieveMemories, retrieveMemoriesHybrid, mergeDomainDocs, loadMemoryDocs } from "../memory-retrieval.js";
import { uniqueBinaryNdcg } from "./retrieval-metrics.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const ROOT = get("--root") || join(__dirname, "..");
const K = Number(get("--k") || 5);
const BM25_ONLY = args.includes("--bm25-only");
// P2-01（2026-12-01）：弃权是 opt-in（search --abstain 同口径），评测要能单独量它。
const ABSTAIN = args.includes("--abstain");
// 逃生开关：只评旧 lane，用于「同集对比」时隔离域层影响。
const LEGACY_ONLY = args.includes("--legacy-only");
const only = get("--case") ? get("--case").split(",") : null;
const MEMORY_DIR = join(ROOT, "memories");
// 检索选项必须与建库侧同判据：带 root 才会合并 domains/。
//   原来只传 memoryDir → mergeDomainDocs 直接返回旧 lane，
//   三域迁移后等于「在 1 张旧卡上跑黄金集」，分数再高也不代表活跃卡集合。
const RETRIEVE_OPTS = LEGACY_ONLY ? { memoryDir: MEMORY_DIR } : { memoryDir: MEMORY_DIR, root: ROOT };

// --set <name> → golden-<name>.json；缺省 golden-set.json。
//   P2-01：三域活跃卡集的题目锚在迁移后的 memory_id 上，与公开三套题集分开存放
//   （公开仓不放真实记忆内容），故需要能按名加载实例本地题集。
const SET = get("--set");
const setName = !SET ? "golden-set.json" : SET === "golden" ? "golden-set.json" : `golden-${SET}.json`;
const gold = JSON.parse(readFileSync(join(__dirname, setName), "utf8"));
let cases = only ? gold.cases.filter(c => only.includes(c.id)) : gold.cases;
// heldout 集：期望为关键词级锚（expect_keyword），命中判定=结果 id/路径/标题/snippet 含任一关键词
for (const c of cases) {
  if (c.expect_keyword) c.expect = Array.isArray(c.expect_keyword) ? c.expect_keyword : [c.expect_keyword];
}
// 旧卡号 → 活跃实体号（只映射 active；归档锚点保持原样，如实失败）
const ANCHOR_MAP = legacyAnchorMap(ROOT);
for (const c of cases) {
  if (Array.isArray(c.expect)) c.expect = c.expect.map(exp => ANCHOR_MAP.get(String(exp)) || exp);
}

// 2026-12-07：黄金集锚点写于三域迁移前，用的是旧卡号 20260811-0054 这类 legacy_id。
//   迁移后结果 id 是实体 id，评测若不做旧号→实体号映射，会把命中全判成 miss（黄金集假红）。
//   只映射仍然 active 的实体；归档/缺失的锚点保持原样，让它们如实失败（题集该重定基）。
function legacyAnchorMap(root) {
  const map = new Map();
  for (const domain of ["project", "preference", "knowledge"]) {
    const dir = join(root, "domains", domain, "memories");
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      try {
        const entity = JSON.parse(readFileSync(join(dir, name), "utf8"));
        const version = (entity.versions || []).find(v => v.memory_id === entity.current_memory_id)
          || (entity.versions || [])[entity.versions.length - 1];
        if (!version || version.state !== "active") continue;
        if (entity.source?.legacy_id) map.set(String(entity.source.legacy_id), entity.entity_id);
      } catch {}
    }
  }
  return map;
}

function isMatch(r, exp) {
  if (Array.isArray(exp)) return exp.some(e => isMatch(r, e));
  if (r.id === exp || (r.path || "").includes(exp)) return true;   // 精确 id 锚（golden-set）
  // 2026-12-07：三域迁移后结果 id 是实体 id，旧卡号只在 source.legacy_id / source_ref；
  //   评测仍按旧卡号锚定，不读这两个字段就会把命中判成 miss（黄金集假红）。
  if (r.source?.legacy_id === exp || r.source?.source_ref === exp) return true;
  const hay = (String(r.title || "") + " " + String(r.snippet || "")).toLowerCase();
  return hay.includes(String(exp).toLowerCase());                   // 关键词级锚（heldout / adversarial）
}
function hitRank(results, expectIds) {
  // 返回 {firstRank, hitSet}：命中判定 = isMatch（id 精确 / 关键词）
  const hitSet = new Set();
  let firstRank = null;
  results.forEach((r, i) => {
    for (const exp of expectIds) {
      if (isMatch(r, exp)) { hitSet.add(exp); if (firstRank === null) firstRank = i + 1; }
    }
  });
  return { firstRank, hitSet };
}

function ndcgFor(results, expect, k) {
  const matchesByRank = results.slice(0, k).map((r) => expect.filter((exp) => isMatch(r, exp)));
  return uniqueBinaryNdcg(matchesByRank, expect.length, k);
}

async function main() {
  // 期望条目状态映射：conflict 判定需要知道期望是否本身就是 🕰️过去（期望即过去 ≠ 冲突）
  const statusById = new Map(mergeDomainDocs(loadMemoryDocs(MEMORY_DIR), RETRIEVE_OPTS).docs.map(d => [d.meta?.id, d.meta?.status || "🟢当前"]));
  const rows = [];
  for (const c of cases) {
    let result = null, mode = "bm25";
    const opts = { ...RETRIEVE_OPTS, top: K, ...(ABSTAIN ? { abstain: true } : {}) };
    const t0 = process.hrtime.bigint();
    if (!BM25_ONLY) {
      try { result = await retrieveMemoriesHybrid(c.query, opts); if (result) mode = "hybrid"; } catch {}
    }
    if (!result) result = retrieveMemories(c.query, opts);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const results = result.results || [];
    const expect = c.expect || [];
    const { firstRank, hitSet } = hitRank(results, expect);
    const ndcg = ndcgFor(results, expect, K);
    const forbidHit = (c.forbid || []).filter(fid => results.some(r => r.id === fid || (r.path || "").includes(fid)));
    // conflict：期望含 🟢当前 版本，但召回结果里该 topic 的代表是 🕰️过去（该出当前却出了过去）；
    // 期望本身就是过去条目的题（如状态回填考点）不算冲突。
    const expectHasCurrent = expect.some(exp => (statusById.get(exp) || "").includes("当前"));
    const pastRepHit = expectHasCurrent && results.some(r => r.status === "🕰️过去" && expect.some(exp => r.id === exp || (r.path || "").includes(exp)));
    const bytes = results.reduce((s, r) => s + Buffer.byteLength(r.snippet || ""), 0);
    rows.push({
      id: c.id, 考点: c.考点, mode, top1: results[0]?.id || null, top1Score: results[0]?.score ?? 0,
      maxSim: result.maxSim, lowConfidence: result.lowConfidence || undefined,
      recall: expect.length ? +(hitSet.size / expect.length).toFixed(4) : null,
      mrr: firstRank ? +(1 / firstRank).toFixed(4) : 0, ndcg,
      forbidHit: forbidHit.length ? forbidHit : undefined,
      pastRepHit: pastRepHit || undefined,
      strictTop1Pass: c.strict_top1 ? !!(results[0] && isMatch(results[0], expect)) : undefined,
      strictTop3Pass: c.strict_top3 ? results.slice(0, 3).some(r => isMatch(r, expect)) : undefined,
      bytes,
      ms: +ms.toFixed(1),
      verdict: result.verdict || undefined,
      abstained: result.verdict === "no_evidence" || undefined,
      domainFallback: result.domain_fallback || undefined,
      note: c.note,
    });
  }

  const judged = rows.filter(r => r.recall !== null);
  const irr = rows.filter(r => r.考点 === "无关召回");
  const summary = {
    at: new Date().toISOString(), k: K, cases: rows.length, mode: rows[0]?.mode,
    strategy: BM25_ONLY ? "bm25-only" : "production-default",
    metricVersion: "unique-binary-anchor-v2",
    recallAtK: judged.length ? +(judged.reduce((s, r) => s + r.recall, 0) / judged.length).toFixed(4) : null,
    mrr: judged.length ? +(judged.reduce((s, r) => s + r.mrr, 0) / judged.length).toFixed(4) : null,
    ndcg: judged.filter(r => r.ndcg !== null).length
      ? +(judged.filter(r => r.ndcg !== null).reduce((s, r) => s + r.ndcg, 0) / judged.filter(r => r.ndcg !== null).length).toFixed(4) : null,
    irrelevantRate: irr.length ? +(irr.filter(r => r.top1Score > 0).length / irr.length).toFixed(4) : null,
    conflictHits: rows.filter(r => r.pastRepHit).map(r => r.id),
    strictTop1Pass: rows.filter(r => r.strictTop1Pass === true).length,
    strictTop1Total: rows.filter(r => r.strictTop1Pass !== undefined).length,
    strictTop1Fail: rows.filter(r => r.strictTop1Pass === false).map(r => r.id),
    strictTop3Pass: rows.filter(r => r.strictTop3Pass === true).length,
    strictTop3Total: rows.filter(r => r.strictTop3Pass !== undefined).length,
    strictTop3Fail: rows.filter(r => r.strictTop3Pass === false).map(r => r.id),
    avgBytes: Math.round(rows.reduce((s, r) => s + r.bytes, 0) / rows.length),
    // P2-01：耗时与弃权必须与命中率同表记录，否则「更准但更慢」无法判定
    avgMs: +(rows.reduce((s, r) => s + r.ms, 0) / rows.length).toFixed(1),
    p95Ms: +([...rows.map(r => r.ms)].sort((a, b) => a - b)[Math.min(rows.length - 1, Math.floor(rows.length * 0.95))] || 0).toFixed(1),
    abstainEnabled: ABSTAIN,
    noAnswerCases: irr.length,
    abstainedOnNoAnswer: irr.filter(r => r.abstained).length,
    abstainRate: irr.length ? +(irr.filter(r => r.abstained).length / irr.length).toFixed(4) : null,
    failList: rows.filter(r => (r.recall !== null && r.recall < 1) || r.forbidHit).map(r => r.id),
  };
  // 文档集指纹：证明「同一活跃卡集合」，而不是各跑各的
  const docSet = mergeDomainDocs(loadMemoryDocs(MEMORY_DIR), RETRIEVE_OPTS);
  const scope = {
    set: SET || "golden",
    questions: cases.length,
    k: Number(get("--k") || 5),
    docSet: {
      total: docSet.docs.length,
      legacy: docSet.docs.filter(d => d.meta?.lane !== "domain").length,
      domain: docSet.docs.filter(d => d.meta?.lane === "domain").length,
      mode: LEGACY_ONLY ? "legacy-only" : (docSet.domainMode || "legacy"),
      fallback: docSet.domainFallback || null,
    },
    note: "仅代表该题集与该文档集；不可外推为通用记忆能力",
  };
  process.stdout.write(JSON.stringify({ scope, summary, rows }, null, 2) + "\n");
}

main().catch(e => { process.stderr.write(String(e?.stack || e) + "\n"); process.exit(1); });
