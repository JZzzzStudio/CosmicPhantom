// tests/validate-drift-audit.js — 校验器单实现守卫 + 绝对期望回归
//
// 历史：本文件原是「合并前」的漂移审计（validateInline vs validate.js check 对同一批样例比差异）。
// 2026-11-30 审计 F4：validateInline 已从 memory-cli.js 移除后，runInline() 恒返回 null，
//   每个样例都走 `check(..., true)` —— validate.js 的真实结果从不被断言，整份文件恒真；
//   且硬编码读 os.homedir()/.cosmic-phantom 的生产实例，干净克隆上根本跑不了。
// 现在：① 单实现守卫（memory-cli.js 不得再出现 validateInline）；
//       ② 对 15 个合成样例断言 validate.js 的**绝对期望**（期望来自规则文档，不来自实现输出）；
//       ③ 全部沙箱化，不依赖生产实例；可选 CP_VALIDATE_AUDIT_ROOT 才追加真实卡扫描并显式计数。
// 用法: node tests/validate-drift-audit.js
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REAL = path.resolve(__dirname, "..");
const NODE = process.execPath;
const SB = fs.mkdtempSync(path.join(os.tmpdir(), "cp-validate-audit-"));
let pass = 0, fail = 0, skipped = 0;

function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  [PASS] ${name}`); }
  else { fail++; console.log(`  [FAIL] ${name} -- ${detail}`); }
}

// ---- ① 单实现守卫：两侧判据不同源（源码文本 vs 运行结果）----
const CLI_SRC = fs.readFileSync(path.join(REAL, "memory-cli.js"), "utf8");
check("V0 单实现达成（memory-cli.js 不再含 validateInline）", !/function\s+validateInline\s*\(/.test(CLI_SRC),
  "memory-cli.js 又出现 validateInline → 两份校验会悄悄漂移");

// ---- ② 绝对期望样例 ----
// 期望依据 validate.js 头部声明的规则：缺 frontmatter/缺字段/id 格式/枚举/source 格式/25KB/短正文无 tags。
// 每条给 ok 与必须出现的 reason 关键字；关键字来自规则文案，不是从实现输出回填。
const okFm = "id: 20260811-0001\ncreated: 2026-08-11T00:00:00+08:00\nstatus: 🟢当前\ntype: 偏好\ntags: [测试]\nscope: global\n";
const SAMPLES = [
  { n: "01-合法条目", fm: okFm, body: "这是一条完全合法的记忆条目内容。", ok: true },
  { n: "02-缺id", text: "---\ncreated: 2026-08-11T00:00:00+08:00\nstatus: 🟢当前\ntags: [x]\nscope: global\n---\n缺少 id 的条目", ok: false, reason: "缺字段 id" },
  { n: "03-id格式非法", text: "---\nid: abc\ncreated: 2026-08-11T00:00:00+08:00\nstatus: 🟢当前\ntags: [x]\nscope: global\n---\nid 格式错误的条目", ok: false, reason: "id 格式非法" },
  { n: "04-非法status", text: "---\nid: 20260811-0002\ncreated: 2026-08-11T00:00:00+08:00\nstatus: 非法\ntags: [x]\nscope: global\n---\n非法状态条目", ok: false, reason: "非法状态" },
  { n: "05-非法type", text: "---\nid: 20260811-0003\ncreated: 2026-08-11T00:00:00+08:00\nstatus: 🟢当前\ntype: 玄学\ntags: [x]\nscope: global\n---\n非法类型条目", ok: false, reason: "非法类型" },
  { n: "06-非法scope", text: "---\nid: 20260811-0004\ncreated: 2026-08-11T00:00:00+08:00\nstatus: 🟢当前\ntags: [x]\nscope: 全球\n---\n非法 scope 条目", ok: false, reason: "非法 scope" },
  { n: "07-source非法", text: "---\nid: 20260811-0005\ncreated: 2026-08-11T00:00:00+08:00\nstatus: 🟢当前\ntags: [x]\nscope: global\nsource: events.db:bad\n---\nsource 格式错误条目", ok: false, reason: "source 格式非法" },
  { n: "08-正文过短无tags", text: "---\nid: 20260811-0006\ncreated: 2026-08-11T00:00:00+08:00\nstatus: 🟢当前\nscope: global\n---\n短", ok: false, reason: "正文过短" },
  // 规则原文是「正文过短 **且无 tags/source**」→ 有 tags 时豁免，期望 ok:true。
  { n: "09-正文过短有tags（规则豁免）", text: "---\nid: 20260811-0007\ncreated: 2026-08-11T00:00:00+08:00\nstatus: 🟢当前\ntags: [x]\nscope: global\n---\n短", ok: true },
  // F6 已修（2026-12-01）：规则原本拿 title 与含 frontmatter 的 raw 比 Dice，被字段名稀释成死规则；
  //   改为与正文比后，正文只是标题重复会被真正拦下。
  { n: "10-标题复制（正文只是标题重复）", text: "---\nid: 20260811-0008\ncreated: 2026-08-11T00:00:00+08:00\nstatus: 🟢当前\ntags: [x]\nscope: global\ntitle: 记忆标题\n---\n记忆标题记忆标题记忆标题", ok: false, reason: "疑似标题复制" },
  // 反例：标题是短标签、正文是真实内容 → 不得误杀
  { n: "16-标题与正文不同（不得误判标题复制）", text: "---\nid: 20260811-0009\ncreated: 2026-08-11T00:00:00+08:00\nstatus: 🟢当前\ntags: [x]\nscope: global\ntitle: 迁移裁决\n---\n三域迁移按逐卡处置表执行，导出非 CP 内容，历史卡一律归档，重复只留一个代表。", ok: true },
  { n: "11-超25KB", fm: okFm, body: "x".repeat(26 * 1024), ok: false, reason: "文件超上限" },
  { n: "12-BOM文件", text: `﻿---\n${okFm}---\n带 BOM 的合法条目内容若干字。`, ok: true },
  { n: "13-CRLF文件", text: `---\r\n${okFm.replace(/\n/g, "\r\n")}---\r\nCRLF 换行的合法条目内容若干字。`, ok: true },
  { n: "14-二进制垃圾", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]), ok: false, reason: "缺 frontmatter" },
  { n: "15-缺frontmatter", text: "没有任何元数据的裸文本", ok: false, reason: "缺 frontmatter" },
];

function runValidate(file) {
  const r = spawnSync(NODE, [path.join(REAL, "validate.js"), "check", file, "--root", SB], { encoding: "utf8", timeout: 30000 });
  try { return { status: r.status, json: JSON.parse(r.stdout) }; }
  catch { return { status: r.status, json: null, raw: String(r.stdout || r.stderr || "").slice(0, 160) }; }
}

try {
  for (const s of SAMPLES) {
    const file = path.join(SB, s.n.replace(/[^\w一-鿿-]/g, "_") + ".md");
    if (s.buffer) fs.writeFileSync(file, s.buffer);
    else fs.writeFileSync(file, s.text !== undefined ? s.text : `---\n${s.fm}---\n${s.body}`, "utf8");
    const r = runValidate(file);
    if (!r.json) { check(`${s.n}: 输出可解析`, false, `exit=${r.status} raw=${r.raw}`); continue; }
    const okMatch = r.json.ok === s.ok;
    const reasonMatch = !s.reason || (r.json.reasons || []).some(x => String(x).includes(s.reason));
    check(`${s.n}: ok=${s.ok}${s.reason ? " 且含「" + s.reason + "」" : ""}`, okMatch && reasonMatch,
      `实际 ok=${r.json.ok} reasons=${JSON.stringify(r.json.reasons || []).slice(0, 180)}`);
  }

  // ---- ③ 可选真实卡扫描：只有显式给根才跑，否则显式计 skipped（不静默）----
  const auditRoot = process.env.CP_VALIDATE_AUDIT_ROOT;
  if (auditRoot && fs.existsSync(path.join(auditRoot, "memories"))) {
    const files = fs.readdirSync(path.join(auditRoot, "memories")).filter(f => f.endsWith(".md"));
    let bad = 0;
    for (const f of files) {
      const r = runValidate(path.join(auditRoot, "memories", f));
      if (!r.json) { bad++; continue; }
      // 真实卡只要求「输出可解析且 ok 是布尔」，不假设全部合法（生产库本就可能有历史欠账）
      if (typeof r.json.ok !== "boolean") bad++;
    }
    check(`V2 真实卡扫描输出全部可解析（${files.length} 张，异常 ${bad}）`, bad === 0, `root=${auditRoot}`);
  } else {
    skipped += 1;
    console.log("  [SKIP] V2 真实卡扫描 —— 未设 CP_VALIDATE_AUDIT_ROOT（环境豁免，**不计通过**）");
  }
} finally {
  fs.rmSync(SB, { recursive: true, force: true });
  check("V3 沙箱已清理", !fs.existsSync(SB), SB);
}

console.log(`\n===== validate-drift-audit: ${pass} passed / ${fail} failed / ${skipped} skipped =====`);
process.exit(fail ? 1 : 0);
