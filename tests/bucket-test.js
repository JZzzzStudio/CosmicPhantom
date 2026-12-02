// tests/bucket-test.js — 月度分桶改造（2026-09-01 拍板）沙箱测试
// 覆盖：桶条目读取/检索平价、顶层 add 待审、旧版候选确认入桶、confirm/supersede/dedup 更新、
//       migrate-monthly 幂等迁移 + 原文件备份、decision-cards 待审与幂等。
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REAL = path.resolve(__dirname, "..");
const NODE = process.execPath;
const SB = fs.mkdtempSync(path.join(os.tmpdir(), "cp-bucket-"));
const ROOT = path.join(SB, "root");
const MEM = path.join(ROOT, "memories");
let pass = 0, fail = 0;

function check(name, condition, detail = "") {
  if (condition) { pass += 1; console.log(`  [PASS] ${name}`); }
  else { fail += 1; console.log(`  [FAIL] ${name} -- ${detail}`); }
}
function copy(relative) {
  const target = path.join(ROOT, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(REAL, relative), target);
}
function run(script, args) {
  const r = spawnSync(NODE, ["--experimental-sqlite", path.join(ROOT, script), ...args, "--root", ROOT], { encoding: "utf8", timeout: 120000 });
  return { status: r.status, out: r.stdout || "", err: r.stderr || "" };
}
function jparse(r) { const s = (r.out || "").trim(); const i = s.indexOf("{"); try { return JSON.parse(s.slice(i)); } catch { return {}; } }

(async () => {
  for (const f of ["events.js", "memory-cli.js", "memory-retrieval.js", "link-graph.js", "skills-sync.js", "session-adapter.js", "validate.js", "decision-cards.js", "memory-domains.js", "candidates.js", "scripts/packaging/migrate-monthly.js", "lib/failopen.js", "lib/source-visibility.js", "lib/text-budget.js", "current-state.js", "lib/state-contract.js", "lib/state-render.js", "lib/project.js", "lib/context-contract.cjs"]) copy(f);
  fs.writeFileSync(path.join(ROOT, "package.json"), JSON.stringify({ name: "cp-sandbox", type: "module", private: true }), "utf8");
  for (const d of ["memories", "daily", "backup", "distilled"]) fs.mkdirSync(path.join(ROOT, d), { recursive: true });

  // ---- 遗留单卡两张（legacy 读路径基线）----
  const card = (id, body, extra = "") => `---\nid: ${id}\ncreated: 2026-08-10T10:00:00+08:00\nsource: daily/2026-08-10.md\nstatus: 🟢当前\ntype: 偏好\ntags: [测试]\nscope: workspace\n${extra}---\n${body}\n`;
  fs.writeFileSync(path.join(MEM, "20260810-0001.md"), card("20260810-0001", "部署前必须先跑回归测试（遗留卡甲）"));
  fs.writeFileSync(path.join(MEM, "20260810-0002.md"), card("20260810-0002", "回复用中文（遗留卡乙）"));

  // ---- T1 顶层 add 留在待审区；旧版候选确认后才写当月桶 ----
  const pendingBody = "分桶边界检查：蓝鲸灯塔候选等待用户归类";
  const pending = jparse(run("memory-cli.js", ["add", pendingBody]));
  const pendingId = pending.candidate?.candidate_id;
  const pendingFile = path.join(ROOT, "candidates", "unclassified", `${pendingId}.json`);
  const saved = fs.existsSync(pendingFile) ? JSON.parse(fs.readFileSync(pendingFile, "utf8")) : null;
  check("T1a 顶层 add 写入未归类的待审候选", pending.ok === true && pending.state === "pending" && saved?.candidate_id === pendingId && saved?.state === "candidate" && saved.review_status === "pending" && saved.primary_domain === null && saved.content === pendingBody, JSON.stringify(pending));
  const pendingSearch = jparse(run("memory-cli.js", ["search", "蓝鲸灯塔"]));
  check("T1b 顶层 add 不写旧卡且候选不可检索", fs.readdirSync(MEM).length === 2 && Array.isArray(pendingSearch.results) && !pendingSearch.results.some(r => r.candidate_id === pendingId || r.snippet?.includes(pendingBody)), JSON.stringify(pendingSearch));

  const body = "月度分桶改造后的新增卡内容足够长来通过校验";
  const legacyCandidate = jparse(run("memory-cli.js", ["candidate", "add", body, "--kind", "decision", "--scope", "global", "--source-ref", "manual:bucket-test", "--confidence", "0.9"]));
  const confirmed = legacyCandidate.added === true ? jparse(run("memory-cli.js", ["candidate", "confirm", legacyCandidate.candidate_id])) : legacyCandidate;
  const activeId = confirmed.items?.[0]?.active_memory_id;
  if (confirmed.confirmed !== 1 || !/^\d{8}-\d{4}$/.test(activeId || "")) throw new Error(`旧版候选确认失败: ${JSON.stringify(confirmed)}`);
  const bucketPath = path.join(MEM, `${activeId.slice(0, 4)}-${activeId.slice(4, 6)}.md`);
  check("T1c 确认后新卡落在月桶且无独立文件", fs.existsSync(bucketPath) && fs.readFileSync(bucketPath, "utf8").includes(`id: ${activeId}\n`) && !fs.existsSync(path.join(MEM, `${activeId}.md`)), bucketPath);

  // ---- T2 检索平价：桶条目与遗留卡都能命中 ----
  const s1 = jparse(run("memory-cli.js", ["search", "月度分桶 新增卡"]));
  check("T2a 桶条目可检索", (s1.results || []).some(r => r.id === activeId), JSON.stringify((s1.results || []).map(r => r.id)));
  const s2 = jparse(run("memory-cli.js", ["search", "回归测试"]));
  check("T2b 遗留卡可检索（读路径兼容）", (s2.results || []).some(r => r.id === "20260810-0001"), JSON.stringify((s2.results || []).map(r => r.id)));

  // ---- T3 supersede 条目级更新（旧卡在遗留文件、新卡在桶内，跨形态成链）----
  const sup = jparse(run("memory-cli.js", ["supersede", "20260810-0001", activeId]));
  check("T3a supersede 成功", sup.ok === true, JSON.stringify(sup));
  const bucketText = fs.readFileSync(bucketPath, "utf8");
  check("T3b 新卡（桶内）含 supersedes 回指", /^supersedes: 20260810-0001$/m.test(bucketText), bucketText.slice(-400));
  const legacyAfter = fs.readFileSync(path.join(MEM, "20260810-0001.md"), "utf8");
  check("T3c 遗留旧卡标 🕰️ + superseded_by", legacyAfter.includes("status: 🕰️过去") && legacyAfter.includes(`superseded_by: ${activeId}`), legacyAfter.slice(0, 260));

  // ---- T4 confirm 条目级转正 ----
  fs.writeFileSync(path.join(MEM, "20260810-0003.md"), card("20260810-0003", "待验证池里的确认制测试卡内容足够长", "").replace("status: 🟢当前", "status: ⏳待验证"));
  const blocked = jparse(run("memory-cli.js", ["supersede", "20260810-0003", "--rollback"]));
  check("T4a 遗留回滚不能把待验证卡直接转正", blocked.code === "LEGACY_CONFIRMATION_REQUIRED", JSON.stringify(blocked));
  const cf = jparse(run("memory-cli.js", ["confirm", "20260810-0003"]));
  check("T4 confirm 转正写回", cf.confirmed === 1, JSON.stringify(cf));
  check("T4b 状态已落盘", fs.readFileSync(path.join(MEM, "20260810-0003.md"), "utf8").includes("status: 🟢当前"));

  // ---- T5 dedup --apply 条目级（正文完全重复 → 补链）----
  fs.writeFileSync(path.join(MEM, "20260810-0004.md"), card("20260810-0004", "回复用中文（遗留卡乙）").replace("status: 🟢当前", "status: 🕰️过去"));
  const pendingDupPath = path.join(MEM, "20260810-0099.md");
  const pendingDup = card("20260810-0099", "回复用中文（遗留卡乙）").replace("status: 🟢当前", "status: ⏳待验证");
  fs.writeFileSync(pendingDupPath, pendingDup, "utf8");
  const dd = jparse(run("memory-cli.js", ["dedup", "--apply"]));
  check("T5 dedup 补链生效", dd.applied >= 1 || dd.groups >= 1, JSON.stringify({ groups: dd.groups, applied: dd.applied }));
  check("T5 dedup 保留待验证卡原样", fs.readFileSync(pendingDupPath, "utf8") === pendingDup);
  fs.rmSync(pendingDupPath);

  // ---- T6 migrate-monthly：dry-run → apply（桶聚合 + 原文件备份 + 幂等）----
  const before = jparse(run("memory-cli.js", ["stats"]));
  const dr = jparse(run("scripts/packaging/migrate-monthly.js", ["--dry-run"]));
  check("T6a dry-run 报告 4 张遗留卡", dr.legacyFiles === 4, JSON.stringify({ legacy: dr.legacyFiles, plan: dr.plan }));
  const ap = jparse(run("scripts/packaging/migrate-monthly.js", ["--apply"]));
  check("T6b apply 迁移 4 张", ap.moved === 4, JSON.stringify(ap).slice(0, 240));
  const after = jparse(run("memory-cli.js", ["stats"]));
  check("T6c 迁移前后条目总数一致", after.total === before.total, JSON.stringify({ before: before.total, after: after.total }));
  check("T6d 根目录无遗留单卡（全部入桶）", fs.readdirSync(MEM).filter(f => /^\d{8}-\d{4}\.md$/.test(f)).length === 0, JSON.stringify(fs.readdirSync(MEM)));
  check("T6e 原文件在 backup 且不删", fs.existsSync(path.join(ROOT, "backup", String(ap.backup || "").split("backup" + path.sep).pop() || "x")) || fs.readdirSync(path.join(ROOT, "backup")).some(d => d.startsWith("memories-flat-")), String(ap.backup));
  const mp = jparse(run("scripts/packaging/migrate-monthly.js", ["--dry-run"]));
  check("T6f 重跑 dry-run 零遗留（幂等）", mp.legacyFiles === 0, JSON.stringify({ legacy: mp.legacyFiles }));
  const s3 = jparse(run("memory-cli.js", ["search", "回归测试"]));
  check("T6g 迁移后检索仍命中（入桶不丢）", (s3.results || []).some(r => r.id === "20260810-0001"), JSON.stringify((s3.results || []).map(r => r.id)));

  // ---- T7 同主题决策单独入桶待审，当前卡内容不变 ----
  // 中间标点使两张卡同主题，但决策原文不是旧卡正文的子串。
  const activeDecision = path.join(MEM, "20260810-0005.md");
  const original = card("20260810-0005", "每周三。发布").replace("type: 偏好", "type: 事件");
  fs.writeFileSync(activeDecision, original, "utf8");
  const dailyPath = path.join(ROOT, "daily", "2026-08-10.md");
  fs.writeFileSync(dailyPath, "# 2026-08-10 工作日志\n\n## 会话 t1（2026-08-10T02:00:00.000Z）· 通道：Legacy JSONL\n- **⭐👤 用户（决策）**：每周三发布\n---\n", "utf8");
  const dc = jparse(run("decision-cards.js", ["--date", "2026-08-10"]));
  // 沙箱没有语义索引脚本和模型，允许这一项派生层刷新失败。
  const semanticWarning = "语义索引刷新失败（模型缺失可忽略，纯 BM25 不受影响）";
  const writeSucceeded = dc.ok === true || (dc.failed?.length === 1 && dc.failed[0] === semanticWarning);
  const bucketFile = path.join(MEM, "2026-08.md");
  const decisionBucket = fs.readFileSync(bucketFile, "utf8");
  const decisionId = dc.generated?.[0];
  const entry = decisionBucket.split("§§§").find(block => block.includes(`id: ${decisionId}\n`));
  check("T7a 生成独立的待验证决策卡，当前卡原样保留", writeSucceeded && dc.generated?.length === 1 && (dc.merged || []).length === 0 && decisionId !== "20260810-0005" && entry?.includes("status: ⏳待验证\n") && entry.trim().endsWith("\n每周三发布") && fs.readFileSync(activeDecision, "utf8") === original, JSON.stringify(dc));
  const dc2 = jparse(run("decision-cards.js", ["--date", "2026-08-10"]));
  check("T7b 重跑幂等，两处卡面均不变", dc2.ok === true && dc2.generated?.length === 0 && (dc2.merged || []).length === 0 && fs.readFileSync(bucketFile, "utf8") === decisionBucket && fs.readFileSync(activeDecision, "utf8") === original, JSON.stringify(dc2));

  // ---- T8 verify 全绿（桶形态下噪音 0 / 无漂移）----
  run("memory-cli.js", ["index"]);   // 迁移后派生索引重建（真实流程由 maintain/wrap-up 承担）
  const v = jparse(run("memory-cli.js", ["verify"]));
  check("T8 verify 噪音 0 / 无漂移", v.noise === 0 && v.indexDrift === false, JSON.stringify({ noise: v.noise, drift: v.indexDrift, total: v.total, bad: (v.bad || []).slice(0, 2) }));

  // ---- T9 distill 保留桶内超期条目 ----
  fs.appendFileSync(bucketFile, `---\nid: 20260801-0006\ncreated: 2026-08-01T10:00:00+08:00\nsource: daily/2026-08-01.md\nstatus: 🕰️过去\ntype: 事件\ntags: [测试]\nscope: workspace\n---\n超期归档验证卡\n\n§§§\n`);
  const d1 = run("memory-cli.js", ["distill", "--days", "30"]);
  check("T9a 蒸馏可跑（退出 0）", d1.status === 0 && d1.out.includes("distilled/"), JSON.stringify({ status: d1.status, err: d1.err.slice(0, 120) }));
  // ⚠️ 2026-09-16 契约更新：`memory-cli.js:672` 注释写明**刻意废除**"把超期 🕰️ 条目摘出为
  //   distilled/mem-<id>.md"（历史教训：摘出即离开检索池 → golden-set 命中率下降）。
  //   故 T9b/T9c 由"摘出成功"改为"**不得**摘出（防回归到旧行为）"；T9d 计数相应为前值+1。
  check("T9b 不产生 mem-<id>.md 档案（旧行为已废除）", !fs.existsSync(path.join(ROOT, "distilled", "mem-20260801-0006.md")));
  check("T9c 条目仍在月桶内（可召回）", fs.readFileSync(bucketFile, "utf8").includes("20260801-0006"));
  const v9 = jparse(run("memory-cli.js", ["verify"]));
  check("T9d 蒸馏后 verify 仍全绿且计数 = 前值+1", v9.noise === 0 && v9.indexDrift === false && v9.total === v.total + 1, JSON.stringify({ total: v9.total, expect: v.total + 1, noise: v9.noise, drift: v9.indexDrift }));

  console.log(`\nbucket-test: ${pass} pass, ${fail} fail, sandbox=${SB}`);
  const cleanup = () => { try { fs.rmSync(SB, { recursive: true, force: true }); } catch {} };
  process.on("exit", cleanup);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("bucket-test 异常:", e); process.exit(1); });
