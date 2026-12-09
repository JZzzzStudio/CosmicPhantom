// 权威树对账守卫（2026-12-09 点9）：①总清单↔卡库漂移接进日常体检 ②重铸失败显式计数（不静默）。
// 隔离临时根；漂移＝归档卡后不重铸，树仍含旧条目；计数＝AUTHORITY.md 为目录使 build 失败。
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ENGINE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ENGINE, "memory-cli.js");
const AUTH = join(ENGINE, "authority.js");
let pass = 0, fail = 0;
const ok = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"} ${n}${x ? " | " + x : ""}`); };
const EID = "ent-reconcile0000000000000000", MID = EID + "-v1";

function mkRoot() {
  const r = mkdtempSync(join(tmpdir(), "cp-auth-rec-"));
  for (const d of ["project", "preference", "knowledge"]) mkdirSync(join(r, "domains", d, "memories"), { recursive: true });
  const now = new Date().toISOString();
  writeFileSync(join(r, "domains/project/memories", EID + ".json"), JSON.stringify({
    schema_version: 1, entity_id: EID, current_memory_id: MID, primary_domain: "project", domains: ["project"], scope: "workspace", kind: "decision", candidate_id: null,
    source: { kind: "user_said", source_ref: "manual:reconcile-test" }, created_at: now, updated_at: now, audit: [],
    versions: [{ memory_id: MID, version: 1, state: "active", content: "对账守卫测试卡", content_sha256: "x", created_at: now, updated_at: now, confirmation: { user_confirmed: true }, supersedes_memory_id: null, superseded_by: null }],
  }));
  writeFileSync(join(r, "current-state.json"), JSON.stringify({ schemaVersion: 1, revision: 0, status: "active", objective: "", summary: "", completed: [], nextActions: [], blockers: [], decisions: [], workingFiles: [], verification: [], doNot: [], updatedAt: null, updatedBy: null, source: null }));
  return r;
}
const cli = (args, r) => spawnSync(process.execPath, [CLI, ...args, "--root", r], { encoding: "utf8", env: { ...process.env, CP_ROOT: r } });

// (b) 对账：对齐 → 漂移
const r1 = mkRoot();
spawnSync(process.execPath, [AUTH, "build", "--root", r1], { encoding: "utf8" });
let j = JSON.parse(cli(["verify"], r1).stdout);
ok("对齐时日常体检 authority.ok=true", j.authority?.ok === true, JSON.stringify(j.authority?.errors || []));
const f = join(r1, "domains/project/memories", EID + ".json");
const e = JSON.parse(readFileSync(f, "utf8")); e.versions[0].state = "archived"; writeFileSync(f, JSON.stringify(e));
j = JSON.parse(cli(["verify"], r1).stdout);
ok("归档不重铸→日常体检 authority.ok=false", j.authority?.ok === false, JSON.stringify(j.authority?.errors || []).slice(0, 100));
ok("漂移进 stale 告警（wrap-up 步1 可见）", (j.stale || []).some(s => s.includes("[authority]")));
rmSync(r1, { recursive: true, force: true });

// (a) 计数：AUTHORITY.md 为目录 → build 失败 → 归档触发 refreshAuthority 计数
const r2 = mkRoot();
mkdirSync(join(r2, "AUTHORITY.md"));
cli(["domains", "archive", "--id", MID, "--user-confirmed", "--actor", "t", "--allow-engine-write"], r2);
let counted = false;
try { const s = JSON.parse(readFileSync(join(r2, "failopen-stats.json"), "utf8")); counted = (s["authority.refresh"]?.fallbacks || 0) >= 1; } catch {}
ok("重铸失败显式计数 authority.refresh（不静默）", counted);
rmSync(r2, { recursive: true, force: true });

console.log(`\n${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);