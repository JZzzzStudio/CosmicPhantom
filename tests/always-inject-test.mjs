#!/usr/bin/env node
// always-inject-test.mjs — 固定注入按域全选 + 显式降级（2026-12-09，F-A/F-D 修复）
// 隔离副本：temp root 复制真实 preference 域数据；故障注入（超预算/缺域/极小预算）必须显式声明，不静默截断。
// 历史锚点：055（emoji 排版）与穷尽考虑卡曾是"在册却召不回/ never 进场"的故障锚点；
//   2026-12-09 偏好合并归档后，16 张碎片独有规则并入权威版六节、碎片归档，偏好域只剩权威版 1 张活跃。
//   故本测试改为断言"权威版活跃版进场且含合并后的 emoji/穷尽考虑规则"，版本号动态取（不硬编码 v1/v2）。
import { mkdtempSync, cpSync, rmSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadAlwaysInject } from "../lib/always-inject.js";
import { loadInjectConfig } from "../inject-config.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const AUTH_ENTITY = "direct-46465d692150e47f8e7991a8";     // 12-03 权威版（合并后承载全部偏好规则）

let pass = 0, fail = 0;
const ok = (n, c, d) => { c ? (pass++, console.log("  ✓ " + n)) : (fail++, console.log("  ✗ " + n + (d ? " — " + d : ""))); };

const root = mkdtempSync(join(tmpdir(), "cp-always-"));
cpSync(join(REPO, "domains", "preference"), join(root, "domains", "preference"), { recursive: true });

function activeHits() {
  const dir = join(root, "domains", "preference", "memories");
  const hits = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    let e; try { e = JSON.parse(readFileSync(join(dir, f), "utf8")); } catch { continue; }
    for (const v of e.versions || []) if (v.state === "active") hits.push({ id: v.memory_id, entity: e });
  }
  return hits;
}
const hits = activeHits();
const activeIds = hits.map((h) => h.id);
const authEntity = JSON.parse(readFileSync(join(root, "domains", "preference", "memories", AUTH_ENTITY + ".json"), "utf8"));
const AUTH_ID = authEntity.versions.find((v) => v.memory_id === authEntity.current_memory_id && v.state === "active")?.memory_id;
const authoritySorted = [...hits].sort((a, b) =>
  String(b.entity.updated_at || "").localeCompare(String(a.entity.updated_at || ""))
  || String(a.entity.entity_id).localeCompare(String(b.entity.entity_id))).map((h) => h.id);
const domainCfg = { alwaysInject: [{ domain: "preference", select: "all-active" }], alwaysInjectBytes: 9000 };

try {
  ok("合并后偏好域只剩权威版 1 张活跃", activeIds.length === 1 && activeIds[0] === AUTH_ID, `active ${activeIds.length} / AUTH_ID ${AUTH_ID}`);

  // 回退兼容：旧字符串白名单行为不变
  let r = loadAlwaysInject(root, { alwaysInject: [AUTH_ID], alwaysInjectBytes: 6000 });
  ok("旧配置（单 ID 白名单）行为不变", r.rendered.length === 1 && r.rendered[0] === AUTH_ID && r.dropped.length === 0, JSON.stringify(r.rendered));

  // 域全选：活跃偏好全部进场（F-A 修复核心）
  r = loadAlwaysInject(root, domainCfg);
  ok("域全选 = 全部活跃偏好（同集）", r.rendered.length === activeIds.length && activeIds.every((id) => r.rendered.includes(id)), `rendered ${r.rendered.length} / active ${activeIds.length}`);
  const blockText = r.blocks[0]?.text || "";
  ok("权威版含 emoji 锚点规则（055 合并后仍在场）", blockText.includes("📌✅⚠️🔧🎯📋") && blockText.includes("分区留白"));
  ok("权威版含穷尽考虑规则（合并后仍在场）", blockText.includes("穷尽考虑") && blockText.includes("横向对比删减"));
  ok("权威版含六节", ["一、先复述", "二、异议", "三、语言", "四、排版", "五、落盘", "六、产物命名"].every((s) => blockText.includes(s)));
  ok("预算内无丢弃", r.dropped.length === 0 && r.bytes <= 9000, `bytes ${r.bytes}`);
  ok("顺序与权威树一致（updated_at 降序）", JSON.stringify(r.rendered) === JSON.stringify(authoritySorted), JSON.stringify(r.rendered.slice(0, 3)));

  // 字符串 + 域对象混用：按 memory_id 去重
  r = loadAlwaysInject(root, { alwaysInject: [AUTH_ID, { domain: "preference", select: "all-active" }], alwaysInjectBytes: 9000 });
  ok("混用去重（权威版只出现一次）", r.rendered.filter((id) => id === AUTH_ID).length === 1 && r.rendered.length === activeIds.length);

  // config 加载层：域对象必须存活，无效条目显式报错（第二处静默降级点）
  writeFileSync(join(root, "inject.config.json"), JSON.stringify({ alwaysInject: [AUTH_ID, { domain: "preference", select: "all-active" }, 42], alwaysInjectBytes: 9000 }));
  const cfg = loadInjectConfig(root);
  ok("config 加载保留域对象", cfg.alwaysInject.some((e) => typeof e === "object" && e.domain === "preference" && e.select === "all-active"), JSON.stringify(cfg.alwaysInject));
  ok("config 无效条目显式进 errors", cfg.errors.some((e) => e.includes("42")), JSON.stringify(cfg.errors));
  ok("config 端到端：加载结果直接喂注入", loadAlwaysInject(root, cfg).rendered.length === activeIds.length);

  // 故障注入 1：超预算 → 整卡尾部丢弃 + 显式清单，无半卡
  r = loadAlwaysInject(root, { ...domainCfg, alwaysInjectBytes: 2000 });
  const text = r.blocks[0]?.text || "";
  const openCount = (text.match(/<memory /g) || []).length;
  const closeCount = (text.match(/<\/memory>/g) || []).length;
  ok("超预算：有丢弃且显式列出 memory_id", r.dropped.length > 0 && r.dropped.every((id) => text.includes(id)) && text.includes("未注入"), JSON.stringify(r.dropped));
  ok("超预算：整卡丢弃，无静默半卡截断", openCount === closeCount && openCount === r.rendered.length, `open ${openCount} / close ${closeCount} / rendered ${r.rendered.length}`);
  ok("超预算：字节不超限", r.bytes <= 2000, `bytes ${r.bytes}`);
  ok("超预算：rendered + dropped = 全集", r.rendered.length + r.dropped.length === activeIds.length && r.rendered.every((id) => !r.dropped.includes(id)));

  // 故障注入 2：极小预算 → 不抛错，降级仍显式
  r = loadAlwaysInject(root, { ...domainCfg, alwaysInjectBytes: 50 });
  ok("极小预算：fail-open 且降级可见", !r.blocks.length || /未注入|截断/.test(r.blocks[0].text), JSON.stringify(r.dropped));

  // 故障注入 3：缺域目录 → 显式报错，不抛错
  const emptyRoot = mkdtempSync(join(tmpdir(), "cp-always-empty-"));
  try {
    r = loadAlwaysInject(emptyRoot, domainCfg);
    ok("缺域目录：errors 显式 + 空块不抛错", r.blocks.length === 0 && r.errors.some((e) => e.includes("域目录不存在")), JSON.stringify(r.errors));
    r = loadAlwaysInject(root, { alwaysInject: [AUTH_ID, { domain: "project", select: "all-active" }], alwaysInjectBytes: 9000 });
    ok("混合配置缺域：字符串 ID 仍注入，缺域显式报", r.rendered.includes(AUTH_ID) && r.errors.some((e) => e.includes("project")), JSON.stringify(r.errors));
  } finally { rmSync(emptyRoot, { recursive: true, force: true }); }

  // 边界：空配置 / 非法条目 / 缺失 ID
  r = loadAlwaysInject(root, {});
  ok("空配置 → 空块", r.blocks.length === 0 && r.bytes === 0);
  r = loadAlwaysInject(root, { alwaysInject: [123, null, { domain: "bogus" }, { domain: "preference", select: "weird" }] });
  ok("非法条目全部过滤 → 空块", r.blocks.length === 0);
  r = loadAlwaysInject(root, { alwaysInject: ["nonexistent-id"] });
  ok("缺失 ID 进 missing，不伪装成功", r.missing.includes("nonexistent-id") && r.blocks.length === 0);
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\n${pass} passed / ${fail} failed`);
if (fail) process.exit(1);