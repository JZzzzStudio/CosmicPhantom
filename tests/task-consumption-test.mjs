// P0-03 — exercise only the packaged entry points, with a fresh offline instance.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const checkout = join(import.meta.dirname, "..");
const sandbox = mkdtempSync(join(tmpdir(), "cp-task-consumption-"));
const root = join(sandbox, "instance");
const cwd = join(sandbox, "workdir");
const packed = join(sandbox, "packed-plugin");
const engine = join(packed, "engine");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CP_|NODE_OPTIONS$|NODE_PATH$)/i.test(key)));
env.CP_ROOT = root;
env.CP_SOURCE_ROOT = "synthetic-p0-03";

const query = "周报格式";
const v1 = `${query}使用表格。`;
const v2 = `${query}使用项目符号。`;
const sensitiveQuery = "nebulafixture";
const sensitiveBody = `${sensitiveQuery} token: synthetic-value-only`;
function event(source_id, content, role = "user") {
  return {
    source_id, content, role, source_instance: "synthetic-consumption", revision: 1,
    session_id: "synthetic-consumption-session", ts: "2026-01-01T12:00:00.000Z",
    source_kind: "manual", source_ref: `manual:${source_id}`, scope: "global",
  };
}
const anchor = event("synthetic-anchor", `我的偏好是：${v1}`);
const neighbor = event("synthetic-neighbor", "adjacent-raw-turn-do-not-inject", "assistant");
const sensitive = event("synthetic-sensitive", `请记住：${sensitiveBody}`);
const nonPublic = [anchor.content, neighbor.content, sensitiveBody, anchor.source_id, anchor.session_id];
const auth = ["--user-confirmed", "--actor", "synthetic-user"];
let passed = 0;
let failed = 0;

function check(label, verify) {
  try {
    verify();
    passed++;
    console.log(`[PASS] ${label}`);
  } catch (error) {
    failed++;
    console.error(`[FAIL] ${label}\n${error.message}`);
  }
}

function runProcess(script, args, input) {
  const result = spawnSync(process.execPath, ["--experimental-sqlite", script, ...args], {
    cwd, env, input, encoding: "utf8", timeout: 120000, windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${script} ${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  return result;
}
const run = (script, args, input) => runProcess(script, args, input).stdout;
function json(text, label) {
  try { return JSON.parse(text); }
  catch (cause) { throw new Error(`${label}: invalid JSON\n${text}`, { cause }); }
}
const cli = (...args) => run(join(engine, "memory-cli.js"), args);
const cliJson = (...args) => json(cli(...args), args.join(" "));
const ok = (...args) => {
  const receipt = cliJson(...args);
  assert.equal(receipt.ok, true, JSON.stringify(receipt));
  return receipt;
};
const candidate = (action, id, ...args) => ok("domains", "candidate", action, "--id", id, ...args);
const classify = (id, domain) => candidate("classify", id, "--domain", domain, ...auth);
function confirmationArgs(id) {
  const { preview_hash } = candidate("preview", id);
  assert.match(preview_hash, /^[a-f0-9]{64}$/);
  return ["domains", "candidate", "confirm", "--id", id, "--preview-hash", preview_hash, ...auth];
}
function confirm(id, verifyQuery) {
  return ok(...confirmationArgs(id), ...(verifyQuery ? ["--verify-query", verifyQuery] : []));
}
function manualCard(content, domain, scope, verifyQuery) {
  const { candidate: created } = ok("domains", "candidate", "create", "--content", content,
    "--scope", scope, "--source-ref", `manual:fixture-${domain}-${scope}`, ...auth);
  classify(created.candidate_id, domain);
  return confirm(created.candidate_id, verifyQuery);
}

// A real stdio session per query. Closing stdin lets the child exit before cleanup.
function mcpRecall(args) {
  const input = [
    { id: 1, method: "initialize", params: {
      protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "task-consumption-test", version: "1" },
    } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/call", params: { name: "recall_memory", arguments: args } },
  ].map(message => JSON.stringify({ jsonrpc: "2.0", ...message })).join("\n") + "\n";
  const stdout = run(join(engine, "resources", "mcp-server", "index.js"), [], input);
  const replies = stdout.trim().split(/\r?\n/).map(line => json(line, "MCP JSON-RPC"));
  assert.deepEqual(replies.map(reply => [reply.jsonrpc, reply.id]), [["2.0", 1], ["2.0", 2]]);
  assert.ok(replies[0].result?.capabilities?.tools, stdout);
  assert.ok(!replies[1].error && !replies[1].result?.isError, stdout);
  assert.equal(replies[1].result.content[0].type, "text");
  return { output: json(replies[1].result.content[0].text, "recall_memory"), wire: stdout };
}

function assertNoRaw(text) {
  for (const marker of nonPublic) assert.ok(!text.includes(marker), `raw event data leaked: ${marker}`);
}

// Same query and expected versions through each public surface. Recall currently
// returns rendered text in a JSON envelope. Search and MCP expose hit metadata.
function compare(stage, { term = query, expected, forbidden = [], domain, scope, cross = false } = {}) {
  const routing = [...(domain ? ["--domain", domain] : []), ...(scope ? ["--scope", scope] : [])];
  const flags = [...routing, ...(cross ? ["--cross-domain"] : [])];
  const surfaces = [
    ["CLI search", () => ({ output: cliJson("search", term, ...flags) })],
    ["CLI inject", () => ({ output: cli("inject", "--hint", term, ...flags) })],
    // Place the switch before the positional query to catch boolean parsing regressions.
    ["CLI recall", () => ({ output: cliJson("recall", ...flags, term) })],
    ["MCP recall_memory", () => mcpRecall({ query: term, domain, scope, ...(cross ? { cross_domain: true } : {}) })],
  ];
  for (const [surface, read] of surfaces) {
    check(`${stage} / ${surface}`, () => {
      const { output, wire } = read();
      const serialized = typeof output === "string" ? output : JSON.stringify(output);
      assertNoRaw(serialized);
      if (wire) assertNoRaw(wire);
      for (const marker of forbidden) assert.ok(!serialized.includes(marker), `unexpected ${marker}\n${serialized}`);
      const ids = expected ? [expected.id] : [];
      if (surface === "CLI inject") {
        assert.doesNotMatch(output, /<!-- inject-error:/);
        const block = /<memory-injected\b[^>]*\bcount="(\d+)"[^>]*>([\s\S]*?)<\/memory-injected>/.exec(output);
        assert.ok(block, output);
        assert.equal(Number(block[1]), ids.length, output);
        const hits = [...block[2].matchAll(/^- \[[^\n]*\] .*#([^\s)]+)\)\r?$/gm)];
        assert.deepEqual(hits.map(hit => hit[1]), ids, output);
        if (expected) assert.ok(block[2].includes(expected.body), output);
      } else if (surface === "CLI recall") {
        assert.equal(output.truncated, false);
        assert.equal(typeof output.recall, "string");
        const section = output.recall.split(/^## 相关记忆.*$/m)[1] || "";
        const hits = [...section.matchAll(/^- ([^:\s]+): (.*)$/gm)];
        assert.deepEqual(hits.map(hit => [hit[1], hit[2]]), expected ? [[expected.id, expected.body]] : [], output.recall);
      } else {
        assert.equal(output.domain_fallback, undefined, serialized);
        assert.deepEqual(output.results.map(hit => hit.id), ids, serialized);
        if (!expected) return;
        const [hit] = output.results;
        assert.equal(hit.lane, "domain");
        assert.equal(hit.state, "active");
        assert.equal(hit.domain, expected.domain);
        assert.equal(hit.scope, expected.scope);
        assert.equal(hit.snippet.replace(/^---[\s\S]*?---/, "").trim(), expected.body);
        if (expected.ref) {
          assert.equal(hit.original_source_ref, expected.ref);
          assert.equal(hit.candidate_id, expected.candidateId);
        }
      }
    });
  }
}

function verifyReceipt(receipt, mode, term, corrected = false) {
  const verification = receipt.retrieval_verification;
  assert.ok(verification, "missing retrieval_verification");
  assert.equal(verification.mode, mode);
  assert.equal(verification.query, term);
  assert.equal(verification.new_version_retrievable, true);
  if (corrected) assert.equal(verification.old_version_stopped, true);
}

try {
  mkdirSync(root);
  mkdirSync(cwd);
  const pack = join(checkout, "scripts", "packaging", "pack-plugin.cjs");
  assert.equal(json(run(pack, ["--source", join(checkout, "plugin"), "--out", packed]), "pack-plugin").ok, true);
  assert.ok(existsSync(join(packed, "checksums.json")));

  const input = join(cwd, "events.jsonl");
  writeFileSync(input, [anchor, neighbor, sensitive].map(row => JSON.stringify(row)).join("\n") + "\n", "utf8");
  const events = (...args) => json(run(join(engine, "events.js"), args), args.join(" "));
  const ingested = events("ingest-normalized", "--input", input);
  assert.equal(ingested.logged, 3);
  assert.equal(ingested.eventCommitted, true);
  assert.equal(events("status").sensitive, 1);
  const extracted = cliJson("candidate", "distill-events", "--three-domains", "--apply");
  assert.equal(extracted.created, 1, JSON.stringify(extracted));
  assert.equal(extracted.details.filter(item => item.action === "skip" && item.reason === "sensitive_event").length, 1);
  const [{ candidate_id: candidateId, source_ref: ref }] = extracted.details.filter(item => item.action === "created");
  assert.match(ref, /^events\.db:cp-evt-v2:[a-f0-9]{32}$/);
  const [pending] = ok("domains", "candidate", "list").candidates;
  assert.equal(pending.candidate_id, candidateId);
  assert.equal(pending.primary_domain, null);
  assert.equal(pending.review_status, "pending");
  assert.equal(pending.source_ref, ref);
  compare("未归类", { forbidden: [v1, candidateId] });
  const classified = classify(candidateId, "preference").candidate;
  assert.equal(classified.primary_domain, "preference");
  assert.equal(classified.review_status, "pending");
  compare("已归类未确认", { forbidden: [v1, candidateId] });
  compare("已归类未确认 / 显式", { domain: "preference", scope: "global", forbidden: [v1, candidateId] });

  const confirmArgs = confirmationArgs(candidateId);
  const missedQuery = "cobaltunmatchedprobe";
  const missed = cliJson(...confirmArgs, "--verify-query", missedQuery);
  check("确认已提交，但校验词未命中", () => {
    assert.equal(missed.code, "RETRIEVAL_VERIFICATION_FAILED");
    assert.equal(missed.ok, false);
    assert.equal(missed.write_state, "committed");
    assert.equal(missed.retrieval_verification.mode, "resident");
    assert.equal(missed.retrieval_verification.query, missedQuery);
    assert.equal(missed.retrieval_verification.new_version_retrievable, false);
  });
  const oldId = missed.memory.memory_id;
  const expectedV1 = { id: oldId, body: v1, domain: "preference", scope: "global", ref, candidateId };
  compare("确认 v1 / 重试前独立读取", { expected: expectedV1, forbidden: [v2] });
  check("原确认换成功词重试 / 同一版本", () => {
    const retried = ok(...confirmArgs, "--verify-query", query);
    assert.equal(retried.idempotent, true);
    assert.equal(retried.memory.memory_id, oldId);
    verifyReceipt(retried, "resident", query);
  });

  const correction = ["domains", "correct", "--id", oldId, "--content", v2];
  const { preview_hash } = ok(...correction, "--preview");
  assert.match(preview_hash, /^[a-f0-9]{64}$/);
  const corrected = ok(...correction, "--preview-hash", preview_hash, ...auth, "--verify-query", query);
  const newId = corrected.memory.memory_id;
  assert.notEqual(newId, oldId);
  const history = ok("domains", "memory", "show", "--id", oldId);
  assert.equal(history.memory.state, "superseded");
  assert.equal(history.memory.superseded_by, newId);
  const expectedV2 = { ...expectedV1, id: newId, body: v2 };
  check("纠错回执 / resident", () => verifyReceipt(corrected, "resident", query, true));
  compare("同一关键词纠错 v2", { expected: expectedV2, forbidden: [v1, oldId] });
  compare("superseded / 显式", { domain: "preference", scope: "global", expected: expectedV2, forbidden: [v1, oldId] });

  const rejectedTerm = "zirconreject";
  const rejectedBody = `${rejectedTerm} rejected fixture`;
  const { candidate_id: rejectedId } = ok("domains", "candidate", "create", "--content", rejectedBody,
    "--scope", "workspace", "--source-ref", "manual:rejected-fixture", ...auth).candidate;
  classify(rejectedId, "project");
  assert.equal(candidate("reject", rejectedId, "--reason", "synthetic rejection", ...auth).candidate.review_status, "rejected");
  compare("拒绝", { term: rejectedTerm, forbidden: [rejectedBody, rejectedId] });
  compare("拒绝 / 跨域", { term: rejectedTerm, cross: true, forbidden: [rejectedBody, rejectedId] });
  compare("敏感事件已入账、提纯跳过", { term: sensitiveQuery, forbidden: [sensitiveQuery] });

  for (const domain of ["project", "preference", "knowledge"]) {
    const term = `archivedfixture${domain}`;
    const body = `${term} historical fixture`;
    const scope = domain === "preference" ? "global" : "workspace";
    const card = manualCard(body, domain, scope);
    const entity = json(readFileSync(card.path, "utf8"), "archived fixture");
    const version = entity.versions.find(item => item.memory_id === entity.current_memory_id);
    assert.equal(version.state, "active");
    version.state = "archived";
    writeFileSync(card.path, JSON.stringify(entity), "utf8");
    assert.equal(ok("domains", "memory", "show", "--id", version.memory_id).memory.state, "archived");
    const forbidden = [body, version.memory_id];
    compare(`archived ${domain}`, { term, forbidden });
    compare(`archived ${domain} / 跨域`, { term, scope, cross: true, forbidden });
  }

  for (const [term, domain, scope] of [
    ["opalresearch", "knowledge", "workspace"],
    ["amberguideline", "project", "global"],
  ]) {
    const body = `${term} active fixture`;
    const card = manualCard(body, domain, scope, term);
    const expected = { id: card.memory.memory_id, body, domain, scope };
    const forbidden = [body, expected.id];
    check(`确认回执 / explicit ${domain}:${scope}`, () => verifyReceipt(card, "explicit", term));
    compare(`默认隔离 ${domain}:${scope}`, { term, forbidden });
    compare(`单域显式 ${domain}:${scope}`, { term, domain, scope, expected });
    compare(`跨域显式 ${domain}:${scope}`, { term, scope, cross: true, expected });
    if (scope === "global") compare("显式域默认仍为 workspace", { term, domain, forbidden });
    if (domain === "knowledge") {
      check("显式域纠错已落盘但关键词未命中，可按新卡号补验", () => {
        const edit = ["domains", "correct", "--id", expected.id, "--content", `${term} updated fixture`];
        const { preview_hash } = ok(...edit, "--preview");
        const saved = cliJson(...edit, "--preview-hash", preview_hash, ...auth, "--verify-query", missedQuery);
        assert.equal(saved.code, "RETRIEVAL_VERIFICATION_FAILED");
        assert.equal(saved.write_state, "committed");
        assert.equal(saved.retrieval_verification.mode, "explicit");
        assert.equal(saved.retrieval_verification.new_version_retrievable, false);
        assert.equal(saved.retrieval_verification.old_version_stopped, true);
        const before = readFileSync(saved.path);
        const checked = ok("domains", "correct", "--verify", "--id", saved.memory.memory_id, "--verify-query", term);
        verifyReceipt(checked, "explicit", term, true);
        assert.deepEqual(readFileSync(saved.path), before);
      });
    }
  }
  // Damage a fixture at the end and verify that every entry point exposes the same fallback.
  const legacyTerm = "emberfallback";
  const legacyId = "fixture-legacy-fallback";
  mkdirSync(join(root, "memories"), { recursive: true });
  writeFileSync(join(root, "memories", `${legacyId}.md`),
    `---\nid: ${legacyId}\nscope: workspace\nstatus: 🟢当前\n---\n${legacyTerm} legacy fixture\n`, "utf8");
  writeFileSync(join(root, "domains", "project", "memories", "broken-fixture.json"), "{", "utf8");
  for (const [surface, search] of [
    ["CLI search", () => cliJson("search", legacyTerm)],
    ["MCP recall_memory", () => mcpRecall({ query: legacyTerm }).output],
  ]) {
    check(`域文件异常时回退并报告原因 / ${surface}`, () => {
      const result = search();
      assert.deepEqual(result.domain_fallback, { reason: "MEMORY_CORRUPT" });
      assert.deepEqual(result.results.map(hit => [hit.id, hit.lane]), [[legacyId, "legacy"]]);
    });
  }
  check("域文件异常时回退并报告原因 / CLI recall", () => {
    const result = cliJson("recall", legacyTerm);
    assert.deepEqual(result.domain_fallback, { reason: "MEMORY_CORRUPT" });
    assert.ok(result.recall.includes(`- ${legacyId}: ${legacyTerm} legacy fixture`));
  });
  check("域文件异常时回退并报告原因 / CLI inject", () => {
    const result = runProcess(join(engine, "memory-cli.js"), ["inject", "--hint", legacyTerm]);
    assert.match(result.stderr, /MEMORY_CORRUPT/);
    assert.match(result.stdout, /<memory-injected[^>]*count="1"/);
    assert.ok(result.stdout.includes(`${legacyTerm} legacy fixture`));
  });
  assert.ok(!existsSync(join(root, "embedding-db")), "unexpected embedding store in offline instance");
} finally {
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
}
console.log(`task-consumption-test: ${passed} passed / ${failed} failed`);
if (failed) process.exitCode = 1;
