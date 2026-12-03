// tests/domain-source-ref-test.mjs — 迁移实体的来源引用必须可追溯（2026-12-03）
// 背景：跨 Agent 验收中，recall/list 返回 source_ref 与 original_source_ref 均为 null；
//   实体文件里其实有 source.kind=legacy_migration + legacy_id + legacy_source。
//   检索输出只取了 original_event_ref（仅标准事件锚），把迁移来源整个丢了。
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { activeDomainDocs, listMemorySummaries } from "../memory-domains.js";

const root = mkdtempSync(join(tmpdir(), "cp-domain-source-"));
const dir = join(root, "domains", "project", "memories");
mkdirSync(dir, { recursive: true });

function writeEntity(entity) {
  writeFileSync(join(dir, `${entity.entity_id}.json`), JSON.stringify(entity, null, 2) + "\n");
}

const legacy = {
  schema_version: 1, entity_id: "ent-legacy", primary_domain: "project", domains: ["project"], scope: "workspace",
  source: { kind: "legacy_migration", legacy_id: "20260101-0001", legacy_source: "distilled/2026-01-01.md" },
  current_memory_id: "ent-legacy-v1",
  versions: [{ memory_id: "ent-legacy-v1", version: 1, state: "active", content: "旧迁移卡：周报用表格", content_sha256: "x" }],
  audit: [],
};
writeEntity(legacy);

let passed = 0;
const failures = [];
function ok(name, cond, detail = "") {
  if (cond) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failures.push(name); console.log(`  ✗ ${name}${detail ? " — " + detail : ""}`); }
}

const docs = activeDomainDocs(root);
const legacyDoc = docs.find((d) => d.meta.entity_id === "ent-legacy");
ok("迁移实体进入检索文档集", Boolean(legacyDoc), `docs=${docs.length}`);
ok("迁移实体输出 legacy 来源引用", legacyDoc?.meta.source_ref === "legacy:20260101-0001", legacyDoc?.meta.source_ref);
ok("迁移实体输出 source_kind", legacyDoc?.meta.source_kind === "legacy_migration", legacyDoc?.meta.source_kind);
ok("迁移实体保留完整 source 对象", legacyDoc?.meta.source?.legacy_source === "distilled/2026-01-01.md");

const sums = listMemorySummaries(root, { cross_domain: true });
const legacySum = sums.find((s) => s.entity_id === "ent-legacy");
ok("list_memories 迁移实体同样可追溯", legacySum?.source_ref === "legacy:20260101-0001", legacySum?.source_ref);
ok("list_memories 输出 source_kind", legacySum?.source_kind === "legacy_migration", legacySum?.source_kind);

console.log(failures.length ? `\nFAIL — ${failures.length} 项未通过` : `\nPASS — ${passed} 项通过`);
process.exit(failures.length ? 1 : 0);