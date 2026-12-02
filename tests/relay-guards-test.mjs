#!/usr/bin/env node
// relay-guards-test.mjs — P6：接线的三类故障必须在 verify 里变红（2026-12-03 单实例版）。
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
const codes = (verify) => new Set((verify.stale || []).map(line => String(line).match(/^\[([A-Z_]+)\]/)?.[1]).filter(Boolean));
const snapWarn = (verify) => (verify.stale || []).filter(line => /快照 revision/.test(line));

function cloneEngine(name, patch) {
  const dst = join(SB, name);
  cpSync(REPO, dst, { recursive: true, filter: (src) => !/[\\/](\.git|node_modules|plugin|tests|pro|backup)$/.test(src) });
  patch(dst);
  return dst;
}

try {
  mkdirSync(join(ROOT, "memories"), { recursive: true });
  mkdirSync(join(ROOT, "daily"), { recursive: true });
  writeFileSync(join(ROOT, "reply-policy.json"), JSON.stringify({ schemaVersion: 1, revision: 1, opening: "先结论", rules: ["规则一"], forbidden: ["禁用词"] }), "utf8");
  const state = {
    schemaVersion: 1, revision: 6, updatedAt: new Date().toISOString(), updatedBy: "p6", source: "test",
    status: "active", objective: "P6_OBJECTIVE", summary: "",
    completed: [], nextActions: ["P6_NEXT"], blockers: [], decisions: ["P6_DECISION"], workingFiles: [], verification: [],
  };
  writeFileSync(join(ROOT, "current-state.json"), JSON.stringify(state), "utf8");
  writeFileSync(join(ROOT, "state-timestamps.json"), "{}\n", "utf8");
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n<!-- snapshot-end -->\n", "utf8");

  // 快照滞后：F6 唯一一条。
  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n- 接力状态（revision 3）:\n<!-- snapshot-end -->\n", "utf8");
  const staleSnap = parse(cli(["verify"]).stdout);
  ok("快照落后时只报一条", snapWarn(staleSnap).length === 1, JSON.stringify(snapWarn(staleSnap)));

  writeFileSync(join(ROOT, "AGENTS.md"), "# AGENTS\n\n<!-- snapshot-start -->\n- 接力状态（revision 6）:\n<!-- snapshot-end -->\n", "utf8");
  const freshSnap = parse(cli(["verify"]).stdout);
  ok("快照对齐后不再报", snapWarn(freshSnap).length === 0, JSON.stringify(snapWarn(freshSnap)));

  // TTL：单文件时间戳。
  writeFileSync(join(ROOT, "state-timestamps.json"), JSON.stringify({
    [stateItemKey("nextActions", "P6_NEXT")]: new Date(Date.now() - 40 * 86400000).toISOString(),
  }, null, 2) + "\n", "utf8");
  const ttl = parse(cli(["verify"]).stdout);
  ok("超期项仍报 TTL 过期", (ttl.stale || []).some(line => /TTL 过期/.test(line)), JSON.stringify(ttl.stale || []).slice(0, 300));

  // 省略不报告 → 红。
  const noFooter = cloneEngine("engine-no-footer", (dst) => {
    const file = join(dst, "lib", "state-render.js");
    const source = readFileSync(file, "utf8");
    writeFileSync(file, source.replace("return `[省略] ${parts.join(\" / \")} 未注入；展开: ${hint}`;", "return \"\";"), "utf8");
  });
  const omission = parse(cli(["verify"], noFooter).stdout);
  ok("省略未报告时触发 OMISSION_UNREPORTED", codes(omission).has("OMISSION_UNREPORTED"), JSON.stringify(omission.relay));

  // 决定混进常驻 → 红。
  const withDecision = cloneEngine("engine-with-decision", (dst) => {
    const file = join(dst, "lib", "state-render.js");
    const source = readFileSync(file, "utf8");
    writeFileSync(file, source.replace('.filter(key => key !== "decisions")', ""), "utf8");
  });
  const resident = parse(cli(["verify"], withDecision).stdout);
  ok("决定混进常驻时触发 DECISION_IN_RESIDENT", codes(resident).has("DECISION_IN_RESIDENT"), JSON.stringify(resident.relay));

  // 正常引擎无 relay 故障。
  const clean = parse(cli(["verify"]).stdout);
  const relayFaults = [...codes(clean)].filter(code => ["OMISSION_UNREPORTED", "DECISION_IN_RESIDENT"].includes(code));
  ok("正常实例无接力故障", relayFaults.length === 0 && snapWarn(clean).length === 0, JSON.stringify(relayFaults));
} finally {
  rmSync(SB, { recursive: true, force: true });
}

console.log(`\nrelay-guards-test: ${passed} passed / ${failed} failed`);
if (failed) process.exitCode = 1; else console.log("relay-guards-test: all passed");