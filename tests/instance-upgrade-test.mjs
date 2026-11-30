#!/usr/bin/env node
/**
 * instance-upgrade-test.mjs — 引擎升级与回退（P0-06）
 *
 * 验证升级只替换引擎文件：计划、备份、应用、数据哈希不变、回退还原、
 * 回退删除本次新增文件且不删用户后来修改的文件。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, cpSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

const HERE = import.meta.dirname;
const SCRIPT = join(HERE, "..", "scripts", "instance-upgrade.mjs");
const TMP = mkdtempSync(join(tmpdir(), "cp-upgrade-"));
const INSTANCE = join(TMP, "instance");
const ENGINE = join(TMP, "engine");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
function sha(file) { return createHash("sha256").update(readFileSync(file)).digest("hex"); }
function run(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", timeout: 60000 });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: r.stdout + r.stderr };
}

mkdirSync(join(INSTANCE, "memories"), { recursive: true });
mkdirSync(join(INSTANCE, "domains", "project", "memories"), { recursive: true });
writeFileSync(join(INSTANCE, "memory-cli.js"), "// old engine\n");
writeFileSync(join(INSTANCE, "events.js"), "// old events\n");
writeFileSync(join(INSTANCE, "memories", "m1.md"), "user data\n");
writeFileSync(join(INSTANCE, "domains", "project", "memories", "e1.json"), JSON.stringify({ entity_id: "e1" }) + "\n");
const dataBefore = {
  memories: sha(join(INSTANCE, "memories", "m1.md")),
  domains: sha(join(INSTANCE, "domains", "project", "memories", "e1.json")),
};

mkdirSync(ENGINE, { recursive: true });
writeFileSync(join(ENGINE, "memory-cli.js"), "// new engine\n");
writeFileSync(join(ENGINE, "events.js"), "// new events\n");
writeFileSync(join(ENGINE, "inject.js"), "// new inject\n");
mkdirSync(join(ENGINE, "lib"), { recursive: true });
writeFileSync(join(ENGINE, "lib", "instance-auth.js"), "// new auth\n");

console.log("\n[1] 计划识别不同与缺失");
{
  const plan = run(["plan", "--root", INSTANCE, "--from", ENGINE]);
  ok("plan 成功", plan.status === 0 && plan.data && plan.data.total === 4, plan.out.slice(0, 200));
  ok("2 个不同", plan.data.different === 2, JSON.stringify(plan.data));
  ok("2 个缺失", plan.data.missing === 2, JSON.stringify(plan.data));
}

console.log("\n[2] 备份与应用：只换引擎，不动数据");
let backupDir = null;
{
  const backup = run(["backup", "--root", INSTANCE, "--from", ENGINE]);
  ok("backup 成功", backup.status === 0 && backup.data && backup.data.ok === true, backup.out.slice(0, 200));
  backupDir = backup.data && backup.data.backup;
  ok("清单存在", backupDir && existsSync(join(backupDir, "manifest.json")));
  ok("旧 memory-cli 已备份", backupDir && existsSync(join(backupDir, "files", "memory-cli.js")));

  const applied = run(["apply", "--root", INSTANCE, "--from", ENGINE, "--backup", backupDir]);
  ok("apply 成功", applied.status === 0 && applied.data && applied.data.ok === true, applied.out.slice(0, 200));
  ok("memory-cli 已更新", readFileSync(join(INSTANCE, "memory-cli.js"), "utf8").includes("new engine"));
  ok("新增 lib 已落盘", existsSync(join(INSTANCE, "lib", "instance-auth.js")));
  ok("memories 数据未变", sha(join(INSTANCE, "memories", "m1.md")) === dataBefore.memories);
  ok("domains 数据未变", sha(join(INSTANCE, "domains", "project", "memories", "e1.json")) === dataBefore.domains);
  const after = run(["plan", "--root", INSTANCE, "--from", ENGINE]);
  ok("应用后 4/4 一致", after.data.same === 4 && after.data.different === 0 && after.data.missing === 0, JSON.stringify(after.data));
}

console.log("\n[3] 回退还原，删除本次新增文件");
{
  const rolled = run(["rollback", "--root", INSTANCE, "--backup", backupDir]);
  ok("rollback 成功", rolled.status === 0 && rolled.data && rolled.data.ok === true, rolled.out.slice(0, 200));
  ok("memory-cli 已还原", readFileSync(join(INSTANCE, "memory-cli.js"), "utf8").includes("old engine"));
  ok("本次新增文件已删除", !existsSync(join(INSTANCE, "lib", "instance-auth.js")));
  ok("memories 数据仍未变", sha(join(INSTANCE, "memories", "m1.md")) === dataBefore.memories);
  ok("domains 数据仍未变", sha(join(INSTANCE, "domains", "project", "memories", "e1.json")) === dataBefore.domains);
  const plan = run(["plan", "--root", INSTANCE, "--from", ENGINE]);
  ok("回退后回到 2 不同 2 缺失", plan.data.different === 2 && plan.data.missing === 2, JSON.stringify(plan.data));
}

console.log("\n[4] 回退不删用户后来修改的新增文件");
{
  const backup2 = run(["backup", "--root", INSTANCE, "--from", ENGINE]);
  const dir2 = backup2.data.backup;
  run(["apply", "--root", INSTANCE, "--from", ENGINE, "--backup", dir2]);
  writeFileSync(join(INSTANCE, "lib", "instance-auth.js"), "// user changed after upgrade\n");
  const rolled = run(["rollback", "--root", INSTANCE, "--backup", dir2]);
  ok("回退成功", rolled.status === 0, rolled.out.slice(0, 200));
  ok("用户修改过的新增文件保留", existsSync(join(INSTANCE, "lib", "instance-auth.js")));
  ok("内容仍是用户修改版", readFileSync(join(INSTANCE, "lib", "instance-auth.js"), "utf8").includes("user changed"));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const failure of failures) console.log("  - " + failure);
  process.exitCode = 1;
}
