// correction-sandbox-test.mjs — 纠错链路实测：旧版本停止、新版本可检索、二次纠错、幂等。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  activateDirect, previewDirectActivation, previewCorrection, correctMemory, createCandidate, searchMemories,
} from "../memory-domains.js";
import { writePublicState } from "./fixtures/public-fixtures.cjs";

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`[PASS] ${name}`); }
  catch (error) { failed += 1; console.error(`[FAIL] ${name}: ${error.message}`); }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cp-correct-"));
const base = {
  primary_domain: "project", scope: "workspace", source_ref: "manual:correction-sandbox",
  explicit_user_confirmation: true, actor: "user",
};
const created = activateDirect(root, {
  ...base, content: "项目包管理器使用 pnpm 安装依赖",
  preview_hash: previewDirectActivation(root, { ...base, content: "项目包管理器使用 pnpm 安装依赖" }).preview_hash,
});
const memoryId = created.memory.memory_id;

check("沙箱实体已建立", () => assert.ok(memoryId && created.ok));

const nextContent = "项目包管理器改用 npm 安装依赖";
const corrected = correctMemory(root, {
  memory_id: memoryId, content: nextContent,
  preview_hash: previewCorrection(root, { memory_id: memoryId, content: nextContent }).preview_hash,
  explicit_user_confirmation: true, actor: "user",
});

check("纠错写入成功", () => assert.equal(corrected.ok, true, JSON.stringify(corrected.verification)));
check("旧版本已标记 superseded", () => assert.equal(corrected.old.state, "superseded"));
check("新版本是 active", () => assert.equal(corrected.memory.state, "active"));
check("自动验证：旧版本停止召回", () => assert.equal(corrected.verification.old_version_stopped, true));
check("自动验证：新版本可召回", () => assert.equal(corrected.verification.new_version_retrievable, true));

check("检索旧命题不再命中", () => {
  const probe = searchMemories(root, { domain: "project", scope: "workspace", query: "pnpm 安装依赖" });
  assert.ok(!probe.results.some((item) => item.memory_id === corrected.old.memory_id), JSON.stringify(probe.results.map((item) => item.memory_id)));
});
check("检索新命题可以命中", () => {
  const probe = searchMemories(root, { domain: "project", scope: "workspace", query: "npm 安装依赖" });
  assert.ok(probe.results.some((item) => item.memory_id === corrected.memory.memory_id));
});

// 二次纠错：链式 supersede
const third = "项目包管理器改用 bun 安装依赖";
const second = correctMemory(root, {
  memory_id: corrected.memory.memory_id, content: third,
  preview_hash: previewCorrection(root, { memory_id: corrected.memory.memory_id, content: third }).preview_hash,
  explicit_user_confirmation: true, actor: "user",
});
check("二次纠错成功且验证通过", () => assert.equal(second.ok, true, JSON.stringify(second.verification)));
check("二次纠错链：上一版被 superseded", () => assert.equal(second.old.state, "superseded"));

// 幂等：同内容再纠
const same = correctMemory(root, {
  memory_id: second.memory.memory_id, content: third,
  preview_hash: previewCorrection(root, { memory_id: second.memory.memory_id, content: third }).preview_hash,
  explicit_user_confirmation: true, actor: "user",
});
check("同内容纠错幂等返回 unchanged", () => assert.equal(same.write_state, "unchanged"));

check("缺少 preview_hash 被拒绝", () => {
  assert.throws(() => correctMemory(root, {
    memory_id: second.memory.memory_id, content: "再改一次",
    explicit_user_confirmation: true, actor: "user",
  }), /PREVIEW_HASH_REQUIRED|预览/);
});

check("缺少用户确认被拒绝", () => {
  assert.throws(() => correctMemory(root, {
    memory_id: second.memory.memory_id, content: "再改一次",
    preview_hash: "0".repeat(64), actor: "user",
  }), /USER_AUTHORIZATION|确认/);
});

check("默认召回超预算时保留回复规则和纠正后的记忆", () => {
  const policy = { opening: "回复方式按测试规则执行。", rules: Array.from({ length: 12 }, (_, i) => `测试规则 ${i + 1}：${"合成约束".repeat(13)}`) };
  fs.writeFileSync(path.join(root, "reply-policy.json"), JSON.stringify(policy));
  writePublicState(root, { nextActions: Array.from({ length: 6 }, (_, i) => `测试待办 ${i + 1}：${"当前状态占位".repeat(28)}`) });
  fs.mkdirSync(path.join(root, ".context"), { recursive: true });
  fs.writeFileSync(path.join(root, ".context", "CONTEXT.md"), Array.from({ length: 12 }, (_, i) => `- 术语：测试术语 ${i + 1} ${"术语占位".repeat(6)}`).join("\n"));
  const pending = createCandidate(root, { ...base, source_ref: "manual:recall-pending", content: "项目包管理器候选占位，等待用户确认" }).candidate;
  const cli = process.argv[2] || path.join(import.meta.dirname, "..", "memory-cli.js");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:CP_|NODE_OPTIONS$|NODE_PATH$)/i.test(key)));
  const result = spawnSync(process.execPath, ["--experimental-sqlite", cli, "recall", "项目包管理器", "--bm25-only", "--root", root], {
    cwd: root, env: { ...env, CP_FAILOPEN_DISABLE: "1" }, encoding: "utf8", timeout: 30000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.ok(out.recall.includes(`- ${second.memory.memory_id}: ${third}`), "默认召回遗漏已确认的新版本");
  for (const old of [created.memory, corrected.memory, pending]) {
    assert.ok(!out.recall.includes(old.content), "旧版本或待审候选进入了召回");
  }
  assert.ok(policy.rules.every(rule => out.recall.includes(rule)), "回复规则被截断");
  assert.equal(out.budget, 3000);
  assert.equal(out.bytes, Buffer.byteLength(out.recall));
  assert.ok(out.bytes <= out.budget);
  assert.equal(out.truncated, true);
  assert.ok(out.omitted?.includes("术语摘要"), "未说明省略的内容");
});

fs.rmSync(root, { recursive: true, force: true });

if (failed) { console.error(`correction-sandbox-test: ${passed} 通过 / ${failed} 失败`); process.exit(1); }
console.log(`correction-sandbox-test: ${passed}/${passed} 通过`);