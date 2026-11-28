// Privacy transitions through the packed engine with a disposable instance.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const checkout = join(import.meta.dirname, "..");
const packedEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CP_|NODE_OPTIONS$|NODE_PATH$)/i.test(key)));
const auth = ["--user-confirmed", "--actor", "synthetic-user"];
let sandbox, root, engine, cwd;
let failed = 0;
let setupStep = "create temporary sandbox";

// Keep all diagnostics static, including when a child crashes or returns malformed output.
function requireThat(condition) {
  if (!condition) throw new Error("check failed");
}
function check(label, test) {
  try {
    test();
    console.log(`[PASS] ${label}`);
  } catch {
    failed++;
    console.error(`[FAIL] ${label}`);
  }
}
function run(script, args, { instance = root, input, extraEnv = {} } = {}) {
  const { error, status, stdout, stderr } = spawnSync(process.execPath,
    ["--experimental-sqlite", script, ...args], {
      cwd, env: { ...packedEnv, CP_ROOT: instance, CP_SOURCE_ROOT: "synthetic-privacy-egress", ...extraEnv },
      input, encoding: "utf8", timeout: 60000, windowsHide: true,
    });
  requireThat(!error && (status === 0 || status === 1));
  return { status, stdout, wire: `${stdout}\n${stderr}` };
}
function json(result) {
  return { ...result, data: JSON.parse(result.stdout) };
}
function success(result) {
  requireThat(result.status === 0 && result.data?.ok !== false && !result.data?.error);
  return result;
}
const cli = (...args) => run(join(engine, "memory-cli.js"), args);
const eventsAt = (instance, ...args) => json(run(join(engine, "events.js"), args, { instance }));
const events = (...args) => eventsAt(root, ...args);
const domain = (...args) => json(cli("domains", ...args));
const candidate = (action, id, ...args) => domain("candidate", action, "--id", id, ...args);
const candidateList = () => domain("candidate", "list");
const memoryShow = id => domain("memory", "show", "--id", id);
const source = (id, ...args) => candidate("source", id, ...args);
const confirm = ({ id, hash }) => candidate("confirm", id, "--preview-hash", hash, ...auth);
function createCandidate(body, ref) {
  return success(domain("candidate", "create", "--content", body, "--scope", "global", "--source-ref", ref, ...auth)).data.candidate.candidate_id;
}
function prepare(id) {
  success(candidate("classify", id, "--domain", "preference", ...auth));
  const { preview_hash: hash } = success(candidate("preview", id)).data;
  requireThat(/^[a-f0-9]{64}$/.test(hash));
  return { id, hash };
}
function activate(body, ref) {
  const args = ["activate", "--content", body, "--domain", "preference", "--scope", "global", "--source-ref", ref];
  const { preview_hash: hash } = success(domain(...args, "--preview")).data;
  return success(domain(...args, "--preview-hash", hash, ...auth)).data.memory.memory_id;
}
function noMarkers(text, markers) {
  requireThat(markers.every(marker => !text.includes(marker)));
}
function unavailable(result, markers) {
  noMarkers(result.wire, markers);
  requireThat(result.data?.ok === false && result.data.code === "SOURCE_UNAVAILABLE");
}
function mcpTool(name, args, { launchArgs = [], extraEnv = {} } = {}) {
  const input = [
    { id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "privacy-test", version: "1" } } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/call", params: { name, arguments: args } },
  ].map(message => JSON.stringify({ jsonrpc: "2.0", ...message })).join("\n") + "\n";
  const result = success(run(join(engine, "resources", "mcp-server", "index.js"), launchArgs, { input, extraEnv }));
  const replies = result.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const reply = replies.find(row => row.id === 2);
  requireThat(replies.some(row => row.id === 1 && row.result?.capabilities?.tools));
  requireThat(!reply?.error && !reply?.result?.isError && reply?.result?.content?.[0]?.type === "text");
  return { wire: result.wire, text: reply.result.content[0].text };
}
function mcpRecall(query) {
  const result = mcpTool("recall_memory", { query });
  const data = JSON.parse(result.text);
  requireThat(Array.isArray(data.results) && !data.domain_fallback);
  return { wire: result.wire, text: JSON.stringify(data.results) };
}
const retrieval = {
  search(query) {
    const result = success(json(cli("search", query, "--bm25-only")));
    requireThat(Array.isArray(result.data.results) && !result.data.domain_fallback);
    return { wire: result.wire, text: JSON.stringify(result.data.results) };
  },
  inject(query) {
    const result = success(cli("inject", "--hint", query));
    const block = result.stdout.match(/<memory-injected\b[^>]*>[\s\S]*?<\/memory-injected>/);
    requireThat(block && !result.stdout.includes("<!-- inject-error:"));
    return { wire: result.wire, text: block[0] };
  },
  recall(query) {
    const result = success(json(cli("recall", query)));
    requireThat(typeof result.data.recall === "string");
    return { wire: result.wire, text: result.data.recall };
  },
  MCP: mcpRecall,
};

function event(source_id, session_id, date, content, extra = {}) {
  // The expand --date and daily projection interfaces use the local calendar day.
  return { source_instance: "synthetic-egress", source_id, session_id, revision: 1, role: "user", content,
    ts: new Date(`${date}T12:00:00`).toISOString(), source_kind: "manual", source_ref: `manual:${source_id}`, scope: "global", ...extra };
}
function fixture(label, word, date) {
  const raw = `${word}sourcebody`;
  const tool = `${word}toolbody`;
  const path = `/tmp/egress-fixtures/${word}.js`;
  const active = `${word}activebody`;
  return { label, word, date, raw, tool, path, active, event: event(`${label}-anchor`, `${label}-session`, date,
    `我的偏好是：${word} ${raw} ${path}。`, { tool_calls: [{ name: "read_fixture", arguments: { note: tool } }] }) };
}
const redacted = fixture("redaction", "redwoodreport", "2026-01-13");
const purged = fixture("purge", "maplereport", "2026-01-10");
const healthy = fixture("healthy", "cedarreport", "2026-01-14");
const neighbor = "adjacentfixturebody";
const scopedNeighbor = "workspacefixturebody";
const legacyBody = "legacyfirstlinefixture";
const metadataValue = "synthetictoolvalue";
const sensitive = "syntheticfixturevalue";
const manual = "handwrittenreport manualfixturebody";
const recoveryBody = "redwoodreport recoveryfixturebody";
const targets = [redacted, purged];
const allFixtures = [...targets, healthy];
const blocked = targets.flatMap(f => [f.raw, f.tool, f.path, f.active]).concat("recoveryfixturebody");
const expandModes = {
  anchor: f => ["--evt", f.ref],
  session: f => ["--session", f.event.session_id],
  date: f => ["--date", f.date],
  tools: f => ["--session", f.event.session_id, "--tool-calls"],
};

try {
  sandbox = mkdtempSync(join(tmpdir(), "cp-privacy-egress-"));
  cwd = join(sandbox, "workdir");
  root = join(sandbox, "instance");
  const packed = join(sandbox, "packed-plugin");
  engine = join(packed, "engine");
  mkdirSync(cwd);
  mkdirSync(root);

  setupStep = "pack engine";
  const pack = join(checkout, "scripts", "packaging", "pack-plugin.cjs");
  requireThat(success(json(run(pack, ["--source", join(checkout, "plugin"), "--out", packed]))).data.ok === true);
  requireThat(existsSync(join(packed, "checksums.json")));

  setupStep = "ingest ordinary events and controls";
  const input = join(sandbox, "events.jsonl");
  const rows = [purged.event, redacted.event,
    event("neighbor", redacted.event.session_id, redacted.date, `[摘要] ${neighbor}`, { role: "assistant" }),
    event("workspace-neighbor", redacted.event.session_id, redacted.date, scopedNeighbor, { scope: "workspace" }),
    healthy.event, event("sensitive-control", "sensitive-control-session", healthy.date, `token: ${sensitive}`),
    event("tool-privacy", "tool-privacy-session", healthy.date, "ordinary event with tool metadata", {
      tool_calls: [{ name: "fixture_tool", arguments: { password: metadataValue } }],
    })];
  writeFileSync(input, rows.map(row => JSON.stringify(row)).join("\n") + "\n", "utf8");
  const ingest = success(events("ingest-normalized", "--input", input)).data;
  requireThat(ingest.eventCommitted === true && ingest.logged === rows.length);
  const database = join(root, "events.db");
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    for (const f of allFixtures) {
      f.row = db.prepare("SELECT id, instance, mid, sensitive FROM events WHERE source_id = ?").get(f.event.source_id);
      requireThat(f.row?.sensitive === 0);
    }
  } finally {
    db.close();
  }

  setupStep = "distill and classify three-domain candidates";
  const distilled = success(json(cli("candidate", "distill-events", "--three-domains", "--apply"))).data;
  requireThat(distilled.created === allFixtures.length);
  for (const f of allFixtures) {
    const detail = distilled.details.find(item => item.action === "created" && item.content?.includes(f.raw));
    requireThat(detail?.candidate_id && /^events\.db:cp-evt-v2:[a-f0-9]{32}$/.test(detail.source_ref));
    f.ref = detail.source_ref;
    f.pending = prepare(detail.candidate_id);
  }

  setupStep = "activate event-derived and manual memories";
  for (const f of allFixtures) f.memory = activate(`${f.word} ${f.active}`, f.ref);
  const manualMemory = activate(manual, "manual:privacy-control");
  const manualPending = prepare(createCandidate("manualpendingfixture", "manual:pending-control"));

  setupStep = "stage a recoverable confirmation on an ordinary source";
  const recovery = prepare(createCandidate(recoveryBody, redacted.ref));
  // Reproduce a local audit write failure using the same fixture as domain-write-guards-test.
  const audit = join(root, "data", "memory-audit", "candidates");
  rmSync(audit, { recursive: true });
  writeFileSync(audit, "synthetic audit obstruction", "utf8");
  const partial = confirm(recovery).data;
  requireThat(partial.code === "CONFIRMATION_AUDIT_PENDING" && partial.write_state === "memory_written_audit_pending" && partial.memory_id);
  rmSync(audit);
  requireThat(success(memoryShow(partial.memory_id)).wire.includes(recoveryBody));

  const legacy = success(json(cli("candidate", "add", legacyBody, "--kind", "decision", "--scope", "global",
    "--source-ref", redacted.ref, "--confidence", "1"))).data;
  const legacyConfirmation = success(json(cli("candidate", "confirm", legacy.candidate_id))).data;
  requireThat(legacyConfirmation.confirmed === 1);
  const legacyMemoryId = legacyConfirmation.items[0].active_memory_id;
  requireThat(Boolean(legacyMemoryId));
  const numericRef = `events.db:${purged.row.instance.slice(0, 8)}:${purged.row.mid}`;
  const numericBody = "legacynumericfixture";
  const numeric = success(json(cli("candidate", "add", numericBody, "--kind", "decision", "--scope", "global",
    "--source-ref", numericRef, "--confidence", "1"))).data;
  requireThat(success(json(cli("candidate", "confirm", numeric.candidate_id))).data.confirmed === 1);
  check("workspace provenance cannot create a global candidate", () => {
    const db = new DatabaseSync(database, { readOnly: true });
    let row;
    try { row = db.prepare("SELECT instance, mid FROM events WHERE source_id = ?").get("workspace-neighbor"); }
    finally { db.close(); }
    // Exercise the standard anchor with immutable event identity.
    const scopedRef = `events.db:cp-evt-v2:${createHash("sha256").update(`${row.instance}\0${row.mid}`).digest("hex").slice(0, 32)}`;
    unavailable(domain("candidate", "create", "scope check fixture", "--scope", "global", "--source-ref", scopedRef, ...auth), [scopedNeighbor]);
  });
  check("global source expansion excludes workspace neighbors", () => {
    const scoped = success(events("expand", "--scope", "global", "--session", redacted.event.session_id));
    requireThat(scoped.wire.includes(neighbor));
    noMarkers(scoped.wire, [scopedNeighbor]);
  });
  check("sensitive tool metadata is masked in event expansion", () => {
    const result = success(events("expand", "--session", "tool-privacy-session", "--tool-calls"));
    requireThat(result.data.stream[0].sensitive === true);
    noMarkers(result.wire, [metadataValue]);
  });
  check("before / legacy card with a standard anchor expands the anchor only", () => {
    const result = success(json(cli("expand", "--memory", legacyMemoryId)));
    requireThat(result.data.mode === "evt" && result.data.stream.length === 1 && result.data.stream[0].anchor === true);
    requireThat(result.wire.includes(redacted.raw));
    noMarkers(result.wire, [neighbor, scopedNeighbor]);
  });
  check("before / a resolved numeric legacy reference remains searchable", () => {
    requireThat(retrieval.search(numericBody).text.includes(numericBody));
  });
  check("legacy active-card title and first line enter ordinary reads before redaction", () => {
    requireThat(retrieval.search(legacyBody).text.includes(legacyBody));
    requireThat(success(cli("inject", "--hint", "unrelatedtopic")).stdout.includes(legacyBody));
  });

  setupStep = "build the event index before transitions";
  requireThat(success(events("index")).data.ok === true);
  const find = f => success(events("find", "--path", f.path));
  setupStep = "populate legacy scope controls and two isolated state roots";
  const legacyWorkspace = "legacyworkspacefixture";
  const firstState = "boundinstancestatefixture";
  const otherState = "differentinstancestatefixture";
  const ownDate = redacted.date;
  const datedCards = [
    { id: "20260113-9001", date: ownDate, sourceDir: "daily/", body: "legacydatedredactionfixture" },
    { id: "20260110-9001", date: purged.date, sourceDir: "distilled/daily-", body: "legacydatedpurgefixture" },
    { id: "20260115-9001", date: "2026-01-15", sourceDir: "daily/", body: "legacydatedcontrolfixture" },
  ];
  for (const { id, date, sourceDir, body } of datedCards) {
    writeFileSync(join(root, "memories", `${id}.md`),
      `---\nid: ${id}\ncreated: ${date}T12:00:00+00:00\nsource: ${sourceDir}${date}.md\nscope: global\nstatus: 🟢当前\ntitle: ${body}\n---\n${body}\n`);
  }
  check("before / date-only copies are findable", () => {
    for (const { body } of datedCards) requireThat(retrieval.search(body).text.includes(body));
  });
  writeFileSync(join(root, "memories", "20260113-9002.md"),
    `---\nid: 20260113-9002\ncreated: ${ownDate}T12:00:00+00:00\nsource: manual:scope-control\nscope: workspace\nstatus: 🟢当前\n---\n${legacyWorkspace}\n`);
  success(json(cli("view", "init")));
  const currentView = () => success(json(cli("view", "show", "current")));
  check("global current view / only global active cards", () => {
    const result = currentView();
    requireThat(result.data.body.includes(legacyBody));
    noMarkers(result.wire, [legacyWorkspace]);
  });
  const unrelated = join(sandbox, "another-instance");
  mkdirSync(unrelated);
  for (const [instance, objective] of [[root, firstState], [unrelated, otherState]]) {
    const result = success(json(run(join(engine, "current-state.js"), ["update", "--root", instance, "--expected-revision", "0"], {
      instance, input: JSON.stringify({ objective }),
    })));
    requireThat(result.wire.includes(objective));
  }
  const selectedRoot = { launchArgs: ["--root", root], extraEnv: { CP_ROOT: unrelated, CP_CURRENT_ROOT: unrelated } };
  check("injection / global scope excludes workspace card from entire output", () => {
    const result = success(cli("inject", "--hint", legacyWorkspace, "--scope", "global", "--bm25-only"));
    requireThat(result.wire.includes(legacyBody));
    noMarkers(result.wire, [legacyWorkspace]);
  });
  check("injection / workspace scope excludes global card from entire output", () => {
    const result = success(cli("inject", "--hint", legacyWorkspace, "--scope", "workspace", "--bm25-only"));
    requireThat(result.wire.includes(legacyWorkspace));
    noMarkers(result.wire, [legacyBody]);
  });
  check("injection / default identity card does not preload a workspace card", () => {
    const result = success(cli("inject", "--hint", "unrelatedtopic", "--bm25-only"));
    requireThat(result.wire.includes(legacyBody));
    noMarkers(result.wire, [legacyWorkspace]);
  });
  check("explicit domain / default workspace scope also bounds the compatibility lane", () => {
    const global = success(json(cli("search", legacyBody, "--domain", "project", "--bm25-only")));
    const workspace = success(json(cli("search", legacyWorkspace, "--domain", "project", "--bm25-only")));
    noMarkers(global.wire, [legacyBody]);
    requireThat(workspace.data.results.some(result => result.id === "20260113-9002"));
  });
  for (const [command, args] of [["search", [legacyWorkspace]], ["recall", [legacyWorkspace]], ["inject", ["--hint", legacyWorkspace]]]) {
    check(`${command} / invalid scope refuses output`, () => {
      const result = cli(command, ...args, "--bm25-only", "--scope", "invalid");
      requireThat(result.status === 1 && result.wire.includes("INVALID_SCOPE"));
      noMarkers(result.wire, [legacyWorkspace]);
    });
  }
  check("legacy date expansion / global card only opens global evidence", () => {
    const result = success(json(cli("expand", "--memory", "20260113-9001")));
    requireThat(result.data.sessions.some(session => session.session === redacted.event.session_id));
    requireThat(result.data.sessions.find(session => session.session === redacted.event.session_id).events === 2);
  });
  check("legacy date expansion / mismatched scope fails", () => {
    const result = json(cli("expand", "--memory", "20260113-9001", "--scope", "workspace"));
    requireThat(result.data.code === "INVALID_SCOPE");
    noMarkers(result.wire, [scopedNeighbor]);
  });
  check("MCP / selected root overrides a second root for state read and update", () => {
    const read = mcpTool("get_current_state", {}, selectedRoot);
    requireThat(JSON.parse(read.text).objective === firstState);
    noMarkers(read.wire, [otherState]);
    const edited = mcpTool("update_current_state", { expectedRevision: 1, patch: { summary: "withinselectedroot" } }, selectedRoot);
    requireThat(JSON.parse(edited.text).state.objective === firstState);
    requireThat(JSON.parse(readFileSync(join(unrelated, "current-state.json"), "utf8")).revision === 1);
  });

  check("before / candidate list includes pending event-derived records", () => {
    const list = success(candidateList()).data.candidates;
    requireThat(allFixtures.every(f => list.some(row => row.candidate_id === f.pending.id && row.review_status === "pending")));
  });
  for (const f of allFixtures) {
    check(`${f.label} before / candidate show and preview`, () => {
      for (const action of ["show", "preview"]) requireThat(success(candidate(action, f.pending.id)).wire.includes(f.raw));
    });
    check(`${f.label} before / active memory show`, () => requireThat(success(memoryShow(f.memory)).wire.includes(f.active)));
    check(`${f.label} before / prebuilt event index`, () => requireThat(find(f).data.hits.some(hit => hit.id === f.row.id)));
    for (const [mode, flags] of Object.entries(expandModes)) {
      check(`${f.label} before / event expand ${mode}`, () => {
        requireThat(success(events("expand", ...flags(f))).wire.includes(mode === "tools" ? f.tool : f.raw));
      });
    }
  }
  check("before / candidate source expands only its anchor", () => {
    const summary = success(source(redacted.pending.id));
    requireThat(summary.data.available === true && !summary.data.stream);
    noMarkers(summary.wire, [redacted.raw, neighbor]);
    const evidence = success(source(redacted.pending.id, "--expand", "--bytes", "4000"));
    requireThat(evidence.data.stream?.length === 1 && evidence.data.stream[0].anchor === true && evidence.wire.includes(redacted.raw));
    noMarkers(evidence.wire, [neighbor]);
    requireThat(success(events("expand", "--session", redacted.event.session_id)).wire.includes(neighbor));
  });
  for (const [label, read] of Object.entries(retrieval)) {
    for (const f of targets) {
      check(`${f.label} before / ${label}`, () => requireThat(read(f.word).text.includes(f.active)));
    }
  }
  const daily = (instance, date) => readFileSync(join(instance, "daily", `${date}.md`), "utf8");
  check("before / daily projection contains ordinary source bodies", () => {
    requireThat(allFixtures.every(f => daily(root, f.date).includes(f.raw)));
  });
  const legacyProjectionPreview = f => success(json(run(join(engine, "decision-cards.js"),
    ["--date", f.date, "--root", root, "--dry-run"])));
  check("before / legacy sync can propose a decision from the projection", () => {
    requireThat(legacyProjectionPreview(redacted).data.generated.length > 0);
  });

  setupStep = "capture synthetic pre-withdrawal snapshot";
  const earlier = join(sandbox, "pre-withdrawal-instance");
  mkdirSync(earlier);
  const checkpoint = new DatabaseSync(database);
  try { checkpoint.exec("PRAGMA wal_checkpoint(TRUNCATE)"); }
  finally { checkpoint.close(); }
  copyFileSync(database, join(earlier, "events.db"));
  cpSync(join(root, "domains"), join(earlier, "domains"), { recursive: true });

  setupStep = "apply redaction and separate date-bounded logical purge";
  requireThat(success(events("redact", "--instance", redacted.row.instance, "--mid", String(redacted.row.mid), "--reason", "synthetic redaction")).data.ok === true);
  const purge = success(events("purge", "--before", "2026-01-12", "--confirm", "--reason", "synthetic logical purge")).data;
  requireThat(purge.purged === 1 && purge.appendOnly === true);

  check("after / candidate actions cannot echo the withdrawn body", () => {
    unavailable(candidate("classify", redacted.pending.id, "--domain", "preference", ...auth), blocked);
    unavailable(candidate("edit", redacted.pending.id, "--content", "synthetic replacement", ...auth), blocked);
    unavailable(candidate("defer", redacted.pending.id, ...auth), blocked);
    unavailable(candidate("resume", redacted.pending.id, ...auth), blocked);
  });
  check("after / recovery capsule and no-query recall use current instance state only", () => {
    const capsule = success(cli("resume", "render"));
    const recall = success(json(cli("recall")));
    const mcp = mcpTool("get_recovery_context", {}, selectedRoot);
    for (const result of [capsule, recall, mcp]) {
      requireThat(result.wire.includes(firstState));
      noMarkers(result.wire, [...blocked, otherState]);
    }
  });
  check("withdrawal boundary / an older independent snapshot still has the old state", () => {
    const code = ["search", redacted.word, "--bm25-only"];
    requireThat(success(json(run(join(engine, "memory-cli.js"), code, { instance: earlier }))).wire.includes(redacted.active));
    noMarkers(success(json(cli(...code))).wire, blocked);
  });
  check("after / date-only copies are withheld on affected days", () => {
    const [redactedCopy, purgedCopy, unaffected] = datedCards;
    for (const { id, body } of [redactedCopy, purgedCopy]) {
      for (const read of Object.values(retrieval)) noMarkers(read(body).wire, [body]);
      const expanded = json(cli("expand", "--memory", id));
      requireThat(expanded.data.code === "SOURCE_UNAVAILABLE");
      noMarkers(expanded.wire, blocked);
    }
    const listed = mcpTool("list_memories", { scope: "global" });
    noMarkers(listed.wire, [redactedCopy.body, purgedCopy.body]);
    requireThat(listed.wire.includes(unaffected.body));
    requireThat(retrieval.search(unaffected.body).text.includes(unaffected.body));
    const view = currentView();
    noMarkers(view.wire, [redactedCopy.body, purgedCopy.body, legacyBody, legacyWorkspace]);
    requireThat(view.data.body.includes(unaffected.body));
  });
  check("after / old daily projection cannot reintroduce a withdrawn decision", () => {
    for (const f of targets) {
      const result = legacyProjectionPreview(f);
      requireThat(result.data.generated.length === 0);
      noMarkers(result.wire, blocked);
    }
    requireThat(legacyProjectionPreview(healthy).data.generated.length > 0);
  });

  check("after / candidate list omits blocked records and keeps healthy and manual candidates", () => {
    const list = success(candidateList());
    noMarkers(list.wire, blocked);
    for (const id of [...targets.map(f => f.pending.id), recovery.id]) {
      requireThat(!list.data.candidates.some(row => row.candidate_id === id));
    }
    for (const id of [healthy.pending.id, manualPending.id]) {
      requireThat(list.data.candidates.some(row => row.candidate_id === id));
    }
  });
  for (const f of targets) {
    for (const action of ["show", "preview"]) {
      check(`${f.label} after / candidate ${action}`, () => unavailable(candidate(action, f.pending.id), blocked));
    }
    check(`${f.label} after / confirm with a pre-transition preview`, () => unavailable(confirm(f.pending), blocked));
    for (const flags of [[], ["--expand", "--bytes", "4000"]]) {
      check(`${f.label} after / candidate source ${flags.length ? "expand" : "summary"}`, () => {
        noMarkers(source(f.pending.id, ...flags).wire, [...blocked, neighbor]);
      });
    }
    check(`${f.label} after / active memory show`, () => unavailable(memoryShow(f.memory), blocked));
    check(`${f.label} after / prebuilt event index`, () => {
      const result = find(f);
      noMarkers(result.wire, blocked);
      requireThat(result.data.count === 0 && result.data.hits.length === 0);
    });
    for (const [mode, flags] of Object.entries(expandModes)) {
      check(`${f.label} after / event expand ${mode}`, () => {
        const result = events("expand", ...flags(f));
        noMarkers(result.wire, blocked);
        // Purged anchors/sessions may no longer resolve. A day listing must still work.
        if (mode === "date") requireThat(result.status === 0 && Array.isArray(result.data.sessions));
      });
    }
  }
  check("redaction after / session still expands the ordinary neighboring event", () => {
    const result = success(events("expand", "--session", redacted.event.session_id));
    requireThat(result.wire.includes(neighbor));
    noMarkers(result.wire, blocked);
  });
  check("redaction after / retry of interrupted confirmation", () => unavailable(confirm(recovery), blocked));
  check("redaction after / partially committed memory show", () => unavailable(memoryShow(partial.memory_id), blocked));
  check("redaction after / legacy body hidden in recall, search and full injection", () => {
    for (const read of Object.values(retrieval)) noMarkers(read(legacyBody).wire, [legacyBody]);
    noMarkers(success(cli("inject", "--hint", "unrelatedtopic")).wire, [legacyBody]);
  });
  check("purge after / resolved numeric legacy reference cannot return the card", () => {
    for (const read of Object.values(retrieval)) noMarkers(read(numericBody).wire, [numericBody]);
    noMarkers(mcpTool("list_memories", { scope: "global" }).wire, [numericBody]);
  });
  check("redaction after / legacy confirm retry rechecks source", () => {
    const retried = json(cli("candidate", "confirm", legacy.candidate_id));
    requireThat(retried.data.already_confirmed === 0 && retried.data.missing[0]?.code === "SOURCE_UNAVAILABLE");
    noMarkers(retried.wire, [legacyBody]);
  });
  check("after / manual candidate confirmation and healthy active show", () => {
    requireThat(success(confirm(manualPending)).data.memory.content === "manualpendingfixture");
    requireThat(success(memoryShow(healthy.memory)).wire.includes(healthy.active));
    requireThat(success(memoryShow(manualMemory)).wire.includes(manual));
  });
  check("after / healthy hit from the prebuilt event index", () => requireThat(find(healthy).data.hits.some(hit => hit.id === healthy.row.id)));
  for (const [mode, flags] of Object.entries(expandModes)) {
    check(`healthy after / event expand ${mode}`, () => {
      const result = success(events("expand", ...flags(healthy)));
      requireThat(result.wire.includes(mode === "tools" ? healthy.tool : healthy.raw));
      noMarkers(result.wire, blocked);
    });
  }
  const blockedMemoryIds = [...targets.map(f => f.memory), partial.memory_id];
  for (const [label, read] of Object.entries(retrieval)) {
    for (const f of targets) {
      check(`${f.label} after / ${label}`, () => {
        const result = read(f.word);
        noMarkers(result.wire, blocked);
        noMarkers(result.text, blockedMemoryIds);
      });
    }
    check(`after / healthy and manual controls through ${label}`, () => {
      for (const [query, marker] of [[healthy.word, healthy.active], ["handwrittenreport", manual]]) {
        const result = read(query);
        requireThat(result.text.includes(marker));
        noMarkers(result.wire, blocked);
      }
    });
  }
  for (const includeSensitive of [false, true]) {
    check(`after / ${includeSensitive ? "include-sensitive" : "default"} export`, () => {
      const out = join(sandbox, includeSensitive ? "explicit-export" : "default-export");
      const exported = success(events("export", "--out", out, ...(includeSensitive ? ["--include-sensitive"] : [])));
      const files = readdirSync(out);
      requireThat(exported.data.exported > 0 && files.length === 1);
      const text = readFileSync(join(out, files[0]), "utf8");
      noMarkers(exported.wire + text, blocked);
      requireThat(text.includes(healthy.raw) && text.includes(healthy.tool));
      requireThat(text.includes(sensitive) === includeSensitive);
      requireThat(text.includes(metadataValue) === includeSensitive);
    });
  }

  check("missing ledger / anchored copies stay hidden and manual memory remains visible", () => {
    const detached = join(sandbox, "instance-without-ledger");
    mkdirSync(detached);
    cpSync(join(root, "domains"), join(detached, "domains"), { recursive: true });
    const load = term => success(json(run(join(engine, "memory-cli.js"), ["search", term, "--bm25-only"], { instance: detached })));
    noMarkers(load(healthy.word).wire, [healthy.active]);
    requireThat(load("handwrittenreport").wire.includes(manual));
    unavailable(json(run(join(engine, "memory-cli.js"), ["domains", "memory", "show", "--id", healthy.memory], { instance: detached })), [healthy.active]);
  });

  check("after / replay into a fresh projection with the current privacy ledger", () => {
    const restored = join(sandbox, "restored-instance");
    mkdirSync(restored);
    // Clone the current ledger, including its privacy records, then reset only the derived projection cursor.
    const liveDb = new DatabaseSync(database);
    try {
      liveDb.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      liveDb.close();
    }
    const restoredDbPath = join(restored, "events.db");
    copyFileSync(database, restoredDbPath);
    const restoredDb = new DatabaseSync(restoredDbPath);
    try {
      restoredDb.exec("DELETE FROM projection");
    } finally {
      restoredDb.close();
    }
    const replay = success(eventsAt(restored, "project"));
    requireThat(replay.data.projected > 0 && daily(restored, healthy.date).includes(healthy.raw));
    for (const file of readdirSync(join(restored, "daily"))) {
      noMarkers(readFileSync(join(restored, "daily", file), "utf8"), blocked);
    }
    noMarkers(replay.wire, blocked);
  });
} catch {
  failed++;
  console.error(`[FAIL] setup / ${setupStep}`);
} finally {
  if (sandbox) check("temporary sandbox cleanup", () => rmSync(sandbox, { recursive: true, force: true }));
}
if (failed) {
  console.error(`privacy-egress-test: ${failed} failed`);
  process.exitCode = 1;
} else {
  console.log("privacy-egress-test: all passed");
}
