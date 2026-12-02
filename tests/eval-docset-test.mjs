#!/usr/bin/env node
/**
 * eval-docset-test.mjs — 评测文档集与建库同判据（P2-01，2026-12-01）
 *
 * 病根：eval-retrieval.js 原来只传 memoryDir，不传 root → mergeDomainDocs 直接返回旧 lane。
 *   三域迁移后活跃卡主体在 domains/，等于「在 1 张旧卡上跑黄金集」，
 *   分数再高也不代表活跃卡集合；而 embed.js build 同样只读 memories/，
 *   向量 297 条对记忆 1 张 → cardsDigest 永远不符 → 混合检索静默退化纯 BM25。
 * 判据：评测与建库必须用同一份文档集；scope.docSet 要把集合规模显式记下来；
 *   耗时与弃权必须与命中率同表；--legacy-only 逃生开关要真能隔离域层。
 *
 * 全部用合成夹具，不含任何真实记忆内容。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const HERE = import.meta.dirname;
const REPO = join(HERE, "..");
const NODE = process.execPath;
const SB = mkdtempSync(join(tmpdir(), "cp-eval-docset-"));
const ROOT = join(SB, "instance");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
const put = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s, "utf8"); };
const sha = (s) => createHash("sha256").update(s).digest("hex");

// ---- 合成实例：1 张旧 lane 卡 + 3 张域卡（两域）----
for (const d of ["memories", "domains/project/memories", "domains/preference/memories", "daily", ".context", "core", "eval"]) mkdirSync(join(ROOT, d), { recursive: true });
put(join(ROOT, "memories/2026-11.md"), "---\nid: legacy-0001\ncreated: 2026-11-01T00:00:00Z\nstatus: 🟢当前\ntype: 事件\ntags: [合成]\nscope: global\n---\n[事件·legacy-0001] 旧 lane 合成卡：蓝鲸灯塔的守夜人\n");
function entity(domain, id, content, scope) {
  const e = {
    schema_version: 1, entity_id: id, primary_domain: domain, domains: [domain], scope,
    source: { kind: "manual" }, current_memory_id: id + "-v1",
    versions: [{ memory_id: id + "-v1", version: 1, state: "active", content, content_sha256: sha(content), created_at: "2026-11-01T00:00:00.000Z" }],
    created_at: "2026-11-01T00:00:00.000Z", updated_at: "2026-11-01T00:00:00.000Z", audit: [],
  };
  put(join(ROOT, "domains", domain, "memories", id + ".json"), JSON.stringify(e, null, 2) + "\n");
  return id + "-v1";
}
const P1 = entity("project", "ent-alpha", "[项目·alpha] 合成项目卡：琥珀渡口的摆渡人只在夜间开船", "workspace");
const P2 = entity("project", "ent-beta", "[项目·beta] 合成项目卡：青铜钟楼的报时员每天正午敲钟", "workspace");
const G1 = entity("preference", "ent-gamma", "[偏好·gamma] 合成偏好卡：回复必须先给结论再给理由", "global");

// ---- 沙箱评测器：拷引擎 + eval，题目锚在域卡 memory_id 上 ----
const ENGINE_FILES = ["memory-retrieval.js", "memory-domains.js", "embed.js", "embed-tokenizer.js", "link-graph.js", "skills-sync.js", "validate.js", "current-state.js", "package.json",
  "lib/failopen.js", "lib/source-visibility.js", "lib/text-budget.js", "lib/state-contract.js", "lib/state-render.js", "lib/project.js", "lib/context-contract.cjs", "lib/binary-vec.js", "lib/memory-feedback.js"];
for (const f of ENGINE_FILES) { const d = join(SB, f); mkdirSync(dirname(d), { recursive: true }); copyFileSync(join(REPO, f), d); }
mkdirSync(join(SB, "eval"), { recursive: true });
for (const f of ["eval-retrieval.js", "retrieval-metrics.js"]) copyFileSync(join(REPO, "eval", f), join(SB, "eval", f));
const CASES = [
  { id: "D-01", 考点: "同义表达", query: "渡口摆渡人什么时候开船", expect: [P1] },
  { id: "D-02", 考点: "术语直查", query: "青铜钟楼 报时员 正午", expect: [P2] },
  { id: "D-03", 考点: "偏好", query: "回复的结论和理由顺序", expect: [G1] },
  { id: "D-04", 考点: "无关召回", query: "外星飞船恐龙化石量子纠缠", expect: [] },
];
put(join(SB, "eval/golden-docset.json"), JSON.stringify({ version: 1, note: "合成夹具", cases: CASES }, null, 2));
put(join(ROOT, "reply-policy.json"), JSON.stringify({ revision: 1, rules: [], forbidden: [] }));
put(join(ROOT, "inject.config.json"), JSON.stringify({ recoveryBytes: 4000 }));

const evalRun = (extra = []) => {
  const r = spawnSync(NODE, ["--experimental-sqlite", join(SB, "eval/eval-retrieval.js"), "--root", ROOT, "--set", "docset", "--k", "5", ...extra], { cwd: SB, encoding: "utf8", timeout: 180000 });
  try { return JSON.parse(r.stdout); } catch { return { error: String(r.stdout || r.stderr).slice(0, 300) }; }
};

console.log("\n[1] 评测文档集覆盖两条 lane（原病灶：只评旧卡）");
{
  const j = evalRun(["--bm25-only"]);
  ok("跑通并输出 docSet", j.scope?.docSet != null, JSON.stringify(j).slice(0, 200));
  ok("docSet 含域卡（3 张）", j.scope?.docSet?.domain === 3, JSON.stringify(j.scope?.docSet));
  ok("docSet 总数 = 旧 lane + 域", j.scope?.docSet?.total === (j.scope?.docSet?.legacy ?? 0) + (j.scope?.docSet?.domain ?? 0), JSON.stringify(j.scope?.docSet));
  ok("域卡期望题真能命中（recall > 0）", j.summary.recallAtK > 0, `recall=${j.summary.recallAtK} fail=${JSON.stringify(j.summary.failList)}`);
  ok("D-01 命中域卡 alpha", j.rows.find(r => r.id === "D-01")?.recall === 1, JSON.stringify(j.rows.find(r => r.id === "D-01")));
}

console.log("\n[2] --legacy-only 逃生开关真能隔离域层（同集对比用）");
{
  const j = evalRun(["--bm25-only", "--legacy-only"]);
  ok("legacy-only 下域卡数为 0", j.scope?.docSet?.domain === 0, JSON.stringify(j.scope?.docSet));
  ok("legacy-only 下模式标为 legacy-only", j.scope?.docSet?.mode === "legacy-only", j.scope?.docSet?.mode);
  ok("域卡期望题在旧 lane 上全部落空（证明开关有效）", j.summary.recallAtK === 0, `recall=${j.summary.recallAtK}`);
}

console.log("\n[3] 耗时与弃权与命中率同表");
{
  const j = evalRun(["--bm25-only"]);
  ok("逐题记 ms", j.rows.every(r => Number.isFinite(r.ms) && r.ms >= 0), JSON.stringify(j.rows.map(r => r.ms)));
  ok("汇总 avgMs / p95Ms", Number.isFinite(j.summary.avgMs) && Number.isFinite(j.summary.p95Ms), JSON.stringify([j.summary.avgMs, j.summary.p95Ms]));
  ok("未开弃权时 abstainEnabled=false", j.summary.abstainEnabled === false, String(j.summary.abstainEnabled));
  const a = evalRun(["--bm25-only", "--abstain"]);
  ok("--abstain 时 abstainEnabled=true", a.summary.abstainEnabled === true, String(a.summary.abstainEnabled));
  ok("无答案题被计入 noAnswerCases", a.summary.noAnswerCases === 1, String(a.summary.noAnswerCases));
  ok("弃权率有定义（0..1）", a.summary.abstainRate === null || (a.summary.abstainRate >= 0 && a.summary.abstainRate <= 1), String(a.summary.abstainRate));
}

console.log("\n[4] 建库与检索同判据：buildStore 接受同一文档集");
{
  const { pathToFileURL } = await import("node:url");
  const mr = await import(pathToFileURL(join(SB, "memory-retrieval.js")).href);
  const emb = await import(pathToFileURL(join(SB, "embed.js")).href);
  const legacy = mr.loadMemoryDocs(join(ROOT, "memories"));
  const merged = mr.mergeDomainDocs(legacy, { root: ROOT, memoryDir: join(ROOT, "memories") });
  ok("mergeDomainDocs 已导出且合并域卡", merged.docs.length === legacy.length + 3, `${legacy.length} + 3 → ${merged.docs.length}`);
  let calls = 0;
  const stub = async () => { calls += 1; return [1, 0, 0]; };
  const r = await emb.buildStore(join(ROOT, "memories"), stub, { docs: merged.docs });
  ok("按传入文档集建库（条数一致）", r.total === merged.docs.length && r.embedded === merged.docs.length, JSON.stringify(r));
  const store = JSON.parse(readFileSync(join(ROOT, "embedding-db/vectors.json"), "utf8"));
  ok("store.cardsDigest 与同一文档集一致", store.cardsDigest === emb.cardsDigest(merged.docs), `${store.cardsDigest} vs ${emb.cardsDigest(merged.docs)}`);
  ok("向量条目覆盖域卡 memory_id", Object.keys(store.entries).includes(P1) && Object.keys(store.entries).includes(G1), JSON.stringify(Object.keys(store.entries)));
  // 不传 docs 时保持旧行为（向后兼容）
  const r2 = await emb.buildStore(join(ROOT, "memories"), stub);
  ok("不传 docs 仍只读旧 lane（兼容既有调用方）", r2.total === legacy.length, JSON.stringify(r2));
}

console.log("\n[5] embed.js build CLI 也走同一判据（不只是函数层）");
{
  // 放占位模型资产：modelAvailable 只查存在性。推理会失败，但 total/docSet 仍能证明文档集口径。
  mkdirSync(join(ROOT, "embedding-db/models"), { recursive: true });
  writeFileSync(join(ROOT, "embedding-db/models/model.onnx"), "placeholder", "utf8");
  writeFileSync(join(ROOT, "embedding-db/models/vocab.txt"), "[PAD]\n[UNK]\n", "utf8");
  const cli = (extra = []) => {
    const r = spawnSync(NODE, ["--experimental-sqlite", join(SB, "embed.js"), "build", "--root", ROOT, ...extra], { cwd: SB, encoding: "utf8", timeout: 180000 });
    try { return JSON.parse(r.stdout); } catch { return { error: String(r.stdout || r.stderr).slice(0, 240) }; }
  };
  const merged = cli();
  ok("CLI 建库报告 docSet", merged.docSet != null, JSON.stringify(merged).slice(0, 240));
  ok("CLI 文档集含域卡（total = 旧 lane + 3）", merged.total === 4 && merged.docSet?.total === 4, JSON.stringify({ total: merged.total, docSet: merged.docSet }));
  const legacyOnly = cli(["--legacy-only"]);
  ok("--legacy-only 时 CLI 只建旧 lane", legacyOnly.total === 1 && legacyOnly.docSet?.lane === "legacy-only", JSON.stringify({ total: legacyOnly.total, docSet: legacyOnly.docSet }));
}

rmSync(SB, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) { for (const f of failures) console.log("  - " + f); process.exitCode = 1; }
