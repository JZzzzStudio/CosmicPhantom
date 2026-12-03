#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..", "..");
const target = path.join(root, "plugin", "engine");
const files = [
  "arrival-check.js", "candidate-distill.js", "candidate-review.js", "candidates.js", "current-state.js", "dates.js", "decision-cards.js",
  "embed-tokenizer.js", "embed.js", "events.js",
  "identity-card.js", "inject-config.js", "inject.js", "legacy-memory-compat.js", "log_turn.js", "memory-cli.js",
  "memory-domains.js", "memory-migrate.js", "memory-retrieval.js", "privacy-probe.js", "reply-check.js", "resume-context.js", "session-adapter.js",
  "skills-sync.js", "validate.js", "audit-due.cjs", "bootstrap.cjs", "cp-exec.cjs", "cp-sync.cjs", "doctor.cjs", "mcp-smoke.cjs", "sync-reply-policy.mjs", "update-snapshot.js", "work.cjs", "wrap-up.cjs",
];
const dirs = ["lib/binary-vec.js", "lib/context-contract.cjs", "lib/failopen.js", "lib/instance-auth.js", "lib/memory-feedback.js", "lib/source-visibility.js", "lib/state-contract.js", "lib/state-render.js", "lib/sync-check.js", "lib/text-budget.js", "resources/mcp-server/index.js"];
for (const relative of [...files, ...dirs]) {
  const source = path.join(root, relative);
  const destination = path.join(target, relative);
  if (!fs.existsSync(source)) throw new Error(`引擎快照源文件缺失: ${relative}`);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}
// 清理不再属于引擎的陈旧副本（2026-12-03）：只删本次清单之外的文件，防止已删模块残留在包里。
const keep = new Set([...files, ...dirs, "package.json"]);
function prune(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) { prune(p); continue; }
    const rel = path.relative(target, p).split(path.sep).join("/");
    if (!keep.has(rel)) fs.unlinkSync(p);
  }
}
prune(target);

fs.writeFileSync(path.join(target, "package.json"), JSON.stringify({ name: "cosmic-phantom-engine", private: true, type: "module", version: require(path.join(root, "package.json")).version }, null, 2) + "\n", "utf8");
console.log(JSON.stringify({ ok: true, target, files: files.length + dirs.length }));
