/**
 * lib/state-contract.js — 状态项时间戳的唯一判据（P3-02，2026-12-01）
 *
 * 病根（沙箱实证）：TTL 键公式曾在三处各存一份 ——
 *   写入侧 current-state.js / 守卫侧 memory-cli.js verify / 自检侧 guard-selftest.js F15。
 *   只改写入侧口径（sha256 前 16 位 → 前 12 位），守卫读不到键，`if (t && …)` 静默跳过：
 *   项已挂 40 天却零命中、无报错、verify 照常绿；而自检用自己的公式写键，仍然绿。
 *   → 守卫与自检共享同一份副本、一起偏离真源，构成自证循环。
 *
 * 收敛：键推导、TTL 阈值、过期文案只此一份，写入侧与守卫侧都从这里取。
 *   另把「键读不到」从静默跳过改为可显式暴露（untrackedStateItems），
 *   否则口径再次分叉时依旧表现为全绿。
 *
 * 零依赖叶子：只用 node:crypto，不拖进 fs / 检索栈，恢复与收尾路径可安全引用。
 */
import { createHash } from "node:crypto";

/** 状态项 TTL（天）。语义＝最后一次确认距今；重述同文也算确认。 */
export const STATE_TTL_DAYS = Object.freeze({ nextActions: 30, blockers: 14 });

/** 时间戳键：字段名 + 项内容 SHA256 前 16 位。写入侧与守卫侧必须共用本函数。 */
export function stateItemKey(field, item) {
  return `${field}:${createHash("sha256").update(String(item ?? "")).digest("hex").slice(0, 16)}`;
}

const MESSAGE = {
  nextActions: (item, limit) => `nextActions 项 ${item.slice(0, 30)}… 已挂 ${limit}+ 天（TTL 过期，收尾时清或重述）`,
  blockers: (item, limit) => `blockers 项 ${item.slice(0, 30)}… 已阻塞 ${limit}+ 天（TTL 过期，解决或移除）`,
};

function itemsOf(state, field) {
  return Array.isArray(state?.[field]) ? state[field].map((x) => String(x ?? "")) : [];
}

/**
 * 超期项。now 可注入以便测试；缺时间戳的项不在此处报过期（交由 untrackedStateItems 显式暴露）。
 * @returns {Array<{field:string,item:string,days:number,limit:number,message:string}>}
 */
export function staleStateItems(state, timestamps, now = Date.now()) {
  const map = timestamps && typeof timestamps === "object" ? timestamps : {};
  const out = [];
  for (const [field, limit] of Object.entries(STATE_TTL_DAYS)) {
    for (const item of itemsOf(state, field)) {
      const raw = map[stateItemKey(field, item)];
      if (!raw) continue;
      const days = (now - Date.parse(raw)) / 86400000;
      if (!Number.isFinite(days) || days <= limit) continue;
      out.push({ field, item, days, limit, message: MESSAGE[field](item, limit) });
    }
  }
  return out;
}

/**
 * 有时间戳表、却查不到键的状态项 —— 写入侧与守卫侧口径分叉的唯一可见信号。
 * 没有这些项时返回空数组；调用方只在时间戳表确实存在且可解析时才据此报 stale。
 */
export function untrackedStateItems(state, timestamps) {
  const map = timestamps && typeof timestamps === "object" ? timestamps : {};
  const out = [];
  for (const field of Object.keys(STATE_TTL_DAYS)) {
    for (const item of itemsOf(state, field)) {
      if (!map[stateItemKey(field, item)]) out.push({ field, item });
    }
  }
  return out;
}
