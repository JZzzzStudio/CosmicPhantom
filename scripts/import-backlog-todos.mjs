#!/usr/bin/env node
/**
 * 把 pro/cp-backlog-20261203.md 的未完成台账落成 project 域实体。
 *
 * 用法:
 *   node scripts/import-backlog-todos.mjs                 # dry-run，只打印
 *   node scripts/import-backlog-todos.mjs --apply         # 写入真实例
 *   node scripts/import-backlog-todos.mjs --root <实例根> --apply
 *
 * 口径（2026-12-04 用户确认「全做」）:
 *   - 13 个未完成编号 + 27 条子项 + 4 条已完成编号的残留 = 44 个实体
 *   - 只落 open/blocked 状态；结项后由 correct/archive 处理
 *   - 来源写 manual:cp-backlog-20261203:<编号>，可回溯到 backlog 行
 */
import { previewDirectActivation, activateDirect } from "../memory-domains.js";

const argv = process.argv.slice(2);
const get = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const ROOT = get("--root") || process.cwd();
const APPLY = argv.includes("--apply");

const SRC = "pro/cp-backlog-20261203.md";
const items = [
  // ---------- P0 ----------
  { key: "P1-06", priority: "P0", status: "进行中", title: "空实例假故障与守卫收口", children: 5,
    body: ["空实例 verify 报 4–5 条假故障；9 条守卫无覆盖；守卫基线仍含已删的 F5/F10/F23；F56 计数待定性。",
           "此编号同时挂 §2 主表与 §3 三条新缺口，是本轮 P0 的核心。"] },
  { key: "P1-06-1", parent: "P1-06", priority: "P0", status: "未完成", title: "空实例假故障收口",
    body: ["区分「还没建」与「坏了」：黄金集无基线、manifest missing、F20 自身 ENOENT、死机制计数各自降级。",
           "验收：全新空实例跑 verify 不再报 4–5 条假故障。"] },
  { key: "P1-06-2", parent: "P1-06", priority: "P0", status: "未完成", title: "9 条无覆盖守卫逐条裁决",
    body: ["逐条处理 F6/F8/F9/F12/F17/F18/F19/F20/F21：补覆盖、降级或明确下线。",
           "每条给出裁决和理由，不只做形式筛查。"] },
  { key: "P1-06-3", parent: "P1-06", priority: "P0", status: "未完成", title: "守卫基线清理",
    body: ["守卫基线仍含已下线的 F5/F10/F23；清理后更新说明。", "C1 仍只拦新增，不放宽既有判定。"] },
  { key: "P1-06-4", parent: "P1-06", priority: "P0", status: "未完成", title: "F51/F55 补故障注入",
    body: ["给 F51/F55 补故障注入用例，确认报红不是纸面结论。"] },
  { key: "P1-06-5", parent: "P1-06", priority: "P0", status: "未完成", title: "F56 计数定性",
    body: ["`retrieval.domain` calls=0 / fallbacks=2（11-28 旧计数）：判定是旧数据还是计数 bug。",
           "只定性，不篡改数字。"] },
  { key: "P2-04", priority: "P0", status: "未开始", title: "备份、换机、数据退出演练", children: 4,
    body: ["换机器恢复与数据退出的完整演练，决定「带得走」是否成立。"] },
  { key: "P2-04-1", parent: "P2-04", priority: "P0", status: "未开始", title: "备份演练",
    body: ["在备份副本上恢复：配置、游标、证据、三域实体、反馈、审计。"] },
  { key: "P2-04-2", parent: "P2-04", priority: "P0", status: "未开始", title: "换机恢复演练",
    body: ["新目录从零恢复并跑通：verify、检索、注入、候选审阅。"] },
  { key: "P2-04-3", parent: "P2-04", priority: "P0", status: "未开始", title: "可重建资产清单",
    body: ["列出哪些可重建（索引、向量、投影）、哪些不可重建（事件、证据、确认审计）。"] },
  { key: "P2-04-4", parent: "P2-04", priority: "P0", status: "未开始", title: "数据退出边界",
    body: ["明确导出、敏感撤回、保留周期、备份清理四条边界，并写成可执行步骤。"] },

  // ---------- P1 ----------
  { key: "P1-10", priority: "P1", status: "进行中", title: "活跃卡与归档卡语义复核", children: 2,
    body: ["形式筛查已完成；缺的是逐张语义复核与证据记录。"] },
  { key: "P1-10-1", parent: "P1-10", priority: "P1", status: "未完成", title: "81 张活跃卡逐张复核",
    body: ["先默认任务相关，再逐张记录证据与疑点，不只做形式筛查。"] },
  { key: "P1-10-2", parent: "P1-10", priority: "P1", status: "未完成", title: "190 张归档卡抽样确认",
    body: ["抽样确认归档理由成立，记录误归档。"] },
  { key: "P2-03", priority: "P1", status: "未开始", title: "冻结产品验收题集", children: 2,
    body: ["区分命中率与任务正确率；记录漏记、误提取、审阅负担、反复纠错。"] },
  { key: "P2-03-1", parent: "P2-03", priority: "P1", status: "未开始", title: "六大验收场景题集",
    body: ["跨任务接力、三域、无证据弃权、错误注入、来源展开、纠错，各至少一题并冻结哈希。"] },
  { key: "P2-03-2", parent: "P2-03", priority: "P1", status: "未开始", title: "规模档",
    body: ["上千张卡下的检索、注入、确认耗时；当前只验到 275 实体 / 81 活跃。"] },
  { key: "P2-07", priority: "P1", status: "未开始", title: "知识域完整例子", children: 2,
    body: ["证明 knowledge 域不是只有显式检索，而是有完整闭环。"] },
  { key: "P2-07-1", parent: "P2-07", priority: "P1", status: "未开始", title: "知识闭环例子",
    body: ["引用作证据 → 知识候选 → 确认 → 显式检索 → 纠错 → 出处核验。"] },
  { key: "P2-07-2", parent: "P2-07", priority: "P1", status: "未开始", title: "跨域隔离用例",
    body: ["知识域与项目/偏好域混检时不得串味；纳入验收题集。"] },
  { key: "P3-01", priority: "P1", status: "进行中", title: "文档与 help 收尾", children: 2,
    body: ["文档主体已对齐三域与实例即项目；旧票据与 usage 仍过期。"] },
  { key: "P3-01-1", parent: "P3-01", priority: "P1", status: "未完成", title: "文档收尾",
    body: ["旧票据、基线表、中英术语与目录映射收尾。"] },
  { key: "P3-01-2", parent: "P3-01", priority: "P1", status: "未完成", title: "help usage 从命令表生成",
    body: ["当前 help 仍是旧命令表，含已删命令；改成从实际命令表生成。"] },

  // ---------- P2 ----------
  { key: "P2-05", priority: "P2", status: "未开始", title: "可校验下载包与发布", children: 3,
    body: ["包与校验和已完成；后续是推送、Release 与 CI。"] },
  { key: "P2-05-1", parent: "P2-05", priority: "P2", status: "未完成", title: "下载包验证",
    body: ["验证解包、配置、试用、回挂、中断恢复；之后才是 tag/Release。"] },
  { key: "P2-05-2", parent: "P2-05", priority: "P2", status: "未完成", title: "推送与 Release",
    body: ["本地领先 origin/main；授权后推送，Release 与包一起做。"] },
  { key: "P2-05-3", parent: "P2-05", priority: "P2", status: "未完成", title: "CI 启用",
    body: ["`docs/ci.yml` 未启用且分支写 `master`；改 `main` 并迁到 `.github/workflows`。"] },
  { key: "P3-03", priority: "P2", status: "进行中", title: "旧 lane 退役", children: 2,
    body: ["层 5 已删；剩旧 lane 与兼容入口的去留。"] },
  { key: "P3-03-1", parent: "P3-03", priority: "P2", status: "未完成", title: "memories/ 只读兼容期限",
    body: ["定只读兼容的期限与删除条件，列调用方。"] },
  { key: "P3-03-2", parent: "P3-03", priority: "P2", status: "未完成", title: "decision-cards 与兼容入口清点",
    body: ["手动兜底与旧候选兼容入口的调用方清点，再定去留。"] },

  // ---------- P3 / 暂缓 ----------
  { key: "P3-04", priority: "P3", status: "未开始", title: "agent 专属作用域设计", children: 0,
    body: ["实例身份、访问、写入/检索、迁移；默认仍 global/workspace。"] },
  { key: "P2-02", priority: "P3", status: "未开始", title: "向量构建复现", children: 0,
    body: ["增量重建、损坏恢复、卡集指纹复现未验；按 P2-01 结论决定是否继续。"] },
  { key: "P3-06", priority: "暂缓", status: "暂缓", title: "平台矩阵与新宿主覆盖", children: 0,
    body: ["Linux/macOS 矩阵、额外分发环境、新宿主覆盖；出现发布阻断再单列。"] },
  { key: "P2-06", priority: "暂缓", status: "暂缓", title: "外部用户验证", children: 0,
    body: ["用户已明确当前不作为目标，等产品可发布后再启动。"] },
  { key: "P2-01", priority: "待定", status: "待裁决", title: "混合检索默认口径待裁决", children: 0,
    body: ["判定已出：不启用混合为默认、真实例不重建向量库；等用户确认采用口径，不写代码。"] },

  // ---------- 已完成编号的残留 ----------
  { key: "P3-02R", priority: "P0", status: "未完成", title: "残留：inject 与 recall 开场链合并", children: 0,
    body: ["两条开场链未合并；合成一个入口，保留现有预算与省略报告。"] },
  { key: "P0-04R", priority: "P0", status: "未完成", title: "残留：launcher CP_AGENT 与私有票据冲突", children: 0,
    body: ["launcher 默认 `CP_AGENT=unknown`，私有实例票据绑定具体 Agent 时被拒；宿主注入真实 agent id，或票据侧显式拒绝 unknown。"] },
  { key: "P1-02R", priority: "P2", status: "未完成", title: "残留：MCP review_candidates 对齐 CLI", children: 0,
    body: ["MCP 仍只有摘要，缺分组/排序/去重提示；与 `domains candidate list` 对齐。"] },
  { key: "OPS-01", priority: "运营", status: "未完成", title: "实例内容维护", children: 0,
    body: ["daily 停 5 天、镜像 13.8 天、1 张候选挂 14.8 天、6 个工作项超期。不属于 30 项设计编号，按需清理。"] },
];

function render(item) {
  const lines = [`# [待办] ${item.key} ${item.title}`, ""];
  lines.push(`编号：${item.key}`);
  if (item.parent) lines.push(`父项：${item.parent}`);
  lines.push(`优先级：${item.priority}`);
  lines.push(`状态：${item.status}`);
  if (item.children) lines.push(`子项：${item.children} 条`);
  lines.push(`来源：${SRC}`);
  lines.push("");
  for (const line of item.body) lines.push(line);
  return lines.join("\n");
}

const counts = { total: items.length, numbers: 0, children: 0, residues: 0 };
for (const item of items) {
  if (item.parent) counts.children += 1;
  else if (/^(P3-02R|P0-04R|P1-02R|OPS-01)$/.test(item.key)) counts.residues += 1;
  else counts.numbers += 1;
}

if (!APPLY) {
  console.log(JSON.stringify(counts, null, 2));
  for (const item of items) {
    const c = render(item);
    console.log(`\n--- ${item.key} (${Buffer.byteLength(c)}B) ---\n${c}`);
  }
  process.exit(0);
}

let written = 0, skipped = 0, failed = [];
for (const item of items) {
  const options = {
    content: render(item),
    primary_domain: "project",
    scope: "workspace",
    source_ref: `manual:cp-backlog-20261203:${item.key}`,
    explicit_user_confirmation: true,
    actor: "user",
  };
  try {
    const preview = previewDirectActivation(ROOT, options);
    const result = activateDirect(ROOT, { ...options, preview_hash: preview.preview_hash });
    if (result.idempotent) skipped += 1; else written += 1;
  } catch (error) {
    failed.push({ key: item.key, code: error.code, message: error.message });
  }
}
console.log(JSON.stringify({ ...counts, written, skipped, failed }, null, 2));