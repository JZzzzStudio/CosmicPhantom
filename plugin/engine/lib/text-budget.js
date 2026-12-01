// lib/text-budget.js — UTF-8 字节预算截断的**唯一判据**（P3-02，2026-12-01 抽出）
//
// 由来：memory-retrieval 与 resume-context 各有一份 truncateUtf8，同名不同契约——
//   前者有 String(value ?? "") 与 maxBytes<=0/非有限 的入口守卫，后者没有。
//   注入预算与恢复预算必须用同一把尺子，所以收敛到这里。
// 刻意做成**零依赖叶子模块**：恢复胶囊要在降级环境里也能跑，
//   不能为了共用一个截断函数就把检索/来源可见性整条栈拖进去。
// memory-retrieval 继续 re-export，外部调用方（inject / memory-cli）接口不变。
export function truncateUtf8(value, maxBytes) {
  const text = String(value ?? "");
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return "";
  if (Buffer.byteLength(text) <= maxBytes) return text;
  let low = 0, high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, middle)) <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, low);
}
