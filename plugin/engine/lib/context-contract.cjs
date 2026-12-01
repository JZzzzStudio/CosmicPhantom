/**
 * lib/context-contract.cjs — CONTEXT.md 术语治理的唯一判据（P3-02，2026-12-01）
 *
 * 病根：同一套判据曾在两处各存一份 ——
 *   ① 软上限 30720：context-lint.cjs 与 memory-cli.js 的 F31 守卫各写一遍字面量；
 *   ② 术语归一化 toLowerCase + 去空白/标点：两处各写一遍正则；
 *   ③ 术语行识别 /^-\s*术语[：:]\s*(.+?)\s*$/：两处各写一遍。
 *   改 lint 的口径，F31 守卫仍按旧口径判 —— 与 TTL 键分叉同一类病灶（守卫静默偏离真源）。
 *
 * 收敛：体积阈值、归一化、术语行识别、重复分组只此一份，lint 与守卫都从这里取。
 *
 * 为什么是 .cjs：消费者既有 CJS（context-lint.cjs）又有 ESM（memory-cli.js）。
 *   便携 node 为 v22.12，require(ESM) 虽已可用但属边界版本；用 CJS 叶子两边都稳。
 *   ESM 侧以默认导入再解构，不依赖 cjs-module-lexer 的具名导出探测。
 */

/** 软上限 30KB：超了提示归档历史补记，不阻塞。 */
const CONTEXT_SOFT_LIMIT = 30720;
/** 硬上限 40KB：超了属结构性膨胀，需要拆分而非继续追加。 */
const CONTEXT_HARD_LIMIT = 40960;
/** 术语行。捕获组 1 = 术语名（已去尾随空白）。 */
const TERM_LINE = /^-\s*术语[：:]\s*(.+?)\s*$/;
/** 定义行 lookahead 窗口：术语行之后最多看这么多行。 */
const DEFINITION_LOOKAHEAD = 8;
/** 定义摘要长度上限。 */
const DEFINITION_MAX = 120;

/** 归一化：小写 + 去掉空白与标点符号，用于判「同名」。 */
function normalizeTerm(name) {
  return String(name || "").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
}

/**
 * 解析术语表。
 * @returns {{sections:Array<{title:string,line:number}>,terms:Array<{name:string,key:string,section:string,line:number,definition:string}>}}
 */
function parseContext(raw) {
  const lines = String(raw ?? "").split(/\r?\n/);
  const sections = [];
  const terms = [];
  let currentSection = "(root)";
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) { currentSection = h[1]; sections.push({ title: h[1], line: i + 1 }); continue; }
    const t = line.match(TERM_LINE);
    if (!t) continue;
    const name = t[1].trim();
    let definition = "";
    for (let j = i + 1; j < Math.min(i + DEFINITION_LOOKAHEAD, lines.length); j += 1) {
      const d = lines[j].match(/^\s+定义[：:]\s*(.+)$/);
      if (d) { definition = d[1].trim(); break; }
      if (TERM_LINE.test(lines[j])) break;
    }
    terms.push({ name, key: normalizeTerm(name), section: currentSection, line: i + 1, definition: definition.slice(0, DEFINITION_MAX) });
  }
  return { sections, terms };
}

/** 按归一化键分组。 */
function groupTerms(terms) {
  const byKey = new Map();
  for (const t of terms || []) {
    if (!byKey.has(t.key)) byKey.set(t.key, []);
    byKey.get(t.key).push(t);
  }
  return byKey;
}

/** 同名重复组（count > 1）。lint 与 F31 守卫共用，避免两边各判一遍。 */
function duplicateGroups(terms) {
  return [...groupTerms(terms).entries()]
    .filter(([, v]) => v.length > 1)
    .map(([key, v]) => ({ key, count: v.length, entries: v.map((x) => ({ name: x.name, section: x.section, line: x.line })) }));
}

exports.CONTEXT_SOFT_LIMIT = CONTEXT_SOFT_LIMIT;
exports.CONTEXT_HARD_LIMIT = CONTEXT_HARD_LIMIT;
exports.TERM_LINE = TERM_LINE;
exports.normalizeTerm = normalizeTerm;
exports.parseContext = parseContext;
exports.groupTerms = groupTerms;
exports.duplicateGroups = duplicateGroups;
