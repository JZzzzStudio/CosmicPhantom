#!/usr/bin/env node
/**
 * cp-sync-auth-test.mjs — 私有实例同步前重验（P0-04）
 *
 * 私有实例 + 无推送权限的 GitHub 身份：data push 必须在镜像和推送之前停止，
 * 退出码 4，目标数据目录不被创建。公开实例的旧行为由其他测试覆盖。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const HERE = import.meta.dirname;
const SYNC = join(HERE, "..", "cp-sync.cjs");
const TMP = mkdtempSync(join(tmpdir(), "cp-sync-auth-"));
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}

const instance = join(TMP, "instance");
const dataDir = join(TMP, "data");
mkdirSync(join(instance, ".cp"), { recursive: true });
mkdirSync(join(instance, "memories"), { recursive: true });
writeFileSync(join(instance, ".cp", "private.json"), JSON.stringify({
  version: 1, private: true, repo: "JZzzzStudio/cosmic-phantom", owner: "312397815",
}, null, 2) + "\n");

const fakeGh = join(TMP, "fake-gh.mjs");
writeFileSync(fakeGh, [
  'const mode = process.env.FAKE_GH_MODE || "ok";',
  'const sub = process.argv[3] || "";',
  'function out(v) { process.stdout.write(JSON.stringify(v)); }',
  'if (sub === "user") { out({ id: 312397815, login: "JZzzzStudio" }); }',
  'else if (sub.startsWith("repos/")) { out({ id: 1, private: true, permissions: { push: mode !== "no-push", admin: true } }); }',
  'else { process.stderr.write("unexpected gh args"); process.exit(1); }',
  "",
].join("\n"));

console.log("\n[1] 私有实例同步前重验失败：不镜像、不推送");
{
  const r = spawnSync(process.execPath, [SYNC, "data", "push"], {
    encoding: "utf8", timeout: 60000, windowsHide: true,
    env: { ...process.env, CP_INSTANCE: instance, CP_DATA_DIR: dataDir, CP_GH_BIN: fakeGh, FAKE_GH_MODE: "no-push", CP_AGENT: "codex" },
  });
  ok("退出码为 4", r.status === 4, "status=" + r.status);
  ok("错误说明授权核验失败", /授权核验失败/.test(String(r.stderr || "")), String(r.stderr || "").slice(0, 200));
  ok("没有创建目标数据目录", !existsSync(dataDir));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const f of failures) console.log("  - " + f);
  process.exitCode = 1;
}
