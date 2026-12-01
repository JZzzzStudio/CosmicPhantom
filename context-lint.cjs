#!/usr/bin/env node
/**
 * context-lint.cjs — CONTEXT.md 术语表体检（D-07，2026-10-28）
 *
 * 只读：统计体积、段落、术语数、同名重复、近义候选（归一化后相同）。
 * 用法：
 *   node context-lint.cjs [--root <根>] [--json]
 * 输出：JSON（默认）或人读摘要（--json 关闭）。
 *
 * P3-02（2026-12-01）：体积阈值、术语归一化、术语行识别、重复分组全部委托
 *   lib/context-contract.cjs —— 与 verify 的 F31 守卫共用同一份判据。
 *   此前两处各存一份字面量与正则，改 lint 口径守卫仍按旧口径判（静默偏离真源）。
 */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {
  CONTEXT_SOFT_LIMIT: SOFT_LIMIT,
  CONTEXT_HARD_LIMIT: HARD_LIMIT,
  parseContext,
  groupTerms,
  duplicateGroups,
} = require("./lib/context-contract.cjs");

const arg = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const ROOT = arg("--root") || path.join(os.homedir(), ".cosmic-phantom");
const FILE = path.join(ROOT, ".context", "CONTEXT.md");

if (!fs.existsSync(FILE)) {
  console.log(JSON.stringify({ ok: false, error: `CONTEXT.md 不存在：${FILE}` }, null, 2));
  process.exit(1);
}
const raw = fs.readFileSync(FILE, "utf8");
const bytes = Buffer.byteLength(raw);
const { sections, terms } = parseContext(raw);
const byKey = groupTerms(terms);
const duplicates = duplicateGroups(terms);
const result = {
  ok: duplicates.length === 0 && bytes <= SOFT_LIMIT,
  file: FILE,
  bytes,
  softLimit: SOFT_LIMIT,
  hardLimit: HARD_LIMIT,
  overSoft: bytes > SOFT_LIMIT,
  overHard: bytes > HARD_LIMIT,
  sections: sections.length,
  terms: terms.length,
  uniqueTerms: byKey.size,
  duplicates,
};
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`CONTEXT.md ${(bytes / 1024).toFixed(1)}KB / ${sections.length} 段 / ${terms.length} 术语（去重 ${byKey.size}）`);
  console.log(`软上限 ${SOFT_LIMIT / 1024}KB：${bytes > SOFT_LIMIT ? "超了" : "未超"}；重复术语：${duplicates.length} 组`);
  for (const d of duplicates) console.log(`  - ${d.key} ×${d.count}：${d.entries.map(e => e.section).join(" / ")}`);
}
