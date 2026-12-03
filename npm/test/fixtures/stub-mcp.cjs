#!/usr/bin/env node
// 测试替身：只实现 initialize / tools/list，供安装器探针使用。
const readline = require("node:readline");
const TOOLS = process.env.STUB_TOOLS === "one" ? ["get_current_state"] : [
  "get_current_state", "get_recovery_context", "update_current_state",
  "recall_memory", "store_memory", "list_memories", "verify_memory", "log_turn",
  "list_candidates", "review_candidates", "candidate_source", "edit_candidate",
  "defer_candidates", "resume_candidates", "preview_candidate_confirmation",
  "confirm_candidates", "reject_candidates",
];
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0", id: message.id,
      result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } },
    }) + "\n");
  } else if (message.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0", id: message.id,
      result: { tools: TOOLS.map((name) => ({ name, inputSchema: { type: "object" } })) },
    }) + "\n");
  }
});