# 从空实例确认、找回并纠正一条记忆

在仓库根目录运行，需 Node.js 22.5 或更新版本。

```sh
npm run demo:memory
```

演示使用临时实例和虚构偏好，逐项断言结果，结束时清理。检索使用 `--bm25-only`，只跑本地关键词检索，无需向量模型和宿主接入。

## 手动复跑

以下是 Bash 命令。在仓库根目录执行。每条命令都明确指向新建的演示实例。

```bash
export CP_DEMO_ROOT="$(mktemp -d)"
node -e 'const e={source_instance:"cp-demo",source_id:"reply-format-1",revision:1,session_id:"cp-demo-initial",role:"user",content:"我的偏好是：周报格式使用表格。",ts:"2026-01-01T12:00:00.000Z",source_kind:"manual",source_ref:"manual:reply-format-1",scope:"global"};require("node:fs").writeFileSync(process.argv[1], JSON.stringify(e)+"\n","utf8")' "$CP_DEMO_ROOT/input.jsonl"
node --experimental-sqlite events.js ingest-normalized --input "$CP_DEMO_ROOT/input.jsonl" --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js candidate distill-events --three-domains --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js candidate distill-events --three-domains --apply --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js domains candidate list --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js search "周报格式" --bm25-only --root "$CP_DEMO_ROOT"
```

提纯预演显示 `wouldCreate: 1`，实际提纯后待审列表出现一条未归类候选。此时默认检索结果为空。复制候选 ID 到 `CP_CANDIDATE_ID`。先归类，再查看候选内容和来源摘要，确认预览内容符合预期后才运行确认命令。

```bash
CP_CANDIDATE_ID='替换成候选 ID'
node --experimental-sqlite memory-cli.js domains candidate classify --id "$CP_CANDIDATE_ID" --domain preference --user-confirmed --actor demo-user --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js domains candidate show --id "$CP_CANDIDATE_ID" --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js domains candidate confirm --id "$CP_CANDIDATE_ID" --user-confirmed --actor demo-user --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js search "周报格式" --bm25-only --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js domains candidate source --id "$CP_CANDIDATE_ID" --expand --root "$CP_DEMO_ROOT"
```

检索现在返回「周报格式使用表格」，并标明偏好域、全局作用域和来源指针。显式展开来源可以看到当初入账的原话。复制检索命中的 `id` 到 `CP_OLD_MEMORY_ID`，再确认纠错。

```bash
CP_OLD_MEMORY_ID='替换成旧版本 ID'
node --experimental-sqlite memory-cli.js domains correct --id "$CP_OLD_MEMORY_ID" --content "周报格式使用项目符号。" --user-confirmed --actor demo-user --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js search "周报格式" --bm25-only --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js domains memory show --id "$CP_OLD_MEMORY_ID" --root "$CP_DEMO_ROOT"
```

同一条搜索只返回「周报格式使用项目符号」。按旧卡号查看仍能看到原文，状态为 `superseded`（已被替代），并指向新版本。新版沿用原始事件指针作为历史来源，纠错内容和确认记录位于新版记忆中。手动实例可保留供查证，也可在演示后删除临时目录。
