// tests/session-adapter-test.js - 无 transcript 宿主会话落盘 + recovery loop.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { writePublicState, writePublicMemory, writePublicContext, writePublicCore } = require("./fixtures/public-fixtures.cjs");

const REAL = path.resolve(__dirname, "..");
const NODE = process.execPath;
const SB = fs.mkdtempSync(path.join(os.tmpdir(), "cp-session-"));
let pass = 0, fail = 0;
function check(name, condition, detail = "") {
  if (condition) { pass++; console.log(`  [PASS] ${name}`); }
  else { fail++; console.log(`  [FAIL] ${name} -- ${detail}`); }
}
function copy(relative) {
  const target = path.join(SB, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(REAL, relative), target);
}
for (const file of ["events.js", "package.json", "inject.js", "memory-retrieval.js", "identity-card.js", "inject-config.js", "inject.config.json", "current-state.js", "reply-policy.json", "resume-context.js", "session-adapter.js", "decision-cards.js", "candidate-distill.js", "candidates.js", "memory-domains.js", "validate.js", "memory-cli.js", "skills-sync.js", "embed.js", "embed-tokenizer.js", "lib/failopen.js", "lib/source-visibility.js", "lib/text-budget.js", "lib/state-contract.js", "lib/state-render.js", "lib/context-contract.cjs"]) copy(file);
writePublicState(SB);
writePublicMemory(SB);
writePublicContext(SB);
writePublicCore(SB);
fs.mkdirSync(path.join(SB, "daily"), { recursive: true });
fs.mkdirSync(path.join(SB, "memories"), { recursive: true });

const payload = path.join(SB, "payload.json");
fs.writeFileSync(payload, JSON.stringify({
  entries: [
    { role: "user", text: "把回复偏好合并进 preferences.md，单一规则源" },
    { role: "user", text: "先解决新会话忘记我是谁的设计" },
  ],
  summary: "统一门禁实装 + 恢复闭环设计",
}));

console.log("=== session adapter persistence ===");
let r = spawnSync(NODE, ["--experimental-sqlite", path.join(SB, "session-adapter.js"), "--session", "test01", "--root", SB, "--file", payload], { encoding: "utf8", timeout: 30000 });
let out = JSON.parse(r.stdout);
check("BZ1 adapter persists entries", r.status === 0 && out.logged === 2, JSON.stringify(out));
const localToday = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const dailyPath = path.join(SB, "daily", `${localToday()}.md`);
check("BZ2 daily projected", fs.existsSync(dailyPath) && fs.readFileSync(dailyPath, "utf8").includes("把回复偏好合并进 preferences.md"), "daily missing content");

console.log("=== decision goes to candidates, not the legacy lane ===");
const walk = (dir) => fs.existsSync(dir)
  ? fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)])
  : [];
const decisionPayload = path.join(SB, "decision-payload.json");
fs.writeFileSync(decisionPayload, JSON.stringify({ entries: [{ role: "user", text: "决定：周报一律用表格，不再用列表。" }] }));
const dr = spawnSync(NODE, ["--experimental-sqlite", path.join(SB, "session-adapter.js"), "--session", "test03", "--root", SB, "--file", decisionPayload], { encoding: "utf8", timeout: 30000 });
const dout = JSON.parse(dr.stdout);
check("BZ9 decision lands as a pending candidate", dr.status === 0 && dout.candidateDistill.ok === true && dout.candidateDistill.created >= 1, JSON.stringify(dout.candidateDistill));
const candidateFiles = walk(path.join(SB, "candidates")).filter(file => file.endsWith(".json"));
const legacyFiles = walk(path.join(SB, "memories")).filter(file => file.endsWith(".md"));
const decisionCandidate = candidateFiles.map(file => JSON.parse(fs.readFileSync(file, "utf8"))).find(item => item.state === "candidate" && String(item.content || "").includes("周报一律用表格"));
check("BZ10 candidate stays pending with kind decision", Boolean(decisionCandidate) && decisionCandidate.kind === "decision", JSON.stringify(decisionCandidate || {}).slice(0, 200));
check("BZ11 legacy lane receives no new card", legacyFiles.length === 0, JSON.stringify(legacyFiles));

console.log("=== New session recovery (identity card) ===");
r = spawnSync(NODE, [path.join(SB, "inject.js"), "--lens", "会话恢复", "--root", SB], { encoding: "utf8", timeout: 30000 });
const text = r.stdout || "";
check("BZ3 identity card does not replay daily raw text", !text.includes("把回复偏好合并进 preferences.md") && !text.includes("先解决新会话"), "daily raw text leaked into default context");
check("BZ4 order: identity-card → task-lens → recovery → memory", text.indexOf("<identity-card") < text.indexOf("<task-lens") && text.indexOf("<task-lens") < text.indexOf("<context-recovery") && text.indexOf("<context-recovery") < text.indexOf("<memory-injected"), "block order broken");

console.log("=== candidate distill failure visibility (B 组) ===");
fs.writeFileSync(path.join(SB, "candidate-distill.js"), 'process.stderr.write("stub candidate distill failure\\n"); process.exit(1);\n');
const failPayload = path.join(SB, "fail-payload.json");
fs.writeFileSync(failPayload, JSON.stringify({ entries: [{ role: "user", text: "决策卡失败可见性探针" }] }));
const fr = spawnSync(NODE, ["--experimental-sqlite", path.join(SB, "session-adapter.js"), "--session", "test02", "--root", SB, "--file", failPayload], { encoding: "utf8", timeout: 30000 });
const fout = JSON.parse(fr.stdout);
check("BZ6 events persist despite distill failure", fr.status !== 0 && fout.logged === 1 && fout.candidateDistill && fout.candidateDistill.ok === false, JSON.stringify(fout).slice(0, 200));
check("BZ7 failure reason visible and daily intact", /stub candidate distill failure/.test(fout.candidateDistill.error || "") && fs.existsSync(dailyPath), JSON.stringify(fout.candidateDistill));
const failopenStats = JSON.parse(fs.readFileSync(path.join(SB, "failopen-stats.json"), "utf8"));
check("BZ8 failopen counted", failopenStats["session-adapter.candidate-distill"] && failopenStats["session-adapter.candidate-distill"].fallbacks >= 1, JSON.stringify(failopenStats).slice(0, 200));

fs.rmSync(SB, { recursive: true, force: true });
check("BZ5 sandbox cleaned", !fs.existsSync(SB));
console.log(`\n===== session-adapter-test: ${pass} passed / ${fail} failed =====`);
process.exit(fail ? 1 : 0);
