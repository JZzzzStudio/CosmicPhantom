import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const INJECT_CONFIG_FILE = "inject.config.json";

export const DEFAULT_INJECT_CONFIG = Object.freeze({
  identityCardBytes: 1800,
  recoveryBytes: 1800,
  memoryTop: 2,
  memoryBytes: 1200,
  warnAt: 0.9,
  alwaysInject: [],
  alwaysInjectBytes: 6000,
});

function positiveInteger(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function ratio(value, fallback) {
  return typeof value === "number" && value > 0 && value <= 1 ? value : fallback;
}

export function loadInjectConfig(root) {
  const file = join(root, INJECT_CONFIG_FILE);
  if (!existsSync(file)) return { ...DEFAULT_INJECT_CONFIG, source: "default", errors: [`missing ${INJECT_CONFIG_FILE}`] };

  try {
    const raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    // alwaysInject \u4E24\u79CD\u6761\u76EE\uFF1A\u5B57\u7B26\u4E32 memory_id\uFF1B{"domain","select":"all-active"} \u57DF\u5168\u9009\u5BF9\u8C61\u3002
    // \u65E0\u6548\u6761\u76EE\u663E\u5F0F\u8FDB errors\uFF0C\u4E0D\u9759\u9ED8\u4E22\u5F03\uFF082026-12-09 F-A\uFF1A\u5BF9\u8C61\u5F62\u5F0F\u66FE\u5728\u6B64\u88AB\u65E0\u58F0\u6EE4\u6389\uFF09\u3002
    const alwaysInject = [];
    const errors = [];
    for (const entry of Array.isArray(raw.alwaysInject) ? raw.alwaysInject : []) {
      if (typeof entry === "string" && entry.trim()) alwaysInject.push(entry.trim());
      else if (entry && typeof entry === "object" && typeof entry.domain === "string" && entry.select === "all-active") alwaysInject.push({ domain: entry.domain, select: entry.select });
      else errors.push(`alwaysInject \u6761\u76EE\u65E0\u6548\u5DF2\u5FFD\u7565: ${JSON.stringify(entry)}`);
    }
    return {
      identityCardBytes: positiveInteger(raw.identityCardBytes, DEFAULT_INJECT_CONFIG.identityCardBytes),
      recoveryBytes: positiveInteger(raw.recoveryBytes, DEFAULT_INJECT_CONFIG.recoveryBytes),
      memoryTop: positiveInteger(raw.memoryTop, DEFAULT_INJECT_CONFIG.memoryTop),
      memoryBytes: positiveInteger(raw.memoryBytes, DEFAULT_INJECT_CONFIG.memoryBytes),
      warnAt: ratio(raw.warnAt, DEFAULT_INJECT_CONFIG.warnAt),
      alwaysInject,
      alwaysInjectBytes: positiveInteger(raw.alwaysInjectBytes, DEFAULT_INJECT_CONFIG.alwaysInjectBytes),
      source: file,
      errors,
    };
  } catch (error) {
    return { ...DEFAULT_INJECT_CONFIG, source: file, errors: [String(error.message || error)] };
  }
}
