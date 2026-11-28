// tests/write-fields-test.js — 票 18 / 28：写卡字段的硬约束
// 判据：
//   1) 旧卡校验拒绝非法 epistemic
//   2) 旧卡校验拒绝非法 source_kind
//   3) 旧卡兼容合法字段，旧版候选确认保留来源与情境
//   4) 流程类查询下，type=规则 的卡排在 type=事件 前面（相同正文）
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REAL = path.resolve(__dirname, '..');
const NODE = process.execPath;
const SB = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-fields-'));
let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log('  [PASS] ' + name); }
  else { fail += 1; console.log('  [FAIL] ' + name + ' -- ' + detail); }
};
function run(args, script = 'memory-cli.js') {
  const r = spawnSync(NODE, ['--experimental-sqlite', path.join(REAL, script), ...args, '--root', SB], { encoding: 'utf8', timeout: 60000 });
  try { return JSON.parse(r.stdout); } catch { return { raw: String(r.stdout || r.stderr).slice(0, 200) }; }
}

fs.mkdirSync(path.join(SB, 'memories'), { recursive: true });
for (const f of ['reply-policy.json', 'inject.config.json']) {
  try { fs.copyFileSync(path.join(REAL, f), path.join(SB, f)); } catch {}
}
// 引擎脚本与依赖（沙箱要能独立跑）
for (const f of fs.readdirSync(REAL)) if (/\.(js|cjs|mjs)$/.test(f)) { try { fs.copyFileSync(path.join(REAL, f), path.join(SB, f)); } catch {} }
for (const d of ['lib', 'core']) {
  try { fs.cpSync(path.join(REAL, d), path.join(SB, d), { recursive: true }); } catch {}
}

console.log('=== 写卡字段约束（票 18/28） ===');
const card = (id, type, body, fields = '') => `---\nid: ${id}\ncreated: 2026-08-10T10:00:00+08:00\nsource: daily/2026-08-10.md\nstatus: 🟢当前\ntype: ${type}\ntags: [测试]\nscope: global\n${fields}---\n${body}\n`;
// 顶层 add 不再写旧卡。用同一份卡面检验合法字段及每个非法值。
const fields = 'epistemic: fact\nsource_kind: user_said\nsituation: 当准备推送发布时\nentities: [verify, 数据仓]\n';
const fieldCard = card('20260810-0001', '规则', '发布卡面字段校验样例', fields);
const fixture = path.join(SB, 'fields.md');
function validate(text) {
  fs.writeFileSync(fixture, text, 'utf8');
  return run(['check', fixture], 'validate.js');
}
const badEpi = validate(fieldCard.replace('epistemic: fact', 'epistemic: nonsense'));
check('1. 非法 epistemic 被拒', badEpi.ok === false && badEpi.reasons?.some(r => /非法 epistemic/.test(r)), JSON.stringify(badEpi));
const badKind = validate(fieldCard.replace('source_kind: user_said', 'source_kind: device'));
check('2. 非法 source_kind 被拒', badKind.ok === false && badKind.reasons?.some(r => /非法 source_kind/.test(r)), JSON.stringify(badKind));
const ok = validate(fieldCard);
check('3a. 合法旧卡字段通过校验', ok.ok === true, JSON.stringify(ok));

// 规则类提权：两张卡仅类型和 ID 不同，两个结果都须命中。
const twinBody = '发布前先跑 verify 检查，再同步数据仓，最后推送远端';
const eventId = '20260810-0002';
const ruleId = '20260810-0003';
const mem = path.join(SB, 'memories');
fs.writeFileSync(path.join(mem, `${eventId}.md`), card(eventId, '事件', twinBody, fields), 'utf8');
fs.writeFileSync(path.join(mem, `${ruleId}.md`), card(ruleId, '规则', twinBody, fields), 'utf8');
const s = run(['search', '发布前先做什么步骤流程', '--top', '5']);
const ids = (s.results || []).map(r => r.id);
check('4. 流程类查询下规则卡排在同正文事件卡之前', ids[0] === ruleId && ids.includes(eventId), JSON.stringify(ids));

const candidate = run(['candidate', 'add', '生产发布前先运行验证脚本并记录结果', '--kind', 'rule', '--scope', 'workspace',
  '--source-ref', 'manual:fields', '--source-kind', 'user_said', '--situation', '当准备推送发布时', '--confidence', '0.9']);
const confirmed = candidate.added === true ? run(['candidate', 'confirm', candidate.candidate_id]) : candidate;
const activeId = confirmed.items?.[0]?.active_memory_id;
const bucket = activeId && path.join(mem, `${activeId.slice(0, 4)}-${activeId.slice(4, 6)}.md`);
const text = bucket && fs.existsSync(bucket) ? fs.readFileSync(bucket, 'utf8') : '';
check('3b. 旧版候选确认后来源和情境写入卡面', confirmed.confirmed === 1 && /^source_kind: user_said$/m.test(text) && /^situation: 当准备推送发布时$/m.test(text), JSON.stringify(confirmed));

fs.rmSync(SB, { recursive: true, force: true });
console.log('\n' + (fail === 0 ? 'ALL PASS' : 'FAILED') + ': ' + pass + '/' + (pass + fail));
process.exit(fail === 0 ? 0 : 1);