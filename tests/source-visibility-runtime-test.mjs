// 运行时守卫：binaries.manifest 锁定 Node v22.12.0，sourceVisibility 必须在该运行时真正生效。
// 红灯历史（2026-12-09 链路核查）：v22.12 的 node:sqlite 无 StatementSync.iterate()（v22.13+ 才有），
// 且缺 --experimental-sqlite 旗标时模块不可用 → load() 抛错静默清空 → events.db 锚点卡在生产 MCP 检索中永久不可见。
// 本测试断言：①锚点卡在系统运行时/v22+旗标/v22 CLI 自愈三路径均可见；②加载失败必须计数（2026-11-19 fail-open 计数定案）。
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ENGINE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NODE22 = join(ENGINE, "tools", "node", "node.exe");
const CLI = join(ENGINE, "memory-cli.js");
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { cond ? pass++ : fail++; console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? " | " + extra : ""}`); };

const root = mkdtempSync(join(tmpdir(), "cp-runtime-guard-"));
const anchorHash = createHash("sha256").update("testinst\0" + "42").digest("hex").slice(0, 32);
const memoryId = "ent-runtimeguard0000000000000000-v1";
const now = new Date().toISOString();
mkdirSync(join(root, "domains", "project", "memories"), { recursive: true });
writeFileSync(join(root, "domains", "project", "memories", "ent-runtimeguard0000000000000000.json"), JSON.stringify({
  schema_version: 1, entity_id: "ent-runtimeguard0000000000000000", current_memory_id: memoryId,
  primary_domain: "project", domains: ["project"], scope: "workspace", kind: "decision", candidate_id: null,
  source: { kind: "user_said", source_ref: `events.db:cp-evt-v2:${anchorHash}` },
  created_at: now, updated_at: now,
  versions: [{ memory_id: memoryId, version: 1, state: "active", content: "运行时守卫测试卡：事件锚点可见性", content_sha256: createHash("sha256").update("运行时守卫测试卡：事件锚点可见性").digest("hex"), created_at: now, updated_at: now, confirmation: { user_confirmed: true }, supersedes_memory_id: null, superseded_by: null }],
}));
const db = new DatabaseSync(join(root, "events.db"));
db.exec("CREATE TABLE events (instance TEXT, mid TEXT, ts TEXT, content TEXT, scope TEXT, role TEXT, sensitive INTEGER, tool_calls TEXT, tool_name TEXT, source_ref TEXT)");
db.prepare("INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?,?)").run("testinst", "42", now, "原始事件正文", "workspace", "user", 0, null, null, null);
db.close();

const probe = `import(${JSON.stringify(pathToFileURL(join(ENGINE, "memory-domains.js")).href)}).then(m => { const docs = m.residentDomainDocs(process.argv[1], {}).docs; console.log(JSON.stringify(docs.map(d => d.id))); });`;
function docIds(cmd, args) {
  const r = spawnSync(cmd, [...args, "-e", probe, root], { encoding: "utf8", env: { ...process.env, CP_ROOT: root, CP_FAILOPEN_DISABLE: "1" } });
  try { return JSON.parse(r.stdout.trim().split("\n").pop()); } catch { return { error: r.stderr.slice(0, 200) }; }
}

const sys = docIds(process.execPath, []);
ok("系统运行时：锚点卡可见", Array.isArray(sys) && sys.includes(memoryId), JSON.stringify(sys).slice(0, 120));

if (existsSync(NODE22)) {
  const flagged = docIds(NODE22, ["--experimental-sqlite"]);
  ok("v22.12+旗标：锚点卡可见（.all() 兼容）", Array.isArray(flagged) && flagged.includes(memoryId), JSON.stringify(flagged).slice(0, 120));

  const search = spawnSync(NODE22, [CLI, "search", "运行时守卫测试卡", "--top", "5", "--root", root], { encoding: "utf8", env: { ...process.env, CP_FAILOPEN_DISABLE: "1" } });
  let ids = [];
  try { ids = (JSON.parse(search.stdout).results || []).map(x => x.id); } catch {}
  ok("v22.12 无旗标 CLI 自愈：锚点卡可召回", ids.includes(memoryId), search.stdout.slice(0, 100));

  const counterRoot = mkdtempSync(join(tmpdir(), "cp-runtime-counter-"));
  spawnSync(NODE22, ["-e", `import(${JSON.stringify(pathToFileURL(join(ENGINE, "lib", "source-visibility.js")).href)}).then(m => { m.sourceVisibility(process.argv[1])("events.db:cp-evt-v2:${anchorHash}", "workspace"); });`, counterRoot], { encoding: "utf8", env: { ...process.env, CP_ROOT: counterRoot } });
  let counted = false;
  try { const s = JSON.parse(readFileSync(join(counterRoot, "failopen-stats.json"), "utf8")); counted = (s["source-visibility"]?.fallbacks || 0) >= 1; } catch {}
  ok("v22 无旗标加载失败：显式计数不静默", counted);
  rmSync(counterRoot, { recursive: true, force: true });
} else {
  console.log("SKIP v22 运行时断言（tools/node/node.exe 不存在）");
}

rmSync(root, { recursive: true, force: true });
console.log(`\n${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);