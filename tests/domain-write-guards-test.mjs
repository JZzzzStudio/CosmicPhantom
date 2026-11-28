import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sandbox = mkdtempSync(join(tmpdir(), "cp-write-guards-"));
const engine = join(import.meta.dirname, "..");
const hook = join(sandbox, "write-probe.cjs");
const auth = ["--user-confirmed", "--actor", "fixture-user"];
const read = file => JSON.parse(readFileSync(file, "utf8"));
const hash = preview => ["--preview-hash", preview.preview_hash];
const eventRef = (instance, mid) => `events.db:cp-evt-v2:${createHash("sha256").update(`${instance}\0${mid}`).digest("hex").slice(0, 32)}`;
const env = { ...process.env };
delete env.CP_DOMAIN_AWARE;

// Inject an interruption at a real file operation, without a hook in the engine.
writeFileSync(hook, `const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const rename = fs.renameSync;
const read = fs.readFileSync;
const mode = process.env.CP_GUARD_TEST_MODE;
let committed = false;
fs.renameSync = (from, to) => {
  const parts = String(to).split(/[\\\\/]/);
  const entity = parts.includes('memories') && to.endsWith('.json');
  if (entity && mode === 'before-entity') process.exit(79);
  rename(from, to);
  if (entity && mode === 'after-entity') process.exit(79);
  if (parts.includes('memory-audit') && mode === 'after-audit') process.exit(79);
  committed ||= entity;
};
fs.readFileSync = (file, ...args) => {
  if (committed && mode === 'probe-read-fails' && String(file).endsWith('.json')) {
    const error = new Error('fixture: retrieval file unreadable');
    error.code = 'EIO';
    throw error;
  }
  return read(file, ...args);
};
syncBuiltinESMExports();
`);

function invoke(root, args, { script = "memory-cli.js", mode, status = 0 } = {}) {
  const preload = mode ? ["--require", hook] : [];
  const child = spawnSync(process.execPath, ["--experimental-sqlite", ...preload, join(engine, script), ...args, "--root", root], {
    encoding: "utf8", timeout: 30000, env: { ...env, CP_GUARD_TEST_MODE: mode || "" },
  });
  assert.ifError(child.error);
  assert.equal(child.status, status, `${args.join(" ")}\n${child.stdout}\n${child.stderr}`);
  if (status !== 79) return JSON.parse(child.stdout);
}

function instance(prefix) {
  const root = mkdtempSync(join(sandbox, prefix));
  mkdirSync(join(root, "memories"));
  const cli = (args, opts) => invoke(root, args, opts);
  const domain = (args, opts) => cli(["domains", ...args], opts);
  const candidate = (args, opts) => domain(["candidate", ...args], opts);
  const search = query => cli(["search", query, "--bm25-only"]).results;
  const add = body => cli(["add", body, "--scope", "workspace", "--source-ref", "manual:write-guards", "--allow-engine-write"]);
  const classify = (item, primary = "project", extras = []) => candidate(["classify", "--id", item.candidate.candidate_id, "--domain", primary, ...extras, ...auth]);
  return { root, cli, domain, candidate, search, add, classify };
}

let count = 0;
function check(label, test) { test(); count += 1; console.log(`[通过] ${label}`); }
try {
  check("普通 add 只创建待审候选，预览与授权两者都要有", () => {
    const { candidate, search, add, classify } = instance("pending-");
    const body = "确认边界演示候选老正文";
    const added = add(body);
    assert.equal(added.candidate.review_status, "pending");
    assert.equal(added.candidate.primary_domain, null);
    assert.deepEqual(search(body), []);
    assert.equal(classify(added).ok, true);
    const target = ["--id", added.candidate.candidate_id];
    const preview = candidate(["preview", ...target]);
    assert.deepEqual(preview.preview, { candidate_id: added.candidate.candidate_id, content: body, primary_domain: "project", domains: ["project"], scope: "workspace", source: { kind: "manual", source_ref: "manual:write-guards" } });
    assert.equal(candidate(["confirm", ...target, ...auth]).code, "PREVIEW_HASH_REQUIRED");
    assert.equal(candidate(["confirm", ...target, ...hash(preview)]).code, "USER_AUTHORIZATION_REQUIRED");
    assert.deepEqual(search(body), []);
  });

  check("改范围、次级分区、正文或编辑后恢复原样都使预览失效", () => {
    const { root, candidate, search, add, classify } = instance("stale-");
    const body = "候选版本验证老正文";
    const item = add(body);
    assert.equal(classify(item).ok, true);
    const target = ["--id", item.candidate.candidate_id];
    const original = candidate(["preview", ...target]);
    const confirm = preview => candidate(["confirm", ...target, ...hash(preview), ...auth]);
    const file = join(root, "domains", "project", "candidates", `${item.candidate.candidate_id}.json`);
    const fixture = read(file);
    // Scope has no edit command yet. Model a storage revision without changing its id or audit.
    for (const change of [{ scope: "global" }, { domains: ["project", "knowledge"] }]) {
      writeFileSync(file, JSON.stringify({ ...fixture, ...change }));
      assert.equal(confirm(original).code, "PREVIEW_STALE");
    }
    writeFileSync(file, JSON.stringify(fixture));
    assert.equal(candidate(["edit", ...target, "--content", "候选版本验证新版正文", ...auth]).ok, true);
    assert.equal(classify(item, "preference", ["--domains", "preference,project"]).ok, true);
    assert.equal(confirm(original).code, "PREVIEW_STALE");
    assert.equal(candidate(["edit", ...target, "--content", body, ...auth]).ok, true);
    assert.equal(classify(item).ok, true);
    assert.equal(confirm(original).code, "PREVIEW_STALE");
    assert.deepEqual(search(body), []);
    assert.equal(confirm(candidate(["preview", ...target])).write_state, "committed");
    assert.equal(search(body).length, 1);
  });

  for (const mode of ["before-entity", "after-entity", "after-audit"]) {
    check(`确认中断后原样重试，单一记忆及审计（${mode}）`, () => {
      const { root, candidate, search, add, classify } = instance("recover-");
      const body = "演示中断后候选只升格一次";
      const item = add(body);
      assert.equal(classify(item).ok, true);
      const target = ["--id", item.candidate.candidate_id];
      const preview = candidate(["preview", ...target]);
      const confirm = ["confirm", ...target, ...hash(preview), ...auth];
      candidate(confirm, { mode, status: 79 });
      assert.equal(search(body).length, mode === "before-entity" ? 0 : 1);
      assert.equal(candidate(confirm).code, "MEMORY_BUSY");
      assert.match(readFileSync(join(root, ".memory-domains.lock"), "utf8"), /^\d+$/);
      rmSync(join(root, ".memory-domains.lock")); // The synchronous child has exited.
      if (mode === "after-entity") {
        assert.equal(candidate(["reject", ...target, ...auth]).code, "CONFIRMATION_RECOVERY_REQUIRED");
      }
      const recovered = candidate(confirm);
      assert.equal(recovered.write_state, "committed");
      assert.equal(recovered.idempotent, mode !== "before-entity");
      assert.equal(candidate(confirm).idempotent, true);
      const audit = read(recovered.candidate_audit);
      assert.equal(audit.confirmed_memory_id, recovered.memory.memory_id);
      assert.equal(audit.audit.at(-1).actor, "fixture-user");
      assert.equal(audit.content, undefined);
      assert.deepEqual(search(body).map(hit => hit.id), [recovered.memory.memory_id]);
      assert.equal(existsSync(join(root, "domains", "project", "candidates", `${item.candidate.candidate_id}.json`)), false);
    });
  }

  check("写入审计失败会报告已生效，候选锁定到原确认", () => {
    const { root, candidate, search, add, classify } = instance("audit-error-");
    const body = "审计写入失败仍可恢复演示";
    const item = add(body);
    assert.equal(classify(item).ok, true);
    const target = ["--id", item.candidate.candidate_id];
    const preview = candidate(["preview", ...target]);
    const confirm = ["confirm", ...target, ...hash(preview), ...auth];
    const obstructed = join(root, "data", "memory-audit", "candidates");
    rmSync(obstructed, { recursive: true });
    writeFileSync(obstructed, "fixture obstruction");
    const partial = candidate(confirm);
    assert.equal(partial.code, "CONFIRMATION_AUDIT_PENDING");
    assert.equal(partial.write_state, "memory_written_audit_pending");
    rmSync(obstructed);
    assert.equal(candidate(["edit", ...target, "--content", "这条改写会被拒绝", ...auth]).code, "CONFIRMATION_RECOVERY_REQUIRED");
    const recovered = candidate(confirm);
    assert.equal(recovered.memory.memory_id, partial.memory_id);
    assert.equal(search(body).length, 1);
  });

  check("旧卡号与改动后的提案均被拒，写后探针失败可只读补验", () => {
    const { domain, candidate, search, add, classify } = instance("correct-");
    const item = add("纠错边界旧版句子");
    classify(item);
    const target = ["--id", item.candidate.candidate_id];
    const initial = candidate(["confirm", ...target, ...hash(candidate(["preview", ...target])), ...auth]);
    const correction = ["correct", "--id", initial.memory.memory_id, "--content", "纠错边界新版句子"];
    const preview = domain([...correction, "--preview"]);
    assert.equal(domain([...correction, ...auth]).code, "PREVIEW_HASH_REQUIRED");
    assert.equal(domain([...correction.slice(0, -1), "纠错边界未预览句子", ...hash(preview), ...auth]).code, "PREVIEW_STALE");
    const result = domain([...correction, ...hash(preview), ...auth], { mode: "probe-read-fails" });
    assert.equal(result.ok, false);
    assert.equal(result.code, "VERIFICATION_FAILED");
    assert.equal(result.write_state, "committed");
    assert.equal(result.verification.probe_error, "MEMORY_CORRUPT");
    const verify = ["correct", "--verify", "--id", result.memory.memory_id];
    const written = readFileSync(result.path);
    assert.deepEqual(domain(verify).verification, { old_version_stopped: true, new_version_retrievable: true });
    assert.equal(domain([...correction, ...hash(preview), ...auth]).code, "MEMORY_VERSION_STALE");
    assert.equal(domain([...correction, "--preview"]).code, "MEMORY_VERSION_STALE");
    assert.deepEqual(readFileSync(result.path), written);
    assert.deepEqual(search("纠错边界").map(hit => hit.id), [result.memory.memory_id]);
  });

  check("立即生效先校验字段并预览，活跃卡和审计同次落盘", () => {
    const { domain, search } = instance("direct-");
    const body = "明确要求立即保存的虚构决策";
    const args = ["activate", "--content", body, "--domain", "project", "--scope", "workspace", "--source-ref", "manual:direct-example"];
    const preview = domain([...args, "--preview"]);
    assert.equal(preview.preview.activation_mode, "explicit_direct");
    assert.deepEqual(search(body), []);
    assert.equal(domain([...args, ...hash(preview), "--allow-engine-write"]).code, "USER_AUTHORIZATION_REQUIRED");
    assert.equal(domain([...args, ...auth, "--allow-engine-write"]).code, "PREVIEW_HASH_REQUIRED");
    assert.equal(domain([...args.slice(0, -1), "invalid-source", "--preview"]).code, "SOURCE_INVALID");
    assert.equal(domain([...args.slice(0, 6), "no-such-scope", ...args.slice(7), "--preview"]).code, "MEMORY_SCOPE_INVALID");
    assert.equal(domain([...args.slice(0, 2), "password: synthetic-credential", ...args.slice(3), "--preview"]).code, "SENSITIVE_CONTENT_REJECTED");
    const altered = [...args.slice(0, 2), `${body}改动`, ...args.slice(3), ...hash(preview), ...auth];
    assert.equal(domain(altered).code, "PREVIEW_STALE");
    const submit = [...args, ...hash(preview), ...auth];
    const result = domain(submit);
    const entity = read(result.path);
    assert.equal(entity.candidate_id, null);
    assert.equal(entity.current_memory_id, result.memory.memory_id);
    const audit = entity.audit[0];
    assert.equal(audit.activation_mode, "explicit_direct");
    assert.equal(audit.actor, "fixture-user");
    assert.equal(audit.at, entity.versions[0].confirmation.confirmed_at);
    assert.deepEqual(audit.source, preview.preview.source);
    assert.deepEqual(audit.validation, { content: "passed", domains: "passed", scope: "passed", source: "passed" });
    assert.equal(domain(submit).idempotent, true);
    assert.equal(search(body).length, 1);
  });

  check("立即生效中断时，记忆和审计同时出现或同时缺席", () => {
    const { root, domain, search } = instance("direct-interrupt-");
    const body = "直写中断演示虚构决策";
    const args = ["activate", "--content", body, "--domain", "project", "--scope", "workspace", "--source-ref", "manual:direct-interrupt"];
    const preview = domain([...args, "--preview"]);
    const submit = [...args, ...hash(preview), ...auth];
    const lock = join(root, ".memory-domains.lock");
    const file = join(root, "domains", "project", "memories", `direct-${preview.preview_hash.slice(0, 24)}.json`);
    domain(submit, { mode: "before-entity", status: 79 });
    assert.equal(existsSync(file), false);
    assert.deepEqual(search(body), []);
    rmSync(lock);
    domain(submit, { mode: "after-entity", status: 79 });
    const entity = read(file);
    assert.equal(entity.audit[0].activation_mode, "explicit_direct");
    assert.deepEqual(search(body).map(hit => hit.id), [entity.current_memory_id]);
    rmSync(lock);
    assert.equal(domain(submit).idempotent, true);
  });

  check("标准事件来源在提交时再检查，已脱敏来源无法激活", () => {
    const { root, domain, search } = instance("source-");
    const source = "guard-source";
    const body = "虚构发布检查流程";
    const event = { source_instance: source, source_id: "e1", revision: 1, session_id: "guard-session", role: "user", content: body,
      ts: "2026-01-01T12:00:00.000Z", source_kind: "manual", source_ref: "manual:guard-source", scope: "workspace" };
    const input = join(root, "source.jsonl");
    writeFileSync(input, JSON.stringify(event) + "\n");
    const events = args => invoke(root, args, { script: "events.js" });
    assert.equal(events(["ingest-normalized", "--input", input]).logged, 1);
    const args = ["activate", "--content", body, "--domain", "project", "--scope", "workspace", "--source-ref", eventRef(source, 1)];
    const preview = domain([...args, "--preview"]);
    assert.equal(preview.preview.source.kind, "user_said");
    assert.equal(domain([...args.slice(0, -1), eventRef(source, 2), "--preview"]).code, "SOURCE_UNAVAILABLE");
    assert.equal(events(["redact", "--instance", source, "--mid", "1", "--reason", "fixture redaction"]).ok, true);
    assert.equal(domain([...args, ...hash(preview), ...auth]).code, "SOURCE_UNAVAILABLE");
    assert.deepEqual(search(body), []);
  });
  console.log(`写入保护 ${count}/${count} 通过`);
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
