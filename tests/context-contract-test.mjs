#!/usr/bin/env node
/**
 * context-contract-test.mjs — CONTEXT 判据单源 + 收尾 refresh 的消费者归属（P3-02，2026-12-01）
 *
 * 病根：软上限 30720、术语归一化正则、术语行识别在 context-lint.cjs 与 memory-cli.js 的 F31
 *   各存一份。改 lint 口径，守卫仍按旧口径判 —— 与 TTL 键分叉同一类病灶（守卫静默偏离真源）。
 * 判据：lint 与 F31 对同一份 CONTEXT 必须给出一致结论；阈值/归一化只有一份实现。
 * 另锁收尾链两次 refresh 的消费者归属（前置服务 mirror 备份，末尾服务活体 manifest）。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import contextContract from "../lib/context-contract.cjs";

const HERE = import.meta.dirname;
const REPO = join(HERE, "..");
const NODE = process.execPath;
const SB = mkdtempSync(join(tmpdir(), "cp-context-contract-"));
const ENGINE = join(SB, "engine");
const ROOT = join(SB, "instance");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}

for (const d of ["memories", "daily", "backup", "core", ".context", ".flags", "eval", "lib"]) mkdirSync(join(ROOT, d), { recursive: true });
const ENGINE_FILES = [
  "memory-cli.js", "memory-retrieval.js", "validate.js", "link-graph.js", "skills-sync.js",
  "current-state.js", "update-snapshot.js", "resume-context.js", "context-lint.cjs", "package.json",
  "reply-policy.json", "inject.config.json",
  "lib/failopen.js", "lib/source-visibility.js", "lib/text-budget.js", "lib/state-contract.js", "lib/state-render.js", "lib/project.js", "lib/context-contract.cjs",
];
for (const f of ENGINE_FILES) {
  const dst = join(ENGINE, f);
  mkdirSync(join(dst, ".."), { recursive: true });
  copyFileSync(join(REPO, f), dst);
}
for (const f of ["reply-policy.json", "inject.config.json", "package.json"]) copyFileSync(join(REPO, f), join(ROOT, f));
const { writePublicState, writePublicMemory, writePublicContext, writePublicCore, writePublicDaily } = await import(pathToFileURL(join(REPO, "tests", "fixtures", "public-fixtures.cjs")).href);
writePublicState(ROOT); writePublicMemory(ROOT); writePublicContext(ROOT); writePublicCore(ROOT);
writePublicDaily(ROOT, "2099-01-01.md", "PUBLIC_CONTEXT_CONTRACT");
const manifestFiles = ["core/rules.md", "core/reply-style.md", "reply-policy.json", ".context/CONTEXT.md", "MEMORY.md"];
const sources = Object.fromEntries(manifestFiles.map((f) => [f, createHash("sha256").update(readFileSync(join(ROOT, f))).digest("hex")]));
writeFileSync(join(ROOT, "resume-manifest.json"), JSON.stringify({ schemaVersion: 1, policyRevision: 2, stateFile: "current-state.json", policyFile: "reply-policy.json", sources, status: "fresh" }, null, 2));
writeFileSync(join(ROOT, "eval", "last-result.json"), JSON.stringify({ summary: { recallAtK: 1, failList: [], irrelevantRate: 0 } }, null, 2));

const ctxFile = join(ROOT, ".context", "CONTEXT.md");
const putContext = (text) => writeFileSync(ctxFile, text, "utf8");
const lint = () => {
  const r = spawnSync(NODE, [join(ENGINE, "context-lint.cjs"), "--root", ROOT, "--json"], { encoding: "utf8", timeout: 60000 });
  try { return JSON.parse(r.stdout || "{}"); } catch { return { parseError: String(r.stdout || r.stderr).slice(0, 160) }; }
};
const f31 = () => {
  const r = spawnSync(NODE, ["--experimental-sqlite", join(ENGINE, "memory-cli.js"), "verify", "--root", ROOT], { encoding: "utf8", timeout: 120000, env: { ...process.env, CP_ROOT: ROOT } });
  let j = {}; try { j = JSON.parse(r.stdout || "{}"); } catch {}
  return (j.stale || []).filter((s) => s.includes("[F31]"));
};

console.log("\n[1] 判据单源：阈值 / 归一化 / 术语行只有一份");
{
  ok("软上限 30KB、硬上限 40KB", contextContract.CONTEXT_SOFT_LIMIT === 30720 && contextContract.CONTEXT_HARD_LIMIT === 40960,
    JSON.stringify([contextContract.CONTEXT_SOFT_LIMIT, contextContract.CONTEXT_HARD_LIMIT]));
  const lintSrc = readFileSync(join(REPO, "context-lint.cjs"), "utf8");
  const cliSrc = readFileSync(join(REPO, "memory-cli.js"), "utf8");
  ok("lint 不再自带阈值字面量", !/30720|40960/.test(lintSrc), "仍有本地副本");
  ok("F31 不再自带阈值字面量", !/> 30720/.test(cliSrc), "仍有本地副本");
  const normRe = /toLowerCase\(\)\.replace\(\/\[\\s\\p\{P\}\\p\{S\}\]\/gu/;
  ok("lint 不再自带归一化实现", !normRe.test(lintSrc), "仍有本地副本");
  ok("F31 不再自带归一化实现", !normRe.test(cliSrc), "仍有本地副本");
  ok("lint 委托共享叶子", lintSrc.includes('require("./lib/context-contract.cjs")'), "未委托");
  ok("F31 委托共享叶子", cliSrc.includes('from "./lib/context-contract.cjs"'), "未委托");
  ok("归一化去空白与标点", contextContract.normalizeTerm("  A B！c ") === "abc", contextContract.normalizeTerm("  A B！c "));
}

console.log("\n[2] lint 与 F31 对同一份 CONTEXT 结论一致");
{
  putContext("## 术语\n\n- 术语：甲\n  定义：甲的说明。\n\n- 术语：乙\n  定义：乙的说明。\n");
  ok("干净表：lint ok", lint().ok === true, JSON.stringify(lint()).slice(0, 160));
  ok("干净表：F31 静默", f31().length === 0, JSON.stringify(f31()));

  putContext("## 术语\n\n- 术语：甲\n  定义：甲的说明。\n\n## 补记\n\n- 术语：甲！\n  定义：另一处。\n");
  const l = lint();
  const g = f31();
  ok("归一化后同名：lint 报 1 组", l.duplicates?.length === 1 && l.duplicates[0].key === "甲", JSON.stringify(l.duplicates));
  ok("归一化后同名：F31 也报 1 组", g.some((s) => s.includes("同名术语重复 1 组")), JSON.stringify(g));

  putContext("## 术语\n\n- 术语：甲\n  定义：甲。\n\n" + "补记正文。\n".repeat(4000));
  const l2 = lint();
  const g2 = f31();
  ok("超软上限：lint overSoft", l2.overSoft === true && l2.ok === false, `${l2.bytes}B`);
  ok("超软上限：F31 也报", g2.some((s) => s.includes("软上限")), JSON.stringify(g2));
  ok("两侧阈值口径一致（都按 30KB 判）",
    g2.some((s) => s.includes("> 30KB 软上限")) && l2.softLimit === 30720, JSON.stringify(g2));
}

console.log("\n[3] 改共享阈值 → 两侧必须同时跟着变（证明真共用）");
{
  const leaf = join(ENGINE, "lib", "context-contract.cjs");
  const orig = readFileSync(leaf, "utf8");
  putContext("## 术语\n\n- 术语：甲\n  定义：甲。\n\n" + "补记正文。\n".repeat(4000));
  const baseBytes = Buffer.byteLength(readFileSync(ctxFile, "utf8"));
  // 把软上限抬到远超当前体积：两侧都应转为「未超」
  writeFileSync(leaf, orig.replace("const CONTEXT_SOFT_LIMIT = 30720;", `const CONTEXT_SOFT_LIMIT = ${baseBytes + 100000};`), "utf8");
  const l3 = lint();
  const g3 = f31();
  ok("抬高阈值后 lint 不再报超", l3.overSoft === false, `${l3.bytes}B / soft=${l3.softLimit}`);
  ok("抬高阈值后 F31 也不再报超", !g3.some((s) => s.includes("软上限")), JSON.stringify(g3));
  writeFileSync(leaf, orig, "utf8");
  ok("还原后两侧恢复报超", lint().overSoft === true && f31().some((s) => s.includes("软上限")), "");
}

console.log("\n[4] 收尾两次 refresh 的消费者归属（量测结论锁进测试）");
{
  const wrap = readFileSync(join(REPO, "wrap-up.cjs"), "utf8");
  const REFRESH = '"resume-context.js"), "refresh"';
  const refreshCalls = wrap.split(REFRESH).length - 1;
  ok("收尾链恰好两次 refresh（前置 + 末尾）", refreshCalls === 2, `实际 ${refreshCalls} 次`);
  const preIdx = wrap.indexOf(REFRESH);
  const maintainIdx = wrap.indexOf('"5/7 maintain"');
  const lastIdx = wrap.lastIndexOf(REFRESH);
  ok("前置 refresh 在 maintain 之前（mirror 才能备份到 fresh manifest）", preIdx >= 0 && maintainIdx > preIdx, `pre=${preIdx} maintain=${maintainIdx}`);
  ok("末尾 refresh 在 maintain 之后（活体 manifest 收尾时 fresh）", lastIdx > maintainIdx, `last=${lastIdx} maintain=${maintainIdx}`);
  const actors = [...wrap.matchAll(/"refresh", "--actor", `wrapup-\$\{ACTOR\}`/g)].length;
  ok("两次都带 wrapup 归因（活体那份此前丢归因）", actors === 2, `实际 ${actors} 处`);
  ok("量测依据写进注释（不是冗余，是两个消费者）", wrap.includes("两个不同消费者") && wrap.includes("mirror"), "缺少依据说明");
  // mirror 确实把 manifest 纳入备份 —— 这是前置 refresh 存在的理由
  const cliSrc = readFileSync(join(REPO, "memory-cli.js"), "utf8");
  ok("mirror 的 continuityFiles 含 resume-manifest.json",
    /const continuityFiles = \[[^\]]*"resume-manifest\.json"/.test(cliSrc), "备份不含 manifest，前置 refresh 的理由就不成立");
}

rmSync(SB, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) { for (const f of failures) console.log("  - " + f); process.exitCode = 1; }
