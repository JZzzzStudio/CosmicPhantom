// tests/supersede-test.js — 票 21：冲突态 / 预览不改盘 / 回滚复原
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const REAL = path.resolve(__dirname, '..');
const NODE = process.execPath;
const SB = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-supersede-'));
let pass = 0, fail = 0;
const check = (n, c, d = '') => { if (c) { pass++; console.log('  [PASS] ' + n); } else { fail++; console.log('  [FAIL] ' + n + ' -- ' + d); } };
const run = (args) => {
  const r = spawnSync(NODE, ['--experimental-sqlite', path.join(REAL, 'memory-cli.js'), ...args, '--root', SB], { encoding: 'utf8', timeout: 60000 });
  try { return JSON.parse(r.stdout); } catch { return { raw: String(r.stdout || r.stderr).slice(0, 200) }; }
};
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

fs.mkdirSync(path.join(SB, 'memories'), { recursive: true });
for (const f of ['reply-policy.json', 'inject.config.json']) { try { fs.copyFileSync(path.join(REAL, f), path.join(SB, f)); } catch {} }
for (const f of fs.readdirSync(REAL)) if (/\.(js|cjs|mjs)$/.test(f)) { try { fs.copyFileSync(path.join(REAL, f), path.join(SB, f)); } catch {} }
for (const d of ['lib', 'core']) { try { fs.cpSync(path.join(REAL, d), path.join(SB, d), { recursive: true }); } catch {} }

console.log('=== 冲突态与回滚（票 21） ===');
// 用固定月份的旧桶夹具覆盖同桶条目变更。
const a = '20260810-0001';
const b = '20260810-0002';
const card = (id, body) => `---\nid: ${id}\ncreated: 2026-08-10T10:00:00+08:00\nsource: daily/2026-08-10.md\nstatus: 🟢当前\ntype: 规则\ntags: [测试]\nscope: workspace\n---\n${body}\n`;
const cardA = card(a, '冲突测试卡甲：这条规则说发布前先跑测试');
const cardB = card(b, '冲突测试卡乙：这条规则说发布前先跑构建');
const mapFile = path.join(SB, 'memories', '2026-08.md');
fs.writeFileSync(mapFile, `# 2026-08 记忆桶\n\n§§§\n\n${cardA}\n§§§\n\n${cardB}`, 'utf8');
const before = sha(mapFile);
const preview = run(['supersede', a, b, '--preview']);
const afterPreview = sha(mapFile);
check('1. 预览不改盘（前后 sha 相同）', preview.ok === true && preview.preview === true && preview.oldId === a && preview.newId === b && before === afterPreview, JSON.stringify(preview));

const [,, expectedSibling] = fs.readFileSync(mapFile, 'utf8').split('§§§').map(s => s.trim());
const applied = run(['supersede', a, b, '--as-conflict']);
const [, conflicted, sibling] = fs.readFileSync(mapFile, 'utf8').split('§§§').map(s => s.trim());
check('2. 仅甲卡写入冲突状态及乙卡 ID', applied.conflict === a && applied.with === b && conflicted.includes(`id: ${a}\n`) && conflicted.includes(`status: ⚠️冲突\nconflicts_with: ${b}\n`) && sibling === expectedSibling, JSON.stringify(applied));

const rolled = run(['supersede', a, '--rollback']);
const [, restored, siblingAfter] = fs.readFileSync(mapFile, 'utf8').split('§§§').map(s => s.trim());
check('3. 回滚复原（状态回当前、冲突字段清除）', rolled.rollback === a && restored.replace(/\n{2,}/g, '\n') === cardA.trim() && siblingAfter === expectedSibling, JSON.stringify(rolled) + ' | ' + restored);

fs.rmSync(SB, { recursive: true, force: true });
console.log('\n' + (fail === 0 ? 'ALL PASS' : 'FAILED') + ': ' + pass + '/' + (pass + fail));
process.exit(fail === 0 ? 0 : 1);