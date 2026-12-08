// tests/empty-instance-test.cjs — P1-06-1：空实例缺失型报告降级为 setupHints，不当故障。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { writePublicState, writePublicMemory, writePublicContext, writePublicCore, writePublicDaily } = require("./fixtures/public-fixtures.cjs");

const REAL = path.resolve(__dirname, "..");
const ENGINE = process.argv.includes("--packed-engine") ? path.join(REAL, "plugin", "engine") : REAL;
const NODE = process.execPath;
const SB = fs.mkdtempSync(path.join(os.tmpdir(), "cp-empty-instance-"));
const ROOT = path.join(SB, "root");
let pass = 0, fail = 0;
function check(name, cond, detail = "") { if (cond) { pass++; console.log(`[PASS] ${name}`); } else { fail++; console.error(`[FAIL] ${name} -- ${detail}`); } }

for (const dir of ["memories", "daily", "domains", "candidates", "data", "backup", "core", ".context", ".flags", "eval", "lib", "tools/node"]) fs.mkdirSync(path.join(ROOT, dir), { recursive: true });
for (const entry of fs.readdirSync(ENGINE, { withFileTypes: true })) {
  if (entry.isFile() && /\.(js|cjs|mjs)$/.test(entry.name)) fs.copyFileSync(path.join(ENGINE, entry.name), path.join(ROOT, entry.name));
}
fs.rmSync(path.join(ROOT, "lib"), { recursive: true, force: true });
fs.cpSync(path.join(ENGINE, "lib"), path.join(ROOT, "lib"), { recursive: true });
for (const file of ["reply-policy.json", "inject.config.json", "package.json"]) fs.copyFileSync(path.join(REAL, file), path.join(ROOT, file));
writePublicState(ROOT); writePublicContext(ROOT); writePublicCore(ROOT);
fs.writeFileSync(path.join(ROOT, "core", "blindspot-ledger.md"), "# ledger\n\n| ID | 假设 | 来源 | 状态 | 证据 |\n|---|---|---|---|---|\n", "utf8");

function verify() {
  const r = spawnSync(NODE, [path.join(ROOT, "memory-cli.js"), "verify", "--root", ROOT], { encoding: "utf8", timeout: 60000, env: { ...process.env, CP_ROOT: ROOT, CP_FAILOPEN_DISABLE: "1", CP_HOST_CHECKS: path.join(SB, "host-checks.json") } });
  try { return JSON.parse(r.stdout || "{}"); } catch { return { stale: [], _raw: (r.stdout || r.stderr || "").slice(0, 200) }; }
}

// 空实例：无 memories 内容、无 events.db、无 daily
const v0 = verify();
check("空实例标记 uninitialized", v0.uninitialized === true, JSON.stringify({ u: v0.uninitialized, raw: v0._raw }));
check("空实例 setupHints 只含恢复清单缺失提示", (v0.setupHints || []).length === 1 && v0.setupHints[0].includes("manifest=missing"), JSON.stringify(v0.setupHints));
check("空实例恢复清单缺失进入 setupHints", v0.setupHints.some(s => s.includes("manifest=missing")) && !v0.stale.some(s => s.includes("压缩恢复健康门红")));
check("无调用记录的空实例不报 F56", !v0.stale.some(s => s.includes("[F56]")));
const stats = path.join(ROOT, "failopen-stats.json");
fs.writeFileSync(stats, JSON.stringify({ "retrieval.domain": { calls: 0, fallbacks: 2 } }));
check("已有计数不一致时仍能看见 F56", verify().stale.some(s => s.includes("[F56] fail-open 计数不一致")));
fs.rmSync(stats);
const manifest = path.join(ROOT, "resume-manifest.json");
fs.writeFileSync(manifest, "{broken");
const corrupt = verify();
check("损坏的恢复清单仍报故障", corrupt.stale.some(s => s.includes("manifest=invalid")));
fs.rmSync(manifest);

const pendingDir = path.join(ROOT, "candidates", "unclassified");
fs.mkdirSync(pendingDir);
fs.writeFileSync(path.join(pendingDir, "candidate.json"), JSON.stringify({ candidate_id: "cand-empty-test", review_status: "pending" }));
const withCandidate = verify();
check("仅有三域待审候选时也不误判为空实例", withCandidate.uninitialized === false, JSON.stringify({ uninitialized: withCandidate.uninitialized }));
fs.rmSync(pendingDir, { recursive: true });

// 三域实体不能因 legacy cards=0 误判成空实例。
const domainMemory = {
  schema_version: 1,
  entity_id: "ent-empty-test",
  primary_domain: "project",
  scope: "workspace",
  candidate_id: "cand-empty-test",
  source: { kind: "manual", source_ref: "manual:empty-instance-test" },
  domains: ["project"],
  versions: [{ memory_id: "ent-empty-test-v1", version: 1, state: "active", content: "域数据哨兵", created_at: "2026-12-07T00:00:00.000Z", updated_at: "2026-12-07T00:00:00.000Z" }],
  current_memory_id: "ent-empty-test-v1",
};
fs.mkdirSync(path.join(ROOT, "domains", "project", "memories"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "domains", "project", "memories", "ent-empty-test.json"), JSON.stringify(domainMemory));
const withDomainData = verify();
check("只有三域活跃实体时也不误判为空实例", withDomainData.uninitialized === false, JSON.stringify({ uninitialized: withDomainData.uninitialized }));
fs.rmSync(path.join(ROOT, "domains", "project"), { recursive: true, force: true });

// 有数据实例：写一张卡 + daily → 不再 uninitialized
writePublicMemory(ROOT);
writePublicDaily(ROOT, "2099-01-01.md", "EMPTY_INSTANCE_TEST_BASELINE");
const v1 = verify();
check("有卡有 daily 后不再 uninitialized", v1.uninitialized === false, JSON.stringify({ u: v1.uninitialized }));

fs.rmSync(SB, { recursive: true, force: true });
if (fail) { console.error(`empty-instance-test: ${pass} 通过 / ${fail} 失败`); process.exit(1); }
console.log(`empty-instance-test: ${pass}/${pass} 通过`);