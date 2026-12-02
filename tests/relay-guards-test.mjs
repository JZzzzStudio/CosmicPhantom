#!/usr/bin/env node
// relay-guards-test.mjs — P6：接线的四种故障必须在 verify 里变红。
// 判据：每条守卫都能被真实故障触发（不是只看代码里有字样）。
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { stateItemKey } from "../lib/state-contract.js";

const REPO = join(import.meta.dirname, "..");
const SB = mkdtempSync(join(tmpdir(), "cp-relay-guards-"));
const ROOT = join(SB, "instance");
let passed = 0, failed = 0;
const ok = (label, cond, detail = "") => cond
  ? (passed += 1, console.log(`[PASS] ${label}`))
  : (failed += 1, console.error(`[FAIL] ${label}${detail ? ` — ${String(detail).slice(0, 320)}` : ""}`));
const parse = (text) => { try { return JSON.parse(text || "{}"); } catch { return {}; } };
const run = (script, argv, repo = REPO) => spawnSync(process.execPath, ["--experimental-sqlite", join(repo, script), ...argv, "--root", ROOT], { encoding: "utf8", timeout: 90000 });
const cli = (argv, repo = REPO) => run("memory-cli.js", argv, repo);
const faults = (verify) => new Set((verify.stale || []).map(line => String(line).match(/^\[([A-Z_]+)\]/)?.[1]).filter(Boolean));

function seed() {
  mkdirSync(join(ROOT, "memories"), { recursive: true });
  mkdirSync(join(ROOT, "daily"), { recursive: true });
  writeFileSync(join(ROOT, "reply-policy.json"), JSON.stringify({ schemaVersion: 1, revision: 1, opening: "先结论", rules: ["规则一"], forbidden: ["禁用词"] }), "utf8");
  writeFileSync(join(ROOT, "current-state.json"), JSON.stringify({
    schemaVersion: 1, revision: 6, updatedAt: new Date().toISOString(), updatedBy: "p6", source: "test",
    status: "active", objective: "P6_OBJECTIVE", summary: "",
    completed: [], nextActions: ["P6_NEXT"], blockers: [], decisions: ["P6_DECISION"], workingFiles: [], verification: [],
  }), "utf8");
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n<!-- snapshot-end -->\n", "utf8");
}

// 造一份可被单点破坏的引擎副本，用来证明守卫不是纸面字样。
function cloneEngine(name, patch) {
  const dst = join(SB, name);
  cpSync(REPO, dst, { recursive: true, filter: (src) => !/[\\/](\.git|node_modules|plugin|tests|pro|backup)$/.test(src) });
  if (patch) patch(dst);
  return dst;
}

try {
  seed();
  const reg = cli(["project", "register", "--id", "demo", "--name", "演示", "--root-path", join(SB, "code")]);
  ok("项目已登记", parse(reg.stdout).ok === true, reg.stdout || reg.stderr);

  // P6-2 快照 revision 不一致 → 红。
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n- 接力状态（revision 3）:\n<!-- snapshot-end -->\n", "utf8");
  const staleSnap = parse(cli(["verify"]).stdout);
  const snapWarn = (v) => (v.stale || []).filter(x => /快照 revision/.test(x));
  ok("快照落后时报一次（F6 单条）", snapWarn(staleSnap).length === 1, JSON.stringify(snapWarn(staleSnap)));

  // 修正快照后消失（此时还没迁移，F6 比对的是旧单文件 revision 6）。
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n- 接力状态（revision 6）:\n<!-- snapshot-end -->\n", "utf8");
  const freshSnap = parse(cli(["verify"]).stdout);
  ok("快照对齐后不再报", snapWarn(freshSnap).length === 0, JSON.stringify(snapWarn(freshSnap)));

  // P6-5 登记项目却仍留旧单文件 → 红；迁移后消失。
  const legacyKeep = parse(cli(["verify"]).stdout);
  ok("旧单文件残留时报 LEGACY_STATE_PRESENT", faults(legacyKeep).has("LEGACY_STATE_PRESENT"), JSON.stringify(legacyKeep.relay));
  cli(["project", "migrate", "--id", "demo"]);
  // 迁移后状态 revision 6：快照必须同步，否则后续检查会被 SNAPSHOT_STALE 干扰。
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n- 接力状态（revision 6）:\n<!-- snapshot-end -->\n", "utf8");
  const afterMigrate = parse(cli(["verify"]).stdout);
  ok("迁移后不再报 LEGACY_STATE_PRESENT", !faults(afterMigrate).has("LEGACY_STATE_PRESENT"), JSON.stringify(afterMigrate.relay));

  // P6-3 省略不报告 → 红：把渲染器的页脚去掉再跑同一份 verify。
  const noFooter = cloneEngine("engine-no-footer", (dst) => {
    const file = join(dst, "lib", "state-render.js");
    const source = readFileSync(file, "utf8");
    writeFileSync(file, source.replace("return `[省略] ${parts.join(\" / \")} 未注入；展开: ${hint}`;", "return \"\";"), "utf8");
  });
  const omission = parse(cli(["verify"], noFooter).stdout);
  ok("省略未报告时触发 OMISSION_UNREPORTED", faults(omission).has("OMISSION_UNREPORTED"), JSON.stringify(omission.relay));

  // P6-4 决定混进常驻 → 红：把 resident 过滤去掉再跑。
  const withDecision = cloneEngine("engine-with-decision", (dst) => {
    const file = join(dst, "lib", "state-render.js");
    const source = readFileSync(file, "utf8");
    writeFileSync(file, source.replace('.filter(key => key !== "decisions")', ""), "utf8");
  });
  const resident = parse(cli(["verify"], withDecision).stdout);
  ok("决定混进常驻时触发 DECISION_IN_RESIDENT", faults(resident).has("DECISION_IN_RESIDENT"), JSON.stringify(resident.relay));

  // 分片后的 TTL 守卫：时间戳按项目查，不能静默失明。
  const dayAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
  mkdirSync(join(ROOT, "state-timestamps"), { recursive: true });
  writeFileSync(join(ROOT, "state-timestamps", "demo.json"), JSON.stringify({
    [stateItemKey("nextActions", "P6_NEXT")]: dayAgo(40),
  }, null, 2) + "\n", "utf8");
  const ttl = parse(cli(["verify"]).stdout);
  ok("分片状态仍报 TTL 过期", (ttl.stale || []).some(line => /项目 demo/.test(line) && /TTL 过期/.test(line)), JSON.stringify(ttl.stale || []).slice(0, 300));

  // 快照带项目 id：按该项目比对，而不是拿第一个项目凑。
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n- 接力状态（revision 6 · demo）:\n<!-- snapshot-end -->\n", "utf8");
  ok("快照带项目 id 且一致时不报", snapWarn(parse(cli(["verify"]).stdout)).length === 0, "");
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n- 接力状态（revision 1 · demo）:\n<!-- snapshot-end -->\n", "utf8");
  const drift = parse(cli(["verify"]).stdout);
  ok("快照带项目 id 不一致时报一次", snapWarn(drift).length === 1, JSON.stringify(snapWarn(drift)));

  // 复原快照后再做“无故障”断言。
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n- 接力状态（revision 6 · demo）:\n<!-- snapshot-end -->\n", "utf8");

  // 正常引擎不应有 relay 故障。
  const clean = parse(cli(["verify"]).stdout);
  const relayFaults = [...faults(clean)].filter(code => ["OMISSION_UNREPORTED", "DECISION_IN_RESIDENT", "LEGACY_STATE_PRESENT"].includes(code));
  ok("正常实例无接力故障", relayFaults.length === 0, JSON.stringify(relayFaults));
} finally {
  rmSync(SB, { recursive: true, force: true });
}

console.log(`\nrelay-guards-test: ${passed} passed / ${failed} failed`);
if (failed) process.exitCode = 1; else console.log("relay-guards-test: all passed");