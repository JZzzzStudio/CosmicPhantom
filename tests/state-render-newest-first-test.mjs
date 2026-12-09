// 状态块渲染守卫（2026-12-09 点3修法）：最新优先＋每段最新保底＋header 让位。
// 红灯历史：原渲染按数组顺序从头装、装满即停（head-keep），completed/nextActions 旧→新排列，
// 最新接力信息在尾部被丢；MCP 700B 下 header 吃光预算 → 下一步/已完成整段省略 → 新会话照旧目标原地打转。
import { renderStateBlock } from "../lib/state-render.js";

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { cond ? pass++ : fail++; console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? " | " + extra : ""}`); };

const state = {
  status: "active",
  objective: "目标占位文本用于预算测试",
  summary: "摘要占位文本用于预算测试验证让位行为",
  doneWhen: "完成判定占位",
  verifyCmd: "验证方式占位",
  updatedAt: new Date().toISOString(),
  nextActions: ["旧行动A", "旧行动B", "最新行动C"],
  blockers: ["旧阻塞A", "最新阻塞B"],
  doNot: ["旧禁止A", "最新禁止B"],
  completed: ["2026-12-01 旧完成", "2026-12-02 旧完成", "最近一步：2026-12-09 最新完成"],
  verification: ["旧验证A", "最新验证B"],
  workingFiles: ["旧文件A", "最新文件B"],
};
const opts = { freshness: false };

// 1) 紧预算：最新项存活、旧项被省略
const tight = renderStateBlock(state, { ...opts, quota: 260, sections: ["nextActions", "completed"] });
ok("紧预算保留最新行动", tight.text.includes("最新行动C"), tight.text.replace(/\n/g, " | "));
ok("紧预算保留最近一步", tight.text.includes("最近一步：2026-12-09 最新完成"));
ok("紧预算省略旧完成", !tight.text.includes("2026-12-01 旧完成"));
ok("省略显式报告", tight.text.includes("[省略]") && tight.omitted.length > 0);

// 2) 每段最新保底：辅助段不得把接力段整段挤掉
const mid = renderStateBlock(state, { ...opts, quota: 700, sections: ["nextActions", "blockers", "doNot", "completed", "verification", "workingFiles"] });
for (const [name, needle] of [["下一步", "最新行动C"], ["阻塞", "最新阻塞B"], ["禁止", "最新禁止B"], ["已完成", "最近一步"], ["验证", "最新验证B"], ["工作文件", "最新文件B"]]) {
  ok(`中段保底：${name}最新项在场`, mid.text.includes(needle));
}

// 3) header 让位：小预算下开头字段被省略且计数，不静默
const small = renderStateBlock(state, { ...opts, quota: 120, sections: ["nextActions", "completed"] });
ok("小预算 header 让位（摘要被省略）", !small.text.includes("摘要占位") && small.omitted.some(o => o.section === "summary"));

// 4) 展示顺序：header 最前；段内最新在前
const order = renderStateBlock(state, { ...opts, quota: 3000, sections: ["nextActions", "completed"] });
const lines = order.text.split("\n");
ok("header 在列表段之前", lines.findIndex(l => l.startsWith("objective:")) < lines.findIndex(l => l === "下一步:"));
ok("段内最新在前", order.text.indexOf("最新行动C") < order.text.indexOf("旧行动A") && order.text.indexOf("最近一步") < order.text.indexOf("2026-12-01 旧完成"));

// 5) 大预算全量：不丢项
const full = renderStateBlock(state, { ...opts, quota: 9000, sections: "all" });
ok("大预算全量无省略", full.omitted.length === 0 && full.text.includes("旧行动A") && full.text.includes("2026-12-01 旧完成"));

// 6) 空状态不崩、不伪造
const empty = renderStateBlock({ revision: 0 }, { ...opts, quota: 700 });
ok("空状态正常渲染", typeof empty.text === "string" && !empty.text.includes("最近一步"));

// 7) 开场陈旧告警（点11）：非今日更新显式建议收尾，今日不告警
const stale = renderStateBlock({ status: "active", objective: "x", updatedAt: new Date(Date.now() - 2 * 86400000).toISOString(), nextActions: ["a"], completed: [] }, { ...opts, quota: 2000 });
ok("状态陈旧显式告警建议收尾", stale.text.includes("建议跑收尾刷新"));
const fresh = renderStateBlock({ status: "active", objective: "x", updatedAt: new Date().toISOString(), nextActions: ["a"], completed: [] }, { ...opts, quota: 2000 });
ok("今日更新不告警", fresh.text.includes("（今天）") && !fresh.text.includes("建议跑收尾"));

console.log(`\n${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);