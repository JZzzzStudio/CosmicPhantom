// Exercise the launcher's standard write commands against an isolated instance.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");

const packer = path.resolve(__dirname, "../scripts/packaging/pack-plugin.cjs");

test("private launcher writes require the Agent bound to the ticket", async () => {
  const { GRANT_VERSION, grantFile, login, machineId, writePolicy } = await import("../lib/instance-auth.js");
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "cp-launcher-agent-"));
  try {
    const packed = path.join(sandbox, "plugin");
    const pack = spawnSync(process.execPath, [packer, "--out", packed], { cwd: sandbox, encoding: "utf8", timeout: 30_000 });
    assert.ifError(pack.error);
    assert.equal(pack.status, 0, pack.stdout || pack.stderr);
    const launcher = path.join(packed, "launcher.cjs");
    const instance = path.join(sandbox, "instance");
    const source = path.join(sandbox, "source.jsonl");
    const input = path.join(sandbox, "events.jsonl");
    const run = (command, args = [], agent = "") => {
      const result = spawnSync(process.execPath, [launcher, command, "--instance", instance, ...args], {
        cwd: sandbox,
        encoding: "utf8",
        timeout: 30_000,
        env: { ...process.env, CP_AGENT: agent },
      });
      assert.ifError(result.error);
      return { status: result.status, output: JSON.parse(result.stdout) };
    };
    fs.writeFileSync(source, JSON.stringify({ id: "source-1", type: "user", content: "adapter fixture", ts: "2026-12-07T00:00:00Z" }) + "\n");
    fs.writeFileSync(input, JSON.stringify({ source_instance: "standard", source_id: "standard-1", revision: 1, session_id: "fixture", role: "user", content: "standard fixture", ts: "2026-12-07T00:00:01Z", scope: "workspace", source_kind: "jsonl", source_ref: "standard#1" }) + "\n");
    assert.equal(run("configure", ["--apply", "--non-interactive", "--adapter", "jsonl", "--source", source]).status, 0);
    assert.equal(run("enable", ["--apply"]).status, 0);
    assert.equal(run("ingest", ["--input", input]).status, 0, "public instances allow an unspecified Agent");
    const database = path.join(instance, "events.db");
    const baseline = fs.readFileSync(database);
    const sourceCursor = path.join(instance, ".cp", "cursors", "jsonl.json");

    const repo = "fixture/private";
    writePolicy(instance, { repo });
    const ticket = {
      version: GRANT_VERSION,
      repo,
      machine: machineId(),
      agent: "test-host",
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      permissions: { push: true },
    };
    const writeTicket = (patch = {}) => fs.writeFileSync(grantFile(instance), JSON.stringify({ ...ticket, ...patch }));
    writeTicket();

    const assertDenied = (command, args, agent, code, expectedStatus = 1) => {
      const result = run(command, args, agent);
      assert.equal(result.status, expectedStatus, `${command} must reject ${JSON.stringify(agent)}`);
      assert.equal(result.output.code, code);
      assert.deepEqual(fs.readFileSync(database), baseline);
      assert.equal(fs.existsSync(sourceCursor), false);
    };
    assert.equal(run("status").status, 0, "status remains available on a private instance");
    const denyDirectWrite = (args, agent) => {
      const result = spawnSync(process.execPath, [path.join(packed, "engine/events.js"), ...args, "--root", instance], { cwd: sandbox, encoding: "utf8", env: { ...process.env, CP_AGENT: agent } });
      assert.equal(result.status, 2);
      assert.equal(JSON.parse(result.stdout).code, "AUTH_AGENT_REQUIRED");
      assert.deepEqual(fs.readFileSync(database), baseline);
    };
    denyDirectWrite(["ingest-normalized", "--input", input], "");
    const directAllowed = spawnSync(process.execPath, [path.join(packed, "engine/events.js"), "ingest-normalized", "--input", input, "--root", instance, "--agent", "test-host"], { cwd: sandbox, encoding: "utf8" });
    assert.equal(directAllowed.status, 0);
    assert.equal(JSON.parse(directAllowed.stdout).skipped, 1);
    assert.equal(login(instance, { agent: " UNKNOWN ", ghBin: "not-a-command" }).code, "AUTH_AGENT_REQUIRED");
    const rootCli = spawnSync(process.execPath, [path.join(packed, "engine/memory-cli.js"), "events", "manual", "--transcript", input, "--session", "cli-auth-check", "--root", instance], { cwd: sandbox, encoding: "utf8", env: { ...process.env, CP_AGENT: "" } });
    assert.equal(rootCli.status, 2);
    assert.equal(JSON.parse(rootCli.stdout).code, "AUTH_AGENT_REQUIRED");
    const pluginState = path.join(instance, ".cp", "plugin-state.json");
    const originalState = fs.readFileSync(pluginState);
    assertDenied("disable", ["--apply"], "", "AUTH_AGENT_REQUIRED");
    assert.deepEqual(fs.readFileSync(pluginState), originalState);
    assertDenied("sync", [], "", "AUTH_AGENT_REQUIRED");
    assertDenied("ingest", ["--input", input, "--no-distill"], " UNKNOWN ", "AUTH_AGENT_REQUIRED");
    assertDenied("sync", [], "other-host", "AUTH_AGENT_MISMATCH");
    writeTicket({ agent: "unknown" });
    assertDenied("sync", [], "unknown", "AUTH_AGENT_REQUIRED");
    writeTicket({ machine: "other-machine" });
    assertDenied("sync", [], "test-host", "AUTH_MACHINE_MISMATCH");
    writeTicket({ expires_at: "2020-01-01T00:00:00Z" });
    assertDenied("sync", [], "test-host", "AUTH_EXPIRED");
    writeTicket();

    const synced = run("sync", [], " Test-Host ");
    assert.equal(synced.status, 0);
    assert.equal(synced.output.results[0].result.logged, 1);
    assert.equal(synced.output.distill.ok, true);
    assert.equal(fs.existsSync(sourceCursor), true);
    const replay = run("ingest", ["--input", input], "test-host");
    assert.equal(replay.status, 0);
    assert.equal(replay.output.result.skipped, 1);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
