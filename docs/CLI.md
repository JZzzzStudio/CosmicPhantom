# 命令参考

所有命令都接受 `--root <实例目录>`；省略时使用 `~/.cosmic-phantom`。涉及 SQLite 的命令需要 `--experimental-sqlite`。

## 健康检查

```bash
node --experimental-sqlite memory-cli.js verify --root <实例>
node --experimental-sqlite events.js status --root <实例>
node resume-context.js render --root <实例>
```

`verify` 检查字段、来源覆盖、索引漂移、隐私出口、队列积压和 fail-open 计数。`resume-context render` 输出恢复胶囊，包含当前状态与省略行。

## 检索与注入

```bash
node --experimental-sqlite memory-cli.js search "查询词" --top 5 --root <实例>
node --experimental-sqlite inject.js --root <实例> --hint "当前任务"
```

三域显式检索：

```bash
node --experimental-sqlite memory-cli.js domains search --query "查询词" --domain project --root <实例>
node --experimental-sqlite memory-cli.js domains search --query "查询词" --cross-domain --root <实例>
```

## 候选：创建、预览、确认

```bash
# 创建待审候选（不会直接生效）
node --experimental-sqlite memory-cli.js add "待审内容" \
  --scope workspace --source-ref 'manual:example' --kind decision --root <实例>

# 三域候选
node --experimental-sqlite memory-cli.js domains candidate list --root <实例>
node --experimental-sqlite memory-cli.js domains candidate classify \
  --id <候选id> --domain project --user-confirmed --actor user --root <实例>
node --experimental-sqlite memory-cli.js domains candidate preview --id <候选id> --root <实例>
node --experimental-sqlite memory-cli.js domains candidate confirm \
  --id <候选id> --preview-hash <hash> --user-confirmed --actor user --root <实例>
```

确认前检索不到候选；预览失效时整批拒绝。

## 纠错与直接激活

```bash
# 纠错：先预览，再用同一版本 + 哈希提交
node --experimental-sqlite memory-cli.js domains correct \
  --id <current-version> --content "更正后的内容" --preview --root <实例>
node --experimental-sqlite memory-cli.js domains correct \
  --id <current-version> --content "更正后的内容" \
  --preview-hash <hash> --user-confirmed --actor user --root <实例>

# 复查旧版本是否已停止参与检索
node --experimental-sqlite memory-cli.js domains correct --verify --id <new-version> --root <实例>
```

用户明确要求立即写入时：

```bash
node --experimental-sqlite memory-cli.js domains activate \
  --content "立即写入的内容" --domain preference --scope global \
  --source-ref 'manual:example' --preview --root <实例>
node --experimental-sqlite memory-cli.js domains activate \
  --content "立即写入的内容" --domain preference --scope global \
  --source-ref 'manual:example' --preview-hash <hash> \
  --user-confirmed --actor user --root <实例>
```

## 事件与导入

```bash
node --experimental-sqlite events.js poll --db <state.db> --root <实例>
node --experimental-sqlite events.js project --root <实例>
node --experimental-sqlite events.js export --out <目录> --root <实例>
```

## MCP 安装器

```bash
npx cosmic-phantom install --root <实例> --agent <agent-id>
npx cosmic-phantom status  --root <实例> --agent <agent-id>
npx cosmic-phantom verify  --root <实例>
npx cosmic-phantom remove  --root <实例> --agent <agent-id>
```

安装后必须彻底重启宿主；已有会话不会热加载 MCP。安装器源码在 [`npm/`](../npm/)。

## 回归测试

```bash
npm test
npm run test:memory-domains
npm run installer:test
```

`npm test` 是引擎全量回归；`installer:test` 会安装 npm 包依赖并跑安装器验收。