# 从空实例确认、找回并纠正一条记忆

在仓库根目录运行，需 Node.js 22.5 或更新版本。

```sh
npm run demo:memory
```

演示使用临时实例和虚构偏好，逐项断言结果，结束时清理。检索使用 `--bm25-only`，只跑本地关键词检索，无需向量模型和宿主接入。

运行 `npm run test:task-consumption` 可检查打包版的四个入口。搜索、注入、带查询的召回和 MCP `recall_memory` 用同一个关键词，分别查询待审、确认和纠错三个阶段。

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

提纯预演显示 `wouldCreate: 1`，实际提纯后待审列表出现一条未归类候选。此时默认检索结果为空。复制候选 ID 到 `CP_CANDIDATE_ID`。先归类，再预览将写入的内容和来源。用户确认预览后，将返回的哈希填入 `CP_CONFIRM_HASH`，再执行确认。

```bash
CP_CANDIDATE_ID='替换成候选 ID'
node --experimental-sqlite memory-cli.js domains candidate classify --id "$CP_CANDIDATE_ID" --domain preference --user-confirmed --actor demo-user --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js domains candidate preview --id "$CP_CANDIDATE_ID" --root "$CP_DEMO_ROOT"
```

```bash
CP_CONFIRM_HASH='替换成候选预览返回的哈希'
node --experimental-sqlite memory-cli.js domains candidate confirm --id "$CP_CANDIDATE_ID" --preview-hash "$CP_CONFIRM_HASH" --verify-query "周报格式" --user-confirmed --actor demo-user --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js search "周报格式" --bm25-only --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js domains candidate source --id "$CP_CANDIDATE_ID" --expand --root "$CP_DEMO_ROOT"
```

检索现在返回「周报格式使用表格」，并标明偏好域、全局作用域和来源指针。显式展开来源可以看到当初入账的原话。复制检索命中的当前版本 `id` 到 `CP_OLD_MEMORY_ID`，先预览纠错。用户确认后，使用相同的版本 ID 和内容提交，并带上这次纠错预览返回的哈希。

```bash
CP_OLD_MEMORY_ID='替换成当前版本 ID'
node --experimental-sqlite memory-cli.js domains correct --id "$CP_OLD_MEMORY_ID" --content "周报格式使用项目符号。" --preview --root "$CP_DEMO_ROOT"
```

```bash
CP_CORRECT_HASH='替换成纠错预览返回的哈希'
node --experimental-sqlite memory-cli.js domains correct --id "$CP_OLD_MEMORY_ID" --content "周报格式使用项目符号。" --preview-hash "$CP_CORRECT_HASH" --verify-query "周报格式" --user-confirmed --actor demo-user --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js search "周报格式" --bm25-only --root "$CP_DEMO_ROOT"
node --experimental-sqlite memory-cli.js domains memory show --id "$CP_OLD_MEMORY_ID" --root "$CP_DEMO_ROOT"
```

同一条搜索只返回「周报格式使用项目符号」。按旧卡号查看仍能看到原文，状态为 `superseded`（已被替代），并指向新版本。新版沿用原始事件指针作为历史来源，纠错内容和确认记录位于新版记忆中。手动实例可保留供查证，也可在演示后删除临时目录。

## 写入恢复

确认和纠错可用 `--verify-query` 指定一个稳定的任务关键词。常驻记忆走默认关键词检索，其它组合按记忆本身的分区和作用域检索。回执中的 `retrieval_verification` 记录关键词和实际检索方式。若返回 `RETRIEVAL_VERIFICATION_FAILED` 且 `write_state` 为 `committed`，可以核对环境和关键词后重新搜索。也可沿用原预览重试确认，或用新卡号运行 `domains correct --verify --id <新卡号> --verify-query <关键词>` 补验。

如果确认返回 `CONFIRMATION_AUDIT_PENDING`，记忆已经生效。排除回执里的文件写入错误后，原样重跑 `domains candidate confirm`，沿用原候选 ID 和原预览哈希。若进程中断留下 `.memory-domains.lock`，先核实锁内记录的进程已退出，再移除该实例的锁文件并重试。

如果纠错返回 `VERIFICATION_FAILED` 和 `write_state: committed`，新版已经写入。把回执中的新版本 ID 填入 `CP_NEW_MEMORY_ID`，单独补跑检索验证。

```bash
CP_NEW_MEMORY_ID='替换成新版本 ID'
node --experimental-sqlite memory-cli.js domains correct --verify --id "$CP_NEW_MEMORY_ID" --root "$CP_DEMO_ROOT"
```

## 手动添加与直接激活

顶层 `add "内容" --scope <scope> --source-ref 'manual:<id>'` 创建待审、未归类候选，传入的作用域和来源会保留。旧参数 `--source` 仍可作为 `--source-ref` 的别名。候选按上面的流程归类、预览和确认。

只有用户原本就明确要求立即写入活跃记忆时，才使用单独的 `domains activate --content ... --domain ... --scope ... --source-ref 'manual:<id>' --preview`。来源也可填写现有的用户事件锚点。核对预览后，沿用相同的内容、域、作用域和来源，将 `--preview` 换成 `--preview-hash <hash> --user-confirmed --actor <id>`。确认必须以该用户最初的明确请求为依据。
