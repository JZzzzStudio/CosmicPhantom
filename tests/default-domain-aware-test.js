// default-domain-aware-test.js — 常驻两域默认路径契约（红灯先行；票据 cp-default-domain-aware，2026-11-28 用户拍板）。
// 常驻＝project(scope=workspace)＋preference(scope=global)；显式 --domain/--cross-domain 覆盖；旧 lane 全量保留。
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REAL = path.resolve(__dirname, "..");
const NODE = process.execPath;
const SB = fs.mkdtempSync(path.join(os.tmpdir(), "cp-default-domain-"));
const ROOT = path.join(SB, "root");
for (const dir of ["memories", "candidates", "daily", "backup", "lib"]) fs.mkdirSync(path.join(ROOT, dir), { recursive: true });
for (const file of [
  "memory-cli.js", "memory-domains.js", "memory-retrieval.js", "validate.js", "candidates.js", "package.json",
  "link-graph.js", "skills-sync.js", "inject.js", "identity-card.js", "inject-config.js", "inject.config.json",
  "current-state.js", "reply-policy.json", "resume-context.js",
]) fs.copyFileSync(path.join(REAL, file), path.join(ROOT, file));
fs.writeFileSync(path.join(ROOT, "current-state.json"), JSON.stringify({
  schemaVersion: 1, revision: 1, updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: "public-test",
  source: "synthetic fixture", status: "active", objective: "verify resident domain default path",
  summary: "public synthetic state", completed: [], nextActions: [], blockers: [], decisions: [],
  workingFiles: [], verification: [],
}, null, 2) + "\n", "utf8");
for (const file of ["lib/failopen.js", "lib/source-visibility.js", "lib/text-budget.js", "lib/state-contract.js", "lib/state-render.js", "lib/project.js", "lib/context-contract.cjs"]) fs.copyFileSync(path.join(REAL, file), path.join(ROOT, file));

const legacyMemory = path.join(ROOT, "memories", "legacy.md");
fs.writeFileSync(legacyMemory, "---\nid: legacy-1\nscope: workspace\nstatus: 🟢当前\n---\n\nLEGACY_BASELINE_MARKER legacy card stays retrievable.\n", "utf8");
const digest = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const legacyBefore = digest(legacyMemory);

function run(args, script = "memory-cli.js", env = {}) {
  const result = spawnSync(NODE, [path.join(ROOT, script), ...args, "--root", ROOT], { encoding: "utf8", timeout: 30000, env: { ...process.env, ...env } });
  let out = null;
  try { out = JSON.parse((result.stdout || "").trim() || "{}"); } catch {}
  return { status: result.status, out, stdout: result.stdout || "", stderr: result.stderr || "" };
}
function check(name, condition, detail = "") {
  if (!condition) { console.error("[FAIL] " + name + ": " + detail); process.exitCode = 1; }
  else console.log("[PASS] " + name);
}
const AUTH = ["--user-confirmed", "--actor", "user"];
function previewHash(args) {
  const { status, out } = run(args);
  if (status !== 0 || !out?.ok || !out.preview_hash) throw new Error("preview failed: " + JSON.stringify(out));
  return out.preview_hash;
}
function makeCard(content, domain, scope) {
  const created = run(["domains", "candidate", "create", "--content", content, "--scope", scope, "--source-ref", "manual:dda:" + domain + ":" + scope, ...AUTH]);
  const id = created.out?.candidate?.candidate_id;
  if (!id) throw new Error("create failed: " + JSON.stringify(created.out));
  const classified = run(["domains", "candidate", "classify", "--id", id, "--domain", domain, ...AUTH]);
  if (!classified.out?.ok) throw new Error("classify failed: " + JSON.stringify(classified.out));
  const hash = previewHash(["domains", "candidate", "preview", "--id", id]);
  const confirmed = run(["domains", "candidate", "confirm", "--id", id, "--preview-hash", hash, ...AUTH]);
  if (!confirmed.out?.ok) throw new Error("confirm failed: " + JSON.stringify(confirmed.out));
  return confirmed.out;
}

// R7 基线：无 domains/ 目录时默认行为零变化（先于任何域写入）。
const base = run(["search", "LEGACY_BASELINE_MARKER"]);
check("R7 no-domain layout keeps legacy behavior", base.out?.results?.length === 1 && base.out.results[0].id === "legacy-1" && base.out.domain_fallback === undefined, JSON.stringify(base.out));

const proj = makeCard("DPROJ_WS_MARKER project decision body", "project", "workspace");
const pref = makeCard("DPREF_GLOBAL_MARKER reply preference body", "preference", "global");
makeCard("DKNOW_MARKER research fact body", "knowledge", "workspace");
makeCard("DPREF_WS_MARKER workspace habit body", "preference", "workspace");
makeCard("DPROJ_GLOBAL_MARKER global project body", "project", "global");

// R1/R2 红灯核心：默认 search/inject 必须看见常驻域卡。
const r1 = run(["search", "DPROJ_WS_MARKER"]);
check("R1 default search sees resident project(workspace) card", r1.stdout.includes("DPROJ_WS_MARKER") && (r1.out?.results || []).some(x => x.lane === "domain" && x.domain === "project"), r1.stdout);
const r2 = run(["--hint", "DPREF_GLOBAL_MARKER"], "inject.js");
check("R2 default inject sees resident preference(global) card", r2.stdout.includes("DPREF_GLOBAL_MARKER"), r2.stdout || r2.stderr);

// R3 负边界：非常驻组合默认不可见。
for (const marker of ["DKNOW_MARKER", "DPREF_WS_MARKER", "DPROJ_GLOBAL_MARKER"]) {
  const neg = run(["search", marker]);
  check("R3 default excludes non-resident " + marker, !neg.stdout.includes(marker), neg.stdout);
}

// R4 显式单域/跨域覆盖常驻。
const k = run(["search", "DKNOW_MARKER", "--domain", "knowledge"]);
check("R4 explicit --domain knowledge finds card", k.stdout.includes("DKNOW_MARKER") && (k.out?.results || []).some(x => x.domain === "knowledge"), k.stdout);
const x = run(["search", "DKNOW_MARKER", "--cross-domain"]);
check("R4 explicit --cross-domain finds card with label", x.out?.cross_domain === true && x.stdout.includes("DKNOW_MARKER"), JSON.stringify(x.out));
const xg = run(["search", "DPROJ_GLOBAL_MARKER", "--cross-domain", "--scope", "global"]);
check("R4 cross-domain honors explicit scope", xg.stdout.includes("DPROJ_GLOBAL_MARKER"), xg.stdout);

// R5 准入：superseded/unclassified/rejected 不进默认与跨域。
const correct = ["domains", "correct", "--id", proj.memory.memory_id, "--content", "DPROJ_WS_V2_MARKER corrected decision"];
const correctionHash = previewHash([...correct, "--preview"]);
const corrected = run([...correct, "--preview-hash", correctionHash, ...AUTH]);
check("R5 correction succeeds", corrected.out?.ok === true, JSON.stringify(corrected.out));
const oldV = run(["search", "DPROJ_WS_MARKER"]);
check("R5 superseded version leaves default search", !oldV.stdout.includes("DPROJ_WS_MARKER"), oldV.stdout);
const newV = run(["search", "DPROJ_WS_V2_MARKER"]);
check("R5 corrected version enters default search", newV.stdout.includes("DPROJ_WS_V2_MARKER"), newV.stdout);
const unclass = run(["domains", "candidate", "create", "--content", "DUNCLASS_MARKER unclassified body", "--scope", "workspace", "--source-ref", "manual:dda:unclass", ...AUTH]);
check("R5 unclassified candidate created", Boolean(unclass.out?.candidate?.candidate_id), JSON.stringify(unclass.out));
const rej = run(["domains", "candidate", "create", "--content", "DREJECT_MARKER rejected body", "--scope", "workspace", "--source-ref", "manual:dda:reject", ...AUTH]);
run(["domains", "candidate", "reject", "--id", rej.out?.candidate?.candidate_id, "--reason", "not approved", ...AUTH]);
for (const marker of ["DUNCLASS_MARKER", "DREJECT_MARKER"]) {
  const bad = run(["search", marker, "--cross-domain"]);
  check("R5 " + marker + " never retrievable", !bad.stdout.includes(marker), bad.stdout);
}

// R6 fail-open：域层损坏 → 仅旧 lane＋reason 暴露，不阻塞。
const entityRaw = fs.readFileSync(proj.path, "utf8");
fs.writeFileSync(proj.path, "{broken json", "utf8");
const fo = run(["search", "LEGACY_BASELINE_MARKER"]);
check("R6 domain failure fails open to legacy with reason", (fo.out?.results || []).some(x => x.id === "legacy-1") && Boolean(fo.out?.domain_fallback?.reason), JSON.stringify(fo.out?.domain_fallback));
fs.writeFileSync(proj.path, entityRaw, "utf8");
const recovered = run(["search", "DPROJ_WS_V2_MARKER"]);
check("R6 recovery restores domain visibility", recovered.stdout.includes("DPROJ_WS_V2_MARKER"), recovered.stdout);

// R8 去重：同 id 旧 lane 优先，不重复。
fs.writeFileSync(path.join(ROOT, "memories", "dup.md"), "---\nid: " + proj.memory.memory_id + "\nscope: workspace\nstatus: 🟢当前\n---\n\nDPROJ_WS_V2_MARKER DUP_MARKER legacy duplicate\n", "utf8");
const dup = run(["search", "DPROJ_WS_V2_MARKER"]);
const hits = (dup.out?.results || []).filter(item => item.id === proj.memory.memory_id);
check("R8 duplicate id deduped with legacy lane first", hits.length === 1 && hits[0].lane === "legacy", JSON.stringify(dup.out?.results));

// 负对照：禁用开关必须让 R1/R2 失效（证明测试有判别力）。
const n1 = run(["search", "DPREF_GLOBAL_MARKER"], "memory-cli.js", { CP_DOMAIN_AWARE: "0" });
check("NC disabled switch hides resident card in search", !n1.stdout.includes("DPREF_GLOBAL_MARKER"), n1.stdout);
const n2 = run(["--hint", "DPREF_GLOBAL_MARKER"], "inject.js", { CP_DOMAIN_AWARE: "0" });
check("NC disabled switch hides resident card in inject", !n2.stdout.includes("DPREF_GLOBAL_MARKER"), n2.stdout || n2.stderr);

check("legacy card remains byte-stable", digest(legacyMemory) === legacyBefore, "legacy.md changed");
check("domain entities never copied into legacy lane", !fs.existsSync(path.join(ROOT, "memories", path.basename(proj.path))), "entity copied");

fs.rmSync(SB, { recursive: true, force: true });
check("sandbox cleaned", !fs.existsSync(SB));
if (process.exitCode) process.exit(1);
console.log("default-domain-aware-test: all passed");