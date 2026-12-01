"use strict";

const path = require("node:path");
const { writeConfig, ensureInstance, readConfig } = require("./state.cjs");

const ADAPTERS = new Set(["manual", "jsonl", "transcript"]);
function parseAdapters(value, options = {}) {
  if (value == null || value === "") return [];
  const list = Array.isArray(value) ? value : String(value).split(",");
  const ids = [...new Set(list.map((item) => String(item).trim()).filter(Boolean))];
  const unknown = ids.filter((id) => !ADAPTERS.has(id));
  if (unknown.length) throw new Error(`未知适配器: ${unknown.join(", ")}`);
  if (ids.includes("manual") && options.source) throw new Error("manual 适配器不接受 file 来源，请使用 ingest 或手动输入");
  if (ids.some((id) => id !== "manual") && !options.source) throw new Error("jsonl/transcript 适配器必须配置 source 文件");
  if (options.source && !path.isAbsolute(String(options.source))) throw new Error("source 必须是绝对路径");
  return ids.map((id) => ({
    id,
    enabled: true,
    config: options.source ? { file: String(options.source), sourceInstance: options.sourceInstance || id, scope: options.scope || "workspace" } : {},
  }));
}
function buildConfigInput(options) {
  const scope = options.scope || "workspace";
  const backfill = options.backfill || "none";
  const retrieval = options.retrieval || "bm25";
  if (!["global", "workspace", "agent"].includes(scope)) throw new Error("scope 必须是 global/workspace/agent");
  if (!["none", "since", "all"].includes(backfill)) throw new Error("backfill 必须是 none/since/all");
  if (backfill === "since" && !options.since) throw new Error("backfill=since 必须同时提供 --since YYYY-MM-DD");
  if (!["bm25", "hybrid"].includes(retrieval)) throw new Error("retrieval 必须是 bm25/hybrid");
  return {
    scopeDefaults: { default: scope },
    backfill: { enabled: backfill !== "none", mode: backfill, since: options.since || null },
    retrieval: { mode: retrieval, embedding: retrieval === "hybrid" ? "optional" : "disabled" },
    adapters: parseAdapters(options.adapter || "manual", options),
  };
}
function configureInstance(instanceRoot, options = {}) {
  // P1-11（2026-12-01）：**先校验，后建实例**。
  //   原顺序 ensureInstance → buildConfigInput：ensureInstance 会先写一份 DEFAULT_CONFIG
  //   （带随机 instanceId）与 installed 状态，随后校验才抛 CONFIG_INVALID。
  //   后果：用户配置被拒，目录里却留下一份他没选过的半配置实例 —— 违背「配置取消／回滚」契约。
  //   buildConfigInput 是纯函数（只吃 options），提前调用无副作用依赖。
  const patch = buildConfigInput(options);
  ensureInstance(instanceRoot);
  return writeConfig(instanceRoot, patch, options.pluginVersion || "3.1.0");
}
module.exports = { ADAPTERS, buildConfigInput, configureInstance, parseAdapters, readConfig };
