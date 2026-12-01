#!/usr/bin/env node
/**
 * source-provenance-fix-test.mjs — 人工来源锚点工具的判据（2026-12-01）
 *
 * 守的是「不能拿假证据当来源」：记忆回显 / 非 user / 敏感 / 不存在的事件一律拒绝；
 * 合法锚点能回填、能回滚。全程沙箱，不碰生产。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const HERE = import.meta.dirname;
const TOOL = join(HERE, "..", "scripts", "source-provenance-fix.mjs");
const TMP = mkdtempSync(join(tmpdir(), "cp-provfix-"));
const INST = join(TMP, "instance");
let passed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed += 1; console.log("  ✓ " + name); }
  else { failures.push(name + (detail ? " — " + detail : "")); console.log("  ✗ " + name + (detail ? " — " + detail : "")); }
}
const sha = (v) => createHash("sha256").update(v).digest("hex");

mkdirSync(join(INST, "domains", "project", "memories"), { recursive: true });
const db = new DatabaseSync(join(INST, "events.db"));
db.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY, instance TEXT, mid INTEGER, session TEXT, role TEXT,
  content TEXT, ts TEXT, sensitive INTEGER DEFAULT 0, scope TEXT DEFAULT 'workspace', tool_name TEXT, tool_calls TEXT, source_ref TEXT)`);
const ins = db.prepare("INSERT INTO events(id,instance,mid,session,role,content,ts,sensitive,scope) VALUES(?,?,?,?,?,?,?,?,?)");
ins.run(1, "inst-a", 101, "s", "user", "真实用户原话：统一用三域承载决策", "2026-08-12T10:00:00.000Z", 0, "workspace");
ins.run(2, "inst-a", 102, "s", "user", "[记忆条目 20260807-0008.md] 用户明确要求：不要主动问收尾型问题", "2026-08-11T10:00:00.000Z", 0, "workspace");
ins.run(3, "inst-a", 103, "s", "assistant", "助手回复不是原话", "2026-08-12T10:00:00.000Z", 0, "workspace");
// 敏感行靠 sensitive=1 标记，正文刻意**不写成密钥形态**——
// 公开面守卫的 credential-format 规则会拦真实密钥形状，测试夹具不得携带。
ins.run(4, "inst-a", 104, "s", "user", "这条原话被标记为敏感", "2026-08-12T10:00:00.000Z", 1, "workspace");
db.close();

function putEntity(legacyId, content) {
  const id = "ent-" + legacyId;
  const e = {
    schema_version: 1, entity_id: id, primary_domain: "project", domains: ["project"], scope: "workspace",
    source: { kind: "legacy_migration", legacy_id: legacyId, legacy_source: "daily/2026-08-12.md" },
    current_memory_id: id + "-v1",
    versions: [{ memory_id: id + "-v1", version: 1, state: "active", content, content_sha256: sha(content) }],
    created_at: "2026-08-12T00:00:00.000Z", updated_at: "2026-08-12T00:00:00.000Z", audit: [],
  };
  const f = join(INST, "domains", "project", "memories", id + ".json");
  writeFileSync(f, JSON.stringify(e, null, 2) + "\n");
  return { id, file: f };
}
function manifest(obj) {
  const p = join(TMP, "m-" + randomBytes(3).toString("hex") + ".json");
  writeFileSync(p, JSON.stringify(obj), "utf8");
  return p;
}
function run(cmd, m, extra = []) {
  const r = spawnSync(process.execPath, ["--experimental-sqlite", TOOL, cmd, "--root", INST, ...(m ? ["--manifest", m] : []), ...extra], { encoding: "utf8", timeout: 120000 });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch {}
  return { status: r.status, data, out: (r.stdout || "") + (r.stderr || "") };
}

const target = putEntity("20260812-0001", "统一用三域承载决策");

console.log("\n[1] 假证据必须被拒");
for (const [name, eventId, kw] of [
  ["记忆回显不得作来源（自证循环）", 2, "回显"],
  ["非 user 角色不得作来源", 3, "user"],
  ["敏感事件不得作来源", 4, "敏感"],
  ["不存在的事件必须报错", 999, "找不到事件"],
]) {
  const r = run("apply", manifest({ anchors: [{ legacy_id: "20260812-0001", event_id: eventId, relation: "verbatim" }] }));
  ok(name, r.status !== 0 && r.data?.ok === false && String(r.data?.error || "").includes(kw), r.out.slice(0, 200));
}
ok("被拒后实体未被改动", !JSON.parse(readFileSync(target.file, "utf8")).source.source_ref, "source_ref 被写入");

console.log("\n[2] 合法锚点：plan → apply → rollback");
{
  const m = manifest({ anchors: [{ legacy_id: "20260812-0001", event_id: 1, relation: "verbatim" }] });
  const p = run("plan", m);
  ok("plan 成功", p.status === 0 && p.data?.ok === true, p.out.slice(0, 200));
  const a = run("apply", m);
  ok("apply 成功", a.status === 0 && a.data?.ok === true && a.data?.anchors === 1, a.out.slice(0, 240));
  const e = JSON.parse(readFileSync(target.file, "utf8"));
  ok("写入标准锚点", /^events\.db:cp-evt-v2:[a-f0-9]{32}$/.test(e.source.source_ref || ""), JSON.stringify(e.source));
  ok("审计记录 relation 与事件号", (e.audit || []).some(x => x.event === "source_backfilled" && x.relation === "verbatim" && x.event_id === 1), JSON.stringify(e.audit));
  const rb = run("rollback", null, ["--backup", a.data.backup]);
  ok("rollback 成功", rb.status === 0 && rb.data?.ok === true && rb.data?.restored === 1, rb.out.slice(0, 200));
  ok("回滚后锚点消失", !JSON.parse(readFileSync(target.file, "utf8")).source.source_ref, "锚点残留");
}

rmSync(TMP, { recursive: true, force: true });
console.log("\n" + (failures.length ? "FAIL " + failures.length : "PASS") + " — " + passed + " 项通过");
if (failures.length) { for (const f of failures) console.log("  - " + f); process.exitCode = 1; }
