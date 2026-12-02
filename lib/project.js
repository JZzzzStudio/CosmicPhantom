/**
 * lib/project.js — 项目身份的唯一解析与登记实现（2026-12-02）
 *
 * 规则（来自已确认方向）：
 *   1. 项目身份只由调用方显式提供：--project 或 CP_PROJECT_ID。
 *   2. 不许从 cwd、Git remote、关键词或最近使用项目推断。
 *   3. id 必须已登记；没登记就报错并列出可用的，绝不回退成"猜一个"。
 *   4. 两个来源打架、或登记的根与运行时给的根不一致，一律拒绝。
 *   5. 未提供 id = 未绑定：只允许通用偏好，不读写项目状态。
 *
 * 登记文件：<root>/projects/<id>.json，一个项目一个文件，列表靠目录，不建索引。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
const MAX_NAME = 120;
export const PROJECTS_DIR = "projects";

function projectError(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, details);
  return error;
}

export function validateProjectId(id) {
  const value = String(id ?? "").trim();
  if (!ID_PATTERN.test(value)) {
    throw projectError("PROJECT_ID_INVALID", `项目 id 非法：${value || "(空)"}；只允许小写字母、数字和连字符，2-64 位`, { id: value });
  }
  return value;
}

export function projectPath(root, id) {
  return join(root, PROJECTS_DIR, `${validateProjectId(id)}.json`);
}

export function registeredProjectIds(root) {
  try {
    return readdirSync(join(root, PROJECTS_DIR))
      .filter(name => name.endsWith(".json"))
      .map(name => name.slice(0, -5))
      .filter(id => ID_PATTERN.test(id))
      .sort();
  } catch { return []; }
}

export function readProject(root, id) {
  const file = projectPath(root, id);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    const project = parsed?.project;
    if (!project || project.id !== id) return null;
    return { file, project };
  } catch { return null; }
}

export function listProjects(root) {
  const projects = [];
  const invalid = [];
  for (const id of registeredProjectIds(root)) {
    const found = readProject(root, id);
    if (found) projects.push(found.project);
    else invalid.push(id);
  }
  return { projects, invalid };
}

export function resolveProject(root, id) {
  const wanted = validateProjectId(id);
  const found = readProject(root, wanted);
  if (found) return found.project;
  const available = registeredProjectIds(root);
  throw projectError("PROJECT_NOT_FOUND",
    `项目未登记：${wanted}${available.length ? `；可用：${available.join(", ")}` : "；当前实例没有任何已登记项目"}`,
    { id: wanted, available });
}

export function registerProject(root, { id, name, root: projectRoot }) {
  const projectId = validateProjectId(id);
  const displayName = String(name ?? "").trim();
  if (!displayName || displayName.length > MAX_NAME) {
    throw projectError("PROJECT_NAME_INVALID", `项目名称必须非空且不超过 ${MAX_NAME} 字符`, { id: projectId });
  }
  const absoluteRoot = projectRoot ? resolve(String(projectRoot)) : null;
  if (!absoluteRoot) throw projectError("PROJECT_ROOT_REQUIRED", "登记项目必须提供根目录（--root-path）", { id: projectId });
  const dir = join(root, PROJECTS_DIR);
  mkdirSync(dir, { recursive: true });
  const file = projectPath(root, projectId);
  if (existsSync(file)) {
    const existing = readProject(root, projectId);
    throw projectError("PROJECT_EXISTS", `项目已登记：${projectId}（名称 ${existing?.project?.name || "?"}）`, { id: projectId });
  }
  const payload = {
    schemaVersion: 1,
    project: { id: projectId, name: displayName, root: absoluteRoot, createdAt: new Date().toISOString() },
  };
  const temp = `${file}.tmp-${process.pid}`;
  writeFileSync(temp, JSON.stringify(payload, null, 2) + "\n", "utf8");
  try { renameSync(temp, file); }
  catch (error) { try { unlinkSync(temp); } catch {} throw error; }
  return payload.project;
}

/**
 * 从命令行与环境中解析项目身份。只读，不写任何文件。
 * @returns {{bound:false} | {bound:true, project:object}}
 */
export function projectFromArgs(root, args = process.argv.slice(2), env = process.env) {
  const valueAfter = (flag) => {
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === flag) {
        const value = args[index + 1];
        if (!value || value.startsWith("--")) throw projectError("PROJECT_ID_REQUIRED", `${flag} 需要一个项目 id`, { flag });
        return value;
      }
      if (args[index].startsWith(`${flag}=`)) return args[index].slice(flag.length + 1);
    }
    return undefined;
  };
  const fromFlag = valueAfter("--project");
  const fromEnv = String(env.CP_PROJECT_ID || "").trim() || undefined;
  if (fromFlag && fromEnv && fromFlag !== fromEnv) {
    throw projectError("PROJECT_CONFLICT",
      `项目身份来源冲突：--project=${fromFlag}，CP_PROJECT_ID=${fromEnv}；请只保留一个`,
      { flag: fromFlag, env: fromEnv });
  }
  const id = fromFlag || fromEnv;
  if (!id) return { bound: false, source: null };
  const project = resolveProject(root, id);
  const declaredRoot = valueAfter("--project-root") || String(env.CP_PROJECT_ROOT || "").trim() || undefined;
  if (declaredRoot && resolve(declaredRoot) !== resolve(project.root)) {
    throw projectError("PROJECT_ROOT_MISMATCH",
      `项目根不一致：登记为 ${project.root}，本次传入 ${resolve(declaredRoot)}`,
      { id: project.id, registered: project.root, received: resolve(declaredRoot) });
  }
  return { bound: true, project, source: fromFlag ? "flag" : "env" };
}

/** 渲染用的项目行；未绑定时明确说明只能用通用偏好。 */
export function projectLine(binding) {
  if (!binding) return null;
  if (!binding.bound) return "project: 未绑定（仅通用偏好，不读写项目状态）";
  return `project: ${binding.project.name} (${binding.project.id})`;
}