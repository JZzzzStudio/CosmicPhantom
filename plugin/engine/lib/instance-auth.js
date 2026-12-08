// lib/instance-auth.js
// Private-instance write authorization for Cosmic Phantom.
//
// A public CP checkout stays behaviour-compatible: without .cp/private.json the
// engine never asks for GitHub identity. A private instance opts in with
// .cp/private.json, and write commands then require a local grant issued after a
// live GitHub check. Grants are bound to machine, agent and an expiry window so
// the engine can keep working offline inside one verified session, while a
// different Agent, a different machine, an expired grant or any sync attempt
// must re-verify.
//
// Threat model: this gate stops an unauthenticated Agent from writing to a
// private memory instance. It is not a defence against the local OS user, who
// can edit the grant file. The real boundary is GitHub repository permission
// plus the user's own machine account.
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { spawnSync } from "node:child_process";

export const GRANT_VERSION = 1;
export const DEFAULT_TTL_HOURS = 12;
export const MAX_TTL_HOURS = 24 * 7;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function policyFile(root) { return join(root, ".cp", "private.json"); }
export function grantFile(root) { return join(root, ".cp", "auth-grant.json"); }

export function normalizeAgent(value) {
  const text = String(value == null ? "" : value).trim().toLowerCase();
  return text ? text.slice(0, 64) : "unknown";
}

export function resolveAgent(value, args = []) {
  if (value) return normalizeAgent(value);
  const i = args.indexOf("--agent");
  if (i >= 0 && args[i + 1]) return normalizeAgent(args[i + 1]);
  return normalizeAgent(process.env.CP_AGENT || "unknown");
}

export function machineId() {
  return createHash("sha256").update([hostname(), process.platform, process.arch].join("\0")).digest("hex").slice(0, 16);
}

function atomicWrite(file, text) {
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = file + ".tmp-" + randomBytes(4).toString("hex");
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, file);
}

export function readPolicy(root) {
  const file = policyFile(root);
  if (!existsSync(file)) return { private: false, file };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!raw || raw.private !== true) return { private: false, file };
    return {
      private: true,
      file,
      repo: String(raw.repo || ""),
      owner: raw.owner == null ? null : String(raw.owner),
      requirePrivateRepo: raw.requirePrivateRepo !== false,
    };
  } catch (error) {
    // A damaged marker must not silently turn the instance public.
    return { private: true, file, error: "私有实例标记无法解析: " + String(error.message || error), repo: "", owner: null, requirePrivateRepo: true };
  }
}

export function writePolicy(root, { repo, owner, requirePrivateRepo = true }) {
  if (!REPO_RE.test(String(repo || ""))) throw new Error("repo 必须是 owner/name");
  atomicWrite(policyFile(root), JSON.stringify({ version: 1, private: true, repo: String(repo), owner: owner == null ? null : String(owner), requirePrivateRepo: requirePrivateRepo !== false }, null, 2) + "\n");
  return readPolicy(root);
}

export function readGrant(root) {
  const file = grantFile(root);
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return { corrupt: true }; }
}

export function clearGrant(root) {
  rmSync(grantFile(root), { force: true });
}

function agentRequired() {
  return {
    ok: false,
    code: "AUTH_AGENT_REQUIRED",
    error: "私有实例需要当前宿主提供具体的 Agent 标识",
    hint: "将 CP_AGENT 设为当前宿主的标识，并用同一标识运行 memory-cli.js auth login --agent <id>",
  };
}

export function verifyGrant(root, { agent = "unknown", now = new Date(), policy = readPolicy(root) } = {}) {
  if (!policy.private) return { ok: true, private: false };
  if (policy.error) return { ok: false, code: "PRIVATE_POLICY_INVALID", error: policy.error, policy: policy.file };
  const currentAgent = normalizeAgent(agent);
  if (currentAgent === "unknown") return agentRequired();
  const grant = readGrant(root);
  if (!grant) return { ok: false, code: "AUTH_REQUIRED", error: "私有实例没有本会话授权票据", hint: "运行 memory-cli.js auth login --agent <id>（需要已登录的 gh）" };
  if (grant.corrupt) return { ok: false, code: "AUTH_GRANT_INVALID", error: "授权票据无法解析", hint: "重新运行 auth login" };
  if (grant.version !== GRANT_VERSION) return { ok: false, code: "AUTH_GRANT_VERSION", error: "授权票据版本不受支持" };
  if (grant.machine !== machineId()) return { ok: false, code: "AUTH_MACHINE_MISMATCH", error: "授权票据属于另一台机器，需要重验" };
  if (normalizeAgent(grant.agent) !== currentAgent) return { ok: false, code: "AUTH_AGENT_MISMATCH", error: "授权票据属于另一个 Agent 会话（票据 " + normalizeAgent(grant.agent) + "，当前 " + currentAgent + "），需要重验" };
  if (policy.repo && grant.repo !== policy.repo) return { ok: false, code: "AUTH_REPO_MISMATCH", error: "授权票据的仓库与实例标记不一致" };
  const expires = Date.parse(String(grant.expires_at || ""));
  if (!Number.isFinite(expires)) return { ok: false, code: "AUTH_GRANT_INVALID", error: "授权票据缺少有效到期时间" };
  if (expires <= now.getTime()) return { ok: false, code: "AUTH_EXPIRED", error: "授权票据已过期，需要重新核验", expires_at: grant.expires_at };
  if (!grant.permissions || grant.permissions.push !== true) return { ok: false, code: "AUTH_NO_PUSH", error: "授权记录没有仓库推送权限" };
  return { ok: true, private: true, grant, expires_at: grant.expires_at };
}

export function requireWriteGrant(root, options = {}) {
  const policy = readPolicy(root);
  if (!policy.private) return { ok: true, private: false };
  return verifyGrant(root, { ...options, policy });
}

function ghJson(ghBin, args, timeout) {
  // A .js/.mjs/.cjs executable is run through Node so tests and wrappers do not
  // need a platform-specific shim.
  const asNodeScript = /\.(c|m)?js$/i.test(String(ghBin));
  const r = asNodeScript
    ? spawnSync(process.execPath, [ghBin, ...args], { encoding: "utf8", timeout, windowsHide: true })
    : spawnSync(ghBin, args, { encoding: "utf8", timeout, windowsHide: true });
  if (r.error) return { ok: false, code: "GH_UNAVAILABLE", error: "无法运行 gh: " + String(r.error.message || r.error) };
  if (r.status !== 0) {
    const line = String(r.stderr || "").trim().split("\n").find(Boolean) || "gh 退出码 " + r.status;
    return { ok: false, code: "GH_FAILED", error: line.slice(0, 240) };
  }
  try { return { ok: true, data: JSON.parse(r.stdout) }; }
  catch { return { ok: false, code: "GH_BAD_OUTPUT", error: "gh 输出不是 JSON" }; }
}

export function verifyGitHub({ repo, owner = null, ghBin = process.env.CP_GH_BIN || "gh", timeout = 20000, requirePrivateRepo = true, runner = null } = {}) {
  const call = typeof runner === "function" ? runner : (args) => ghJson(ghBin, args, timeout);
  const target = String(repo || "");
  if (!REPO_RE.test(target)) return { ok: false, code: "INVALID_REPO", error: "repo 必须是 owner/name，当前: " + target };
  const user = call(["api", "user"]);
  if (!user.ok) return user;
  const repository = call(["api", "repos/" + target]);
  if (!repository.ok) return repository;
  const permissions = repository.data && repository.data.permissions ? repository.data.permissions : {};
  if (permissions.push !== true) return { ok: false, code: "NO_PUSH_PERMISSION", error: "当前 GitHub 身份对 " + target + " 没有推送权限" };
  if (requirePrivateRepo && repository.data.private !== true) return { ok: false, code: "REPO_NOT_PRIVATE", error: target + " 不是私有仓库；私有实例拒绝签发" };
  if (owner != null && String(owner).trim() !== "") {
    const expected = String(owner).trim();
    const matches = String(user.data.id) === expected || String(user.data.login || "").toLowerCase() === expected.toLowerCase();
    if (!matches) return { ok: false, code: "OWNER_MISMATCH", error: "当前 GitHub 身份 " + user.data.login + " 与实例所有者 " + expected + " 不一致" };
  }
  return {
    ok: true,
    user: { id: user.data.id, login: user.data.login },
    repo: { id: repository.data.id, private: repository.data.private, permissions },
    at: new Date().toISOString(),
  };
}

export function login(root, { agent = "unknown", repo, owner, ttlHours = DEFAULT_TTL_HOURS, ghBin } = {}) {
  const currentAgent = normalizeAgent(agent);
  if (currentAgent === "unknown") return agentRequired();
  const current = readPolicy(root);
  const targetRepo = String(repo || current.repo || "");
  if (!targetRepo) return { ok: false, code: "REPO_REQUIRED", error: "私有实例授权需要 owner/name 仓库" };
  if (current.private && current.repo && targetRepo !== current.repo) return { ok: false, code: "REPO_MISMATCH", error: "实例已绑定 " + current.repo + "，不接受改签 " + targetRepo };
  const expectedOwner = owner != null ? owner : (current.owner != null ? current.owner : null);
  const check = verifyGitHub({ repo: targetRepo, owner: expectedOwner, ghBin, requirePrivateRepo: current.private ? current.requirePrivateRepo : true });
  if (!check.ok) return check;
  const hours = Math.min(MAX_TTL_HOURS, Math.max(1, Number(ttlHours) || DEFAULT_TTL_HOURS));
  const now = new Date();
  const grant = {
    version: GRANT_VERSION,
    kind: "instance-write",
    repo: targetRepo,
    github_user: check.user,
    permissions: { push: check.repo.permissions.push === true, admin: check.repo.permissions.admin === true },
    machine: machineId(),
    agent: currentAgent,
    verified_at: now.toISOString(),
    expires_at: new Date(now.getTime() + hours * 3600 * 1000).toISOString(),
    nonce: randomBytes(8).toString("hex"),
  };
  atomicWrite(grantFile(root), JSON.stringify(grant, null, 2) + "\n");
  if (!current.private) writePolicy(root, { repo: targetRepo, owner: check.user.id, requirePrivateRepo: true });
  return { ok: true, grant, policy: readPolicy(root) };
}

export function status(root, { agent = "unknown" } = {}) {
  const policy = readPolicy(root);
  if (!policy.private) return { ok: true, private: false, message: "公开实例，不需要实例授权" };
  const verdict = verifyGrant(root, { agent, policy });
  const grant = readGrant(root);
  return {
    ok: verdict.ok,
    private: true,
    policy: { repo: policy.repo, owner: policy.owner },
    agent: normalizeAgent(agent),
    machine: machineId(),
    grant: grant && !grant.corrupt ? { repo: grant.repo, github_user: grant.github_user, verified_at: grant.verified_at, expires_at: grant.expires_at, agent: grant.agent, permissions: grant.permissions } : null,
    ...(verdict.ok ? {} : { code: verdict.code, error: verdict.error }),
  };
}
