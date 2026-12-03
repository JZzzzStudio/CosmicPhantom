#!/usr/bin/env node
/**
 * docs-consistency-test.mjs — public documentation boundary (P0-05)
 *
 * Checks the claims a new user is asked to trust: both READMEs point at the same
 * repository and offline demo, both state the private-instance boundary and
 * current limitations, and every relative documentation link resolves.
 */
import { readFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const files = {
  zh: join(ROOT, "README.md"),
  en: join(ROOT, "README.en.md"),
  product: join(ROOT, "docs", "PRODUCT-DESIGN.md"),
  first: join(ROOT, "docs", "FIRST-MEMORY.md"),
};
const text = Object.fromEntries(Object.entries(files).map(([key, file]) => [key, readFileSync(file, "utf8")]));

let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}

console.log("\n[1] 快速开始指向同一仓库和离线演示");
ok("中文 clone 地址为小写仓库名", text.zh.includes("https://github.com/JZzzzStudio/cosmic-phantom.git"));
ok("英文 clone 地址为小写仓库名", text.en.includes("https://github.com/JZzzzStudio/cosmic-phantom.git"));
ok("中文快速开始运行离线演示", text.zh.includes("npm run demo:memory"));
ok("英文快速开始运行离线演示", text.en.includes("npm run demo:memory"));
ok("首条记忆指南运行离线演示", text.first.includes("npm run demo:memory"));

console.log("\n[2] 私有实例边界在中英 README 与产品说明中一致");
for (const [key, label] of [["zh", "中文"], ["en", "英文"]]) {
  ok(label + " README 有私有实例段", key === "zh" ? /隐私与私有实例/.test(text.zh) : /Private instances/.test(text.en));
  ok(label + " README 给出 .cp/private.json", text[key].includes(".cp/private.json"));
  ok(label + " README 给出 auth login", text[key].includes("auth login"));
  ok(label + " README 说明默认关闭", key === "zh" ? /默认不启用私有标记/.test(text.zh) : /off by default/.test(text.en));
}
ok("产品说明记录私有实例授权", text.product.includes(".cp/private.json") && /private instance/i.test(text.product));

console.log("\n[3] 已实现边界在中英 README 中都有声明");
ok("中文有当前限制段", text.zh.includes("## ⚠️ 当前限制"));
ok("英文有当前限制段", text.en.includes("## Current limitations"));
ok("中文声明迁移不等于逐卡复核", text.zh.includes("不等于逐卡正文复核"));
ok("英文声明迁移不等于逐卡复核", /not a line-by-line review/.test(text.en));
ok("中文不再宣称已删的派生导航", !/关系图和主题树|links\.json/.test(text.zh));
ok("英文不再宣称已删的派生导航", !/relationship graph|topic tree|links\.json/i.test(text.en));

console.log("\n[4] 相对文档链接可解析");
const localLinks = [];
for (const [key, file] of Object.entries(files)) {
  for (const match of text[key].matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const link = match[1];
    if (/^(https?:|#|mailto:)/i.test(link)) continue;
    const target = resolve(dirname(file), link.split("#")[0]);
    localLinks.push({ key, link, target });
  }
}
for (const item of localLinks) {
  ok(item.key + " 链接存在: " + item.link, existsSync(item.target));
}

console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const failure of failures) console.log("  - " + failure);
  process.exitCode = 1;
}
