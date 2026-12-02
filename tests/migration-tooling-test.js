// migration-tooling-test.js — 迁移工具六阶段契约（票据 cp-domain-migration；全合成 fixture，不碰真实实例）。
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REAL = path.resolve(__dirname, "..");
const NODE = process.execPath;
const SB = fs.mkdtempSync(path.join(os.tmpdir(), "cp-migrate-"));
const ROOT = path.join(SB, "root");
for (const dir of ["memories", "candidates", "backup", "lib"]) fs.mkdirSync(path.join(ROOT, dir), { recursive: true });
for (const file of [
  "memory-cli.js", "memory-migrate.js", "memory-domains.js", "memory-retrieval.js", "legacy-memory-compat.js",
  "validate.js", "candidates.js", "package.json", "link-graph.js", "skills-sync.js", "inject.js",
  "identity-card.js", "inject-config.js", "inject.config.json", "current-state.js", "reply-policy.json", "resume-context.js",
]) fs.copyFileSync(path.join(REAL, file), path.join(ROOT, file));
for (const file of ["lib/failopen.js", "lib/source-visibility.js", "lib/text-budget.js", "lib/state-contract.js", "lib/state-render.js", "lib/project.js", "lib/context-contract.cjs"]) fs.copyFileSync(path.join(REAL, file), path.join(ROOT, file));
fs.writeFileSync(path.join(ROOT, "current-state.json"), JSON.stringify({
  schemaVersion: 1, revision: 1, updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: "public-test",
  source: "synthetic fixture", status: "active", objective: "verify migration tooling", summary: "synthetic",
  completed: [], nextActions: [], blockers: [], decisions: [], workingFiles: [], verification: [],
}, null, 2) + "\n", "utf8");

const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(path.join(ROOT, "events.db"));
db.exec(`
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, instance TEXT NOT NULL, mid INTEGER NOT NULL,
    session TEXT NOT NULL, role TEXT NOT NULL, content TEXT, tool_name TEXT, tool_calls TEXT,
    ts TEXT NOT NULL, sensitive INTEGER DEFAULT 0, src_host TEXT, source_root TEXT,
    source_machine TEXT, source_id TEXT, source_revision INTEGER DEFAULT 1, source_kind TEXT,
    source_ref TEXT, scope TEXT DEFAULT 'workspace', UNIQUE(instance, mid)
  );
`);
db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('instance_id','test-instance')").run();
db.close();

const cards = [
  { id: "mig-1", status: "🟢当前", scope: "workspace", source: "daily/2026-01-01.md", body: "MIG_ALPHA_MARKER 项目决策：先把迁移工具做出来" },
  { id: "mig-2", status: "🟢当前", scope: "global", source: "daily/2026-01-02.md", body: "MIG_BETA_MARKER 偏好：回复先给结论" },
  { id: "mig-3", status: "🟢当前", scope: "workspace", source: "daily/2026-01-03.md", body: "MIG_GAMMA_MARKER 研究资料：BM25 基准测试结论" },
  { id: "mig-4", status: "🔴过去", scope: "workspace", source: "daily/2026-01-04.md", body: "MIG_DELTA_MARKER 过去决策：旧方案已废止" },
  { id: "mig-5", status: "🟡待验证", scope: "workspace", source: "daily/2026-01-05.md", body: "MIG_EPSILON_MARKER 待验证：还没核实" },
  { id: "mig-6", status: "🟢当前", scope: "workspace", source: null, body: "MIG_ZETA_MARKER 缺来源卡片" },
  { id: "mig-7", status: "🟢当前", scope: "workspace", source: "daily/2026-01-07.md", body: "MIG_ETA_MARKER 只有标记没有用途词" },
];
function blockOf(card) {
  return "---\nid: " + card.id + "\ncreated: 2026-01-01T00:00:00+08:00\nstatus: " + card.status +
    (card.source ? "\nsource: " + card.source : "") + "\nscope: " + card.scope + "\n---\n\n" + card.body;
}
const seedDb = new DatabaseSync(path.join(ROOT, "events.db"));
seedDb.exec("CREATE TABLE IF NOT EXISTS memory_feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, memory_id TEXT NOT NULL, verdict TEXT NOT NULL, marker TEXT NOT NULL, task_ref TEXT, note TEXT, ts TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE)");
seedDb.prepare("INSERT INTO memory_feedback(memory_id, verdict, marker, ts, fingerprint) VALUES(?,?,?,?,?)").run("mig-1", "used", "helpful", "2026-01-01T00:00:00.000Z", "fp-mig-1");
seedDb.close();

const bucketPath = path.join(ROOT, "memories", "2026-01.md");
const bucketText = "# 2026-01 记忆桶\n\n§§§\n\n" + cards.map(blockOf).join("\n\n§§§\n\n") + "\n";
fs.writeFileSync(bucketPath, bucketText, "utf8");
const digest = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const bucketBefore = digest(bucketPath);

function run(args) {
  const result = spawnSync(NODE, [path.join(ROOT, "memory-cli.js"), ...args, "--root", ROOT], { encoding: "utf8", timeout: 60000 });
  let out = null;
  try { out = JSON.parse((result.stdout || "").trim() || "{}"); } catch {}
  return { status: result.status, out, stdout: result.stdout || "", stderr: result.stderr || "" };
}
function check(name, condition, detail = "") {
  if (!condition) { console.error("[FAIL] " + name + ": " + detail); process.exitCode = 1; }
  else console.log("[PASS] " + name);
}
function eventsCount(sql, ...params) {
  const conn = new DatabaseSync(path.join(ROOT, "events.db"));
  try { return Number(conn.prepare(sql).get(...params).c || 0); } finally { conn.close(); }
}

const plan = run(["migrate", "plan"]);
check("plan succeeds and is read-only", plan.out?.ok === true && plan.out.read_only === true && plan.out.instance_data_changed === false, JSON.stringify(plan.out).slice(0, 300));
check("plan counts lifecycle", plan.out?.counts?.total === 7 && plan.out.counts.active === 5 && plan.out.counts.historical === 1 && plan.out.counts.pending === 1, JSON.stringify(plan.out?.counts));
check("plan keeps legacy bucket byte-stable", digest(bucketPath) === bucketBefore, "bucket changed");
const pendingProposal = fs.readFileSync(plan.out?.proposals || "", "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)).find(row => row.legacy_id === "mig-5");
check("pending card is held, not reclassified", pendingProposal?.action === "hold" && pendingProposal.target_state === null, JSON.stringify(pendingProposal?.action));
const knowledgeProposal = fs.readFileSync(plan.out?.proposals || "", "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)).find(row => row.legacy_id === "mig-3");
check("active explicit-only card is gated", knowledgeProposal?.action === "needs-visibility-acceptance" && knowledgeProposal.visibility === "explicit-only", JSON.stringify(knowledgeProposal?.action));
const baselinePath = plan.out?.baseline ? path.join(plan.out.out, "baseline.json") : "";
const proposalsPath = plan.out?.proposals || "";
check("plan writes baseline and proposals", fs.existsSync(baselinePath) && fs.existsSync(proposalsPath), baselinePath);

const gated = run(["migrate", "decide", "--proposals", proposalsPath, "--accept-all", "--actor", "dry-run-operator"]);
check("visibility gate excludes unaccepted active card", gated.out?.ok === true && gated.out.summary.included === 3 && gated.out.summary.excluded === 4, JSON.stringify(gated.out?.summary));
const gatedItem = JSON.parse(fs.readFileSync(gated.out?.out || "", "utf8")).items.find(item => item.legacy_id === "mig-3");
check("gated card records no acceptance", gatedItem?.include === false && gatedItem?.accepted_visibility_loss === false, JSON.stringify(gatedItem?.note));
const decide = run(["migrate", "decide", "--proposals", proposalsPath, "--accept-all", "--accept-visibility-loss", "mig-3", "--actor", "dry-run-operator", "--rehearsal"]);
check("decide without actor is rejected", (() => { const r = run(["migrate", "decide", "--proposals", proposalsPath, "--accept-all"]); return r.out?.ok === false && r.out?.code === "ACTOR_REQUIRED"; })(), "actor gate");
check("decide includes only justified domains", decide.out?.ok === true && decide.out.summary.included === 4 && decide.out.summary.excluded === 3, JSON.stringify(decide.out?.summary));
check("decide reports visibility mix", decide.out?.summary?.included_resident === 2 && decide.out.summary.included_archived === 1 && decide.out.summary.included_explicit_only === 1, JSON.stringify(decide.out?.summary));
const decisionsPath = decide.out?.out || "";

const noBackup = run(["migrate", "apply", "--decisions", decisionsPath]);
check("apply refuses without backup", noBackup.out?.ok === false && noBackup.out?.code === "BACKUP_REQUIRED", JSON.stringify(noBackup.out).slice(0, 200));
check("refused apply leaves data untouched", digest(bucketPath) === bucketBefore && !fs.existsSync(path.join(ROOT, "domains")), "data changed");

const backup = run(["migrate", "backup"]);
check("backup creates verified manifest", backup.out?.ok === true && backup.out?.verified?.ok === true && backup.out.backup.files >= 2, JSON.stringify(backup.out).slice(0, 300));
const backupDir = backup.out?.backup?.target || "";

const apply = run(["migrate", "apply", "--decisions", decisionsPath, "--backup", backupDir]);
check("apply migrates included cards", apply.out?.ok === true && apply.out.applied === 4 && apply.out.failed === 0, JSON.stringify(apply.out).slice(0, 400));
check("apply writes one events row per card", apply.out?.events_written === 4, JSON.stringify(apply.out?.events_failed));
check("apply leaves pending, missing-source and unclassified cards", ["mig-5", "mig-6", "mig-7"].every(id => fs.readFileSync(bucketPath, "utf8").includes(id)), "unready cards moved");

const entityDir = path.join(ROOT, "domains");
const entityFiles = [];
for (const domain of ["project", "preference", "knowledge"]) {
  const dir = path.join(entityDir, domain, "memories");
  if (fs.existsSync(dir)) for (const file of fs.readdirSync(dir)) if (file.endsWith(".json")) entityFiles.push(path.join(dir, file));
}
check("apply materializes four entities", entityFiles.length === 4, String(entityFiles.length));
const states = entityFiles.map(file => JSON.parse(fs.readFileSync(file, "utf8")).versions[0].state);
check("historical card lands archived", states.filter(state => state === "archived").length === 1, JSON.stringify(states));
check("applied cards leave legacy bucket", ["mig-1", "mig-2", "mig-3", "mig-4"].every(id => !fs.readFileSync(bucketPath, "utf8").includes("id: " + id)), "legacy entry still present");

const again = run(["migrate", "apply", "--decisions", decisionsPath, "--backup", backupDir]);
check("feedback row stays append-only", (() => { const conn = new DatabaseSync(path.join(ROOT, "events.db")); try { const row = conn.prepare("SELECT memory_id FROM memory_feedback").get(); return Boolean(row && row.memory_id === "mig-1"); } finally { conn.close(); } })(), "feedback row moved");
check("migration alias maps legacy feedback id", (() => { const conn = new DatabaseSync(path.join(ROOT, "events.db")); try { const row = conn.prepare("SELECT memory_id FROM migration_aliases WHERE legacy_id = ?").get("mig-1"); return Boolean(row && String(row.memory_id).startsWith("ent-")); } finally { conn.close(); } })(), "alias missing");
check("re-apply is idempotent", again.out?.ok === true && again.out.applied === 0 && again.out.skipped === 7, JSON.stringify({ applied: again.out?.applied, skipped: again.out?.skipped }));
check("re-apply does not duplicate entities", entityFiles.length === 4, "entity count changed");

const verify = run(["migrate", "verify", "--baseline", baselinePath]);
check("verify passes after migration", verify.out?.ok === true, JSON.stringify(verify.out?.checks));

const alpha = run(["search", "MIG_ALPHA_MARKER"]);
const beta = run(["search", "MIG_BETA_MARKER"]);
const gammaDefault = run(["search", "MIG_GAMMA_MARKER"]);
const gammaExplicit = run(["search", "MIG_GAMMA_MARKER", "--domain", "knowledge"]);
check("default search sees migrated project card", alpha.stdout.includes("MIG_ALPHA_MARKER"), alpha.stdout);
check("default search sees migrated preference card", beta.stdout.includes("MIG_BETA_MARKER"), beta.stdout);
check("default search hides migrated knowledge card", !gammaDefault.stdout.includes("MIG_GAMMA_MARKER"), gammaDefault.stdout);
check("explicit knowledge search finds it", gammaExplicit.stdout.includes("MIG_GAMMA_MARKER"), gammaExplicit.stdout);
const delta = run(["search", "MIG_DELTA_MARKER", "--cross-domain"]);
check("archived card never retrievable", !delta.stdout.includes("MIG_DELTA_MARKER"), delta.stdout);

const alphaEntity = entityFiles.find(file => fs.readFileSync(file, "utf8").includes("MIG_ALPHA_MARKER"));
const alphaRaw = fs.readFileSync(alphaEntity, "utf8");
const tampered = JSON.parse(alphaRaw);
tampered.versions[0].content = tampered.versions[0].content + " 篡改";
fs.writeFileSync(alphaEntity, JSON.stringify(tampered, null, 2) + "\n", "utf8");
const tamperVerify = run(["migrate", "verify", "--baseline", baselinePath]);
check("negative control: tampered body fails verify", tamperVerify.out?.ok === false && tamperVerify.out.checks.some(item => item.name === "entity-content-verbatim" && !item.ok), JSON.stringify(tamperVerify.out?.checks));
fs.writeFileSync(alphaEntity, alphaRaw, "utf8");

const exclusionsPath = path.join(SB, "exclusions.jsonl");
fs.writeFileSync(exclusionsPath, JSON.stringify({ legacy_id: "mig-7", reason: "non-cp: test fixture" }) + "\n", "utf8");
const archiveDir = path.join(SB, "archive");
const exclude = run(["migrate", "exclude", "--exclusions", exclusionsPath, "--archive", archiveDir, "--backup", backupDir]);
check("exclude exports non-cp card", exclude.out?.ok === true && exclude.out.exported === 1, JSON.stringify(exclude.out).slice(0, 300));
check("exclude removes card from legacy", !fs.readFileSync(bucketPath, "utf8").includes("mig-7"), "still present");
check("exclude writes archive with body", fs.existsSync(exclude.out?.archive || "") && fs.readFileSync(exclude.out.archive, "utf8").includes("MIG_ETA_MARKER"), "archive missing");

const verifyEx = run(["migrate", "verify", "--baseline", baselinePath, "--exclusions", exclude.out?.archive || ""]);
check("verify accounts for exported cards", verifyEx.out?.ok === true && verifyEx.out?.counts?.exported === 1, JSON.stringify(verifyEx.out?.checks));

const rollback = run(["migrate", "rollback", "--backup", backupDir, "--baseline", baselinePath]);
check("rollback restores legacy and removes entities", rollback.out?.ok === true && rollback.out.removed_entities === 4 && rollback.out.verification?.ok === true, JSON.stringify(rollback.out).slice(0, 400));
check("rollback restores original bytes", digest(bucketPath) === bucketBefore, "bucket bytes differ");
const leftover = [];
for (const domain of ["project", "preference", "knowledge"]) {
  const dir = path.join(entityDir, domain, "memories");
  if (fs.existsSync(dir)) for (const file of fs.readdirSync(dir)) if (file.endsWith(".json")) leftover.push(file);
}
check("rollback leaves no entity files", leftover.length === 0, leftover.join(","));
check("rollback removes feedback alias without moving evidence", (() => { const conn = new DatabaseSync(path.join(ROOT, "events.db")); try { const alias = conn.prepare("SELECT memory_id FROM migration_aliases WHERE legacy_id = ?").get("mig-1"); const row = conn.prepare("SELECT memory_id FROM memory_feedback").get(); return !alias && Boolean(row && row.memory_id === "mig-1"); } finally { conn.close(); } })(), "alias or feedback row wrong");
check("migration events append-only", eventsCount("SELECT COUNT(*) c FROM events WHERE session='cp-migration'") === 9, String(eventsCount("SELECT COUNT(*) c FROM events WHERE session='cp-migration'")));

fs.rmSync(SB, { recursive: true, force: true });
check("sandbox cleaned", !fs.existsSync(SB));
if (process.exitCode) process.exit(1);
console.log("migration-tooling-test: all passed");