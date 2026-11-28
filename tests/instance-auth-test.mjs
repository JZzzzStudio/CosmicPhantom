#!/usr/bin/env node
/**
 * instance-auth-test.mjs — 私有实例写入授权（P0-04）
 *
 * 公开实例零影响；私有实例无票据、换 Agent、换机器、过期均拒绝写入且不落文件；
 * 读路径不经过授权门。auth login 走在线核验（测试用假 gh），失败不签票据。
 *
 * 用临时目录，不碰真实例。命令：node tests/instance-auth-test.mjs
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const HERE = import.meta.dirname;
const ENGINE = join(HERE, "..", "memory-cli.js");
const auth = await import(pathToFileURL(join(HERE, "..", "lib", "instance-auth.js")).href);
const TMP = mkdtempSync(join(tmpdir(), "cp-instance-auth-"));
const REPO = "JZzzzStudio/cosmic-phantom";
const OWNER = "312397815";

let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
function freshInstance() {
  const dir = mkdtempSync(join(TMP, "inst-"));
  mkdirSync(join(dir, "memories"), { recursive: true });
  mkdirSync(join(dir, "candidates"), { recursive: true });
  return dir;
}
function candidateCount(dir) {
  const base = join(dir, "candidates");
  if (!existsSync(base)) return 0;
  return readdirSync(base, { recursive: true }).filter((f) => String(f).endsWith(".json")).length;
}
function run(root, args, { agent = "codex", env = {} } = {}) {
  const r = spawnSync(process.execPath, ["--experimental-sqlite", ENGINE, ...args, "--root", root], {
    encoding: "utf8", timeout: 60000, windowsHide: true,
    env: { ...process.env, CP_AGENT: agent, ...env },
  });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: (r.stdout || "") + (r.stderr || "") };
}
function createCandidate(root, text, agent = "codex") {
  return run(root, ["domains", "candidate", "create", "--content", text, "--scope", "global", "--source-ref", "test:" + text, "--user-confirmed", "--actor", "synthetic"], { agent });
}
function writeGrant(root, { agent = "codex", expiresIn = 3600, machine = auth.machineId(), repo = REPO } = {}) {
  mkdirSync(join(root, ".cp"), { recursive: true });
  const now = new Date();
  writeFileSync(join(root, ".cp", "auth-grant.json"), JSON.stringify({
    version: 1, kind: "instance-write", repo,
    github_user: { id: Number(OWNER), login: "JZzzzStudio" },
    permissions: { push: true, admin: true },
    machine, agent, verified_at: now.toISOString(),
    expires_at: new Date(now.getTime() + expiresIn * 1000).toISOString(),
    nonce: "test",
  }, null, 2) + "\n");
}

console.log("\n[1] 公开实例不受影响");
{
  const inst = freshInstance();
  const w = createCandidate(inst, "public-ok");
  ok("公开实例写候选成功", w.status === 0 && w.data && w.data.ok === true, w.out.slice(0, 160));
  const s = run(inst, ["auth", "status"]);
  ok("公开实例 auth status 报 private:false", s.status === 0 && s.data && s.data.private === false, s.out.slice(0, 160));
}

console.log("\n[2] 私有实例：无票据拒绝写入，读路径可用");
let inst = freshInstance();
auth.writePolicy(inst, { repo: REPO, owner: OWNER });
{
  const before = candidateCount(inst);
  const w = createCandidate(inst, "denied-no-grant");
  const after = candidateCount(inst);
  ok("无票据写候选被拒", w.status === 2 && w.data && w.data.code === "AUTH_REQUIRED", w.out.slice(0, 200));
  ok("拒绝后没有落文件", before === after, "before=" + before + " after=" + after);
  const r = run(inst, ["domains", "search", "anything", "--cross-domain"]);
  ok("无票据仍可读", r.status === 0 && r.data && r.data.ok !== false, r.out.slice(0, 160));
}

console.log("\n[3] 有效票据：本机本 Agent 可写");
{
  writeGrant(inst);
  const w = createCandidate(inst, "granted-write");
  ok("有效票据写候选成功", w.status === 0 && w.data && w.data.ok === true, w.out.slice(0, 200));
  const s = run(inst, ["auth", "status"]);
  ok("auth status 报 ok", s.status === 0 && s.data && s.data.ok === true, s.out.slice(0, 200));
}

console.log("\n[4] 换 Agent / 换机器 / 过期均拒绝");
{
  const other = freshInstance();
  auth.writePolicy(other, { repo: REPO, owner: OWNER });
  writeGrant(other, { agent: "codex" });
  const w = createCandidate(other, "agent-mismatch", "claude");
  ok("换 Agent 被拒", w.status === 2 && w.data && w.data.code === "AUTH_AGENT_MISMATCH", w.out.slice(0, 200));
}
{
  const other = freshInstance();
  auth.writePolicy(other, { repo: REPO, owner: OWNER });
  writeGrant(other, { machine: "another-machine" });
  const w = createCandidate(other, "machine-mismatch");
  ok("换机器被拒", w.status === 2 && w.data && w.data.code === "AUTH_MACHINE_MISMATCH", w.out.slice(0, 200));
}
{
  const other = freshInstance();
  auth.writePolicy(other, { repo: REPO, owner: OWNER });
  writeGrant(other, { expiresIn: -60 });
  const w = createCandidate(other, "expired");
  ok("过期被拒", w.status === 2 && w.data && w.data.code === "AUTH_EXPIRED", w.out.slice(0, 200));
}

console.log("\n[5] 损坏的私有标记 fail-closed");
{
  const other = freshInstance();
  mkdirSync(join(other, ".cp"), { recursive: true });
  writeFileSync(join(other, ".cp", "private.json"), "{not json");
  const w = createCandidate(other, "broken-policy");
  ok("损坏标记拒绝写入", w.status === 2 && w.data && w.data.code === "PRIVATE_POLICY_INVALID", w.out.slice(0, 200));
}

console.log("\n[6] auth login 在线核验（假 gh）");
const fakeGh = join(TMP, "fake-gh.mjs");
writeFileSync(fakeGh, [
  'const mode = process.env.FAKE_GH_MODE || "ok";',
  'const sub = process.argv[3] || "";',
  'function out(v) { process.stdout.write(JSON.stringify(v)); }',
  'if (sub === "user") { out({ id: mode === "other-user" ? 999 : 312397815, login: mode === "other-user" ? "someone" : "JZzzzStudio" }); }',
  'else if (sub.startsWith("repos/")) { out({ id: 1, private: mode !== "public", permissions: { push: mode !== "no-push", admin: true } }); }',
  'else { process.stderr.write("unexpected gh args: " + process.argv.slice(2).join(" ")); process.exit(1); }',
  "",
].join("\n"));
{
  const other = freshInstance();
  const login = run(other, ["auth", "login", "--repo", REPO, "--owner", OWNER, "--hours", "1"], { env: { CP_GH_BIN: fakeGh } });
  ok("假 gh 有权限时签发成功", login.status === 0 && login.data && login.data.ok === true, login.out.slice(0, 240));
  ok("票据与私有标记都已落盘", existsSync(join(other, ".cp", "auth-grant.json")) && existsSync(join(other, ".cp", "private.json")));
  const w = createCandidate(other, "after-login");
  ok("登录后立即可写", w.status === 0 && w.data && w.data.ok === true, w.out.slice(0, 200));

  const denied = freshInstance();
  const noPush = run(denied, ["auth", "login", "--repo", REPO, "--owner", OWNER], { env: { CP_GH_BIN: fakeGh, FAKE_GH_MODE: "no-push" } });
  ok("无推送权限拒绝签发", noPush.status === 2 && noPush.data && noPush.data.code === "NO_PUSH_PERMISSION", noPush.out.slice(0, 200));
  ok("拒绝后没有票据", !existsSync(join(denied, ".cp", "auth-grant.json")));

  const wrongOwner = freshInstance();
  const ownerFail = run(wrongOwner, ["auth", "login", "--repo", REPO, "--owner", OWNER], { env: { CP_GH_BIN: fakeGh, FAKE_GH_MODE: "other-user" } });
  ok("所有者不匹配拒绝签发", ownerFail.status === 2 && ownerFail.data && ownerFail.data.code === "OWNER_MISMATCH", ownerFail.out.slice(0, 200));

  const publicRepo = freshInstance();
  const repoFail = run(publicRepo, ["auth", "login", "--repo", REPO, "--owner", OWNER], { env: { CP_GH_BIN: fakeGh, FAKE_GH_MODE: "public" } });
  ok("公开仓拒绝签发", repoFail.status === 2 && repoFail.data && repoFail.data.code === "REPO_NOT_PRIVATE", repoFail.out.slice(0, 200));
}

console.log("\n[7] auth logout 撤销后写被拒");
{
  const other = freshInstance();
  auth.writePolicy(other, { repo: REPO, owner: OWNER });
  writeGrant(other);
  ok("撤销前可写", createCandidate(other, "before-logout").status === 0);
  const out = run(other, ["auth", "logout"]);
  ok("logout 返回 ok", out.status === 0 && out.data && out.data.cleared === true, out.out.slice(0, 160));
  const w = createCandidate(other, "after-logout");
  ok("撤销后写被拒", w.status === 2 && w.data && w.data.code === "AUTH_REQUIRED", w.out.slice(0, 200));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) {
  for (const f of failures) console.log("  - " + f);
  process.exitCode = 1;
}
