// 状态内容纪律守卫（2026-12-09 P-K；摘要经用户放开到 1000 字）：超限截断显式标记不拒收。
// summary 字符制 1000 字（用户 2026-12-09 放开，只摘要）；objective/doneWhen/verifyCmd 字节制。
import { updateCurrentState, emptyState } from "../current-state.js";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let pass = 0, fail = 0;
const ok = (n, c, x = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"} ${n}${x ? " | " + x : ""}`); };
const B = s => Buffer.byteLength(String(s), "utf8");
const C = s => Array.from(String(s)).length;
const root = mkdtempSync(join(tmpdir(), "cp-discipline-"));
writeFileSync(join(root, "current-state.json"), JSON.stringify(emptyState(), null, 2));

// 摘要：字符制 1000 字
const r1 = updateCurrentState(root, { summary: "超".repeat(1200) }, { expectedRevision: 0, actor: "t" });
ok("摘要超限不拒收（revision+1）", r1.revision === 1);
ok("摘要截断≤1000字", C(r1.summary) <= 1000, C(r1.summary) + "字");
ok("摘要截断显式标记...", r1.summary.endsWith("..."));
const r2 = updateCurrentState(root, { summary: "汉".repeat(1000) }, { expectedRevision: 1, actor: "t" });
ok("摘要恰1000字不截断", r2.summary === "汉".repeat(1000));
const r3 = updateCurrentState(root, { summary: "汉".repeat(1001) }, { expectedRevision: 2, actor: "t" });
ok("摘要1001字截断≤1000", C(r3.summary) <= 1000 && r3.summary.endsWith("..."));
const r4 = updateCurrentState(root, { summary: "a".repeat(1000) }, { expectedRevision: 3, actor: "t" });
ok("英文摘要1000字符不截断（字符制中英同权）", r4.summary === "a".repeat(1000));
const r5 = updateCurrentState(root, { summary: "短结论。见pro/x.md" }, { expectedRevision: 4, actor: "t" });
ok("限内摘要原样保留", r5.summary === "短结论。见pro/x.md");

// 目标/完成判定：字节制不变
const r6 = updateCurrentState(root, { objective: "目".repeat(150) }, { expectedRevision: 5, actor: "t" });
ok("目标截断≤250B＋标记", B(r6.objective) <= 250 && r6.objective.endsWith("..."), B(r6.objective) + "B");
const r7 = updateCurrentState(root, { doneWhen: "验".repeat(100) }, { expectedRevision: 6, actor: "t" });
ok("完成判定截断≤240B", B(r7.doneWhen) <= 240 && r7.doneWhen.endsWith("..."));

rmSync(root, { recursive: true, force: true });
console.log(`\n${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);