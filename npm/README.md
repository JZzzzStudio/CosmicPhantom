# cosmic-phantom

Cosmic Phantom 的 MCP 注册安装器。它只做一件事：把已存在的 CP 实例注册到你正在用的编码 Agent，并验证注册结果。

CP 本体是本地优先的记忆引擎；本包不携带实例数据，也不会上传任何内容。

## 前提

先有一个 CP 实例目录，里面至少包含：

```text
<实例>/
  resources/mcp-server/index.js
  events.db            或 domains/ / current-state.json
  tools/node/node.exe  可选；没有则用当前 Node
```

## 安装

```bash
npx cosmic-phantom install --root <实例目录> --agent <agent-id>
```

常用参数：

| 参数 | 说明 |
|---|---|
| `--agent <id>` | 目标 Agent，可重复；`--all` 安装到所有检测到的 Agent |
| `--local` / `--global` | 项目级或用户级配置；默认用户级 |
| `--cwd <目录>` | 项目级配置的工作目录 |
| `--dry-run` | 只打印将写入的配置，不落盘 |
| `--json` | 机器可读输出 |

不传 `--agent` 时：只检测到一个 Agent 就直接用它；检测到多个会列出并退出，要求显式选择。

## 验证

```bash
npx cosmic-phantom verify --root <实例目录>
```

它会用配置里的真实命令拉起 MCP，要求 `get_current_state`、`recall_memory`、`store_memory`、`list_candidates`、`preview_candidate_confirmation`、`confirm_candidates` 全部存在。

## 查看与移除

```bash
npx cosmic-phantom status --root <实例目录> --agent <agent-id>
npx cosmic-phantom remove --root <实例目录> --agent <agent-id>
```

## 安全与回滚

- 写配置前先备份到 `<配置>.bak-<时间戳>`
- 只合并 `mcpServers.cosmic-phantom`，其他服务器原样保留
- 写后回读；如果宿主配置里读不到 `cosmic-phantom`，自动用备份回滚
- `remove` 同样先备份，并保留其他服务器

## 发布

```bash
cd npm
npm install
npm test
npm pack          # 生成 tarball
npm publish --access public   # 需要 npm 凭据，未执行
```

## 重启

MCP 配置在宿主启动时加载。安装完成后必须**彻底退出宿主并重新启动**；已存在的会话不会热加载。新会话里再检查工具列表。

## 支持的 Agent

由 [`add-mcp`](https://www.npmjs.com/package/add-mcp) 维护宿主矩阵（Claude Code、Codex、Cursor、VS Code、Windsurf、Cline 等 25 个）。本包不逐家硬编码路径；不支持的宿主会明确报错，不会写无效文件。

## 退出码

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 2 | 参数错误或目标不是 CP 实例 |
| 3 | 缺少 `add-mcp` 依赖 |
| 4 | 配置写入失败 |
| 5 | MCP 启动校验失败 |

## License

MIT