// A clean, offline product walkthrough. Each command starts a new process.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const engine = join(import.meta.dirname, "..");
const root = mkdtempSync(join(tmpdir(), "cp-first-memory-"));
const env = { ...process.env };
delete env.CP_DOMAIN_AWARE; // Exercise the shipped defaults.
const query = "周报格式";
const oldText = "周报格式使用表格。";
const newText = "周报格式使用项目符号。";
const event = {
  source_instance: "cp-demo", source_id: "reply-format-1", revision: 1,
  session_id: "cp-demo-initial", role: "user", content: `我的偏好是：${oldText}`,
  ts: "2026-01-01T12:00:00.000Z", source_kind: "manual", source_ref: "manual:reply-format-1", scope: "global",
};
let checks = 0;
function check(message, verify) {
  verify();
  checks += 1;
  console.log(`[通过] ${message}`);
}
function run(file, args, expectedStatus = 0) {
  const call = spawnSync(process.execPath, ["--experimental-sqlite", join(engine, file), ...args, "--root", root], {
    encoding: "utf8", cwd: root, env, timeout: 30000,
  });
  assert.ifError(call.error);
  assert.equal(call.status, expectedStatus, `${file} ${args[0]}\n${call.stdout}\n${call.stderr}`);
  return JSON.parse(call.stdout);
}
const cli = (args, status) => run("memory-cli.js", args, status);
const distill = (...flags) => cli(["candidate", "distill-events", "--three-domains", ...flags]);
const search = () => cli(["search", query, "--bm25-only"]);
const userConfirmed = ["--user-confirmed", "--actor", "demo-user"];

try {
  check("空实例提纯时明确报告缺少事件库", () => {
    assert.equal(cli(["candidate", "distill-events", "--three-domains"], 1).code, "EVENTS_DB_MISSING");
  });
  const input = join(root, "input.jsonl");
  const adjacent = {
    ...event, source_id: "reply-format-2", source_ref: "manual:reply-format-2", role: "assistant",
    content: "这条相邻消息不属于显式展开的来源。", ts: "2026-01-01T12:00:01.000Z",
  };
  writeFileSync(input, `${[event, adjacent].map(row => JSON.stringify(row)).join("\n")}\n`, "utf8");
  const ingest = () => run("events.js", ["ingest-normalized", "--input", input]);
  check("标准事件首次入账，重复送达不新增记录", () => {
    assert.equal(ingest().logged, 2);
    const replay = ingest();
    assert.equal(replay.logged, 0);
    assert.equal(replay.skipped, 2);
  });
  const dbBefore = readFileSync(join(root, "events.db"));
  check("预演只报告一条候选，不写候选目录", () => {
    assert.equal(distill().wouldCreate, 1);
    assert.equal(existsSync(join(root, "candidates")), false);
  });
  const extracted = distill("--apply");
  const { candidate_id: candidateId, source_ref: sourceRef } = extracted.details[0];
  const candidateArgs = ["--id", candidateId];
  check("实际提纯只生成一条未归类候选，保留明确的全局作用域", () => {
    assert.equal(extracted.created, 1);
    const { candidates } = cli(["domains", "candidate", "list"]);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].candidate_id, candidateId);
    assert.equal(candidates[0].primary_domain, null);
    assert.equal(candidates[0].review_status, "pending");
    assert.equal(candidates[0].scope, "global");
    assert.equal(candidates[0].source_ref, sourceRef);
    assert.equal(cli(["candidate", "list"]).count, 0);
  });
  check("未归类不能确认，默认关键词检索也搜不到", () => {
    assert.equal(cli(["domains", "candidate", "confirm", ...candidateArgs, ...userConfirmed]).code, "PRIMARY_DOMAIN_REQUIRED");
    assert.deepEqual(search().results, []);
  });
  const classify = ["domains", "candidate", "classify", ...candidateArgs, "--domain", "preference"];
  const confirm = ["domains", "candidate", "confirm", ...candidateArgs];
  check("归类、确认分开授权，归类本身不生效", () => {
    assert.equal(cli(classify).code, "USER_AUTHORIZATION_REQUIRED");
    assert.equal(cli([...classify, ...userConfirmed]).ok, true);
    const { preview_hash } = cli(["domains", "candidate", "preview", ...candidateArgs]);
    assert.match(preview_hash, /^[a-f0-9]{64}$/);
    confirm.push("--preview-hash", preview_hash);
    assert.equal(cli(confirm).code, "USER_AUTHORIZATION_REQUIRED");
    assert.deepEqual(search().results, []);
  });
  const v1 = cli([...confirm, ...userConfirmed]).memory;
  check("确认后新进程的默认检索命中旧偏好并返回来源指针", () => {
    const found = search();
    assert.equal(found.domain_mode, "resident");
    assert.equal(found.hybrid, undefined);
    assert.equal(found.count, 1);
    const hit = found.results[0];
    assert.equal(hit.id, v1.memory_id);
    assert.equal(hit.candidate_id, candidateId);
    assert.equal(hit.domain, "preference");
    assert.equal(hit.scope, "global");
    assert.equal(hit.state, "active");
    assert.equal(hit.original_source_ref, sourceRef);
    assert.match(hit.snippet, /周报格式使用表格/);
  });
  check("从搜索返回的候选 ID 可按需展开单条原始事件", () => {
    const hit = search().results[0];
    const args = ["domains", "candidate", "source", "--id", hit.candidate_id];
    const summary = cli(args);
    assert.equal(summary.available, true);
    assert.equal(summary.stream, undefined);
    const evidence = cli([...args, "--expand", "--bytes", "2000"]);
    assert.equal(evidence.source_ref, hit.original_source_ref);
    assert.equal(evidence.stream.length, 1);
    assert.equal(evidence.stream[0].anchor, true);
    assert.equal(evidence.stream[0].content, event.content);
    assert.ok(Buffer.byteLength(JSON.stringify(evidence)) <= 2000);
    assert.equal(evidence.session, undefined);
    assert.ok(!JSON.stringify(evidence).includes(adjacent.content));
  });
  const correctArgs = ["domains", "correct", "--id", v1.memory_id, "--content", newText];
  const { preview_hash: correctionHash } = cli([...correctArgs, "--preview"]);
  const correct = [...correctArgs, "--preview-hash", correctionHash];
  check("纠错也要求单独授权", () => {
    assert.match(correctionHash, /^[a-f0-9]{64}$/);
    assert.equal(cli(correct).code, "USER_AUTHORIZATION_REQUIRED");
    assert.equal(search().results[0].id, v1.memory_id);
  });
  const corrected = cli([...correct, ...userConfirmed]);
  check("纠错回执确认新旧状态，同一默认查询只返回新版本", () => {
    assert.equal(corrected.ok, true);
    assert.deepEqual(corrected.verification, { old_version_stopped: true, new_version_retrievable: true });
    const found = search();
    assert.deepEqual(found.results.map(item => item.id), [corrected.memory.memory_id]);
    assert.match(found.results[0].snippet, /周报格式使用项目符号/);
    assert.doesNotMatch(found.results[0].snippet, /周报格式使用表格/);
  });
  check("旧版本还能按卡号查证，来源与替代关系保留", () => {
    const history = cli(["domains", "memory", "show", "--id", v1.memory_id]);
    assert.equal(history.memory.state, "superseded");
    assert.equal(history.memory.content, oldText);
    assert.equal(history.memory.superseded_by, corrected.memory.memory_id);
    assert.equal(history.current_memory_id, corrected.memory.memory_id);
    assert.equal(history.original_source_ref, sourceRef);
  });
  check("再次提纯保留已审候选，旧入口不会另建副本，原始事件不变", () => {
    const replay = distill("--apply");
    assert.equal(replay.created, 0);
    assert.equal(replay.alreadyExists, 1);
    assert.equal(cli(["candidate", "distill-events", "--apply"]).created, 0);
    assert.equal(cli(["candidate", "list"]).count, 0);
    assert.deepEqual(readFileSync(join(root, "events.db")), dbBefore);
    assert.equal(existsSync(join(root, "embedding-db")), false);
  });
  check("已脱敏原话在显式来源展开中遮盖，重跑也不再提纯", () => {
    const redacted = run("events.js", ["redact", "--instance", event.source_instance, "--mid", "1", "--reason", "演示来源脱敏"]);
    assert.equal(redacted.ok, true);
    const result = cli(["domains", "candidate", "source", ...candidateArgs, "--expand"]);
    assert.equal(result.available, true);
    assert.equal(result.stream[0].content, "[REDACTED]");
    const replay = distill();
    assert.equal(replay.scanned, 0);
    assert.equal(replay.wouldCreate, 0);
  });
  console.log(`首版记忆闭环：${checks}/${checks} 通过`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
