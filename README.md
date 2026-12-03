<p align="center">
  <img src="docs/assets/banner.svg" alt="Cosmic Phantom — local-first, confirmation-gated memory for AI agents" width="100%">
</p>

<p align="center">
  <b>让 Agent 记住该记的，记错后真正改过来。</b><br>
  本地优先 · 确认后生效 · 可回放 · 可审计
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522.5-339933?logo=node.js&logoColor=white" alt="Node >= 22.5">
  <img src="https://img.shields.io/badge/MCP-17%20tools-5eead4" alt="MCP: 17 tools">
  <img src="https://img.shields.io/badge/data-local--only-111a30" alt="Data stays local">
</p>

<p align="center">中文 · <a href="README.en.md">English</a></p>

---

## 30 秒看懂

- **原始证据先落库**：每条会话先进入 `events.db`，可回放、可导出、不改写。
- **候选不生效**：提取出来的内容待在 `candidates/`，用户确认后才进入活跃记忆。
- **答案能回到原话**：检索结果带 `source_ref`，能回到记忆卡、日志和原始事件。

| 没有 CP | 有 CP |
|---|---|
| 新会话重新交代已经决定过的事 | 接力状态和已确认记忆自动恢复 |
| 一次临时说法被当成长期事实 | 候选先隔离，确认后才生效 |
| 记错了只能反复纠正 | 纠错绑定当前版本，旧版本停止参与检索 |
| 说不清 Agent 为什么这么答 | 每个结果都能展开到来源 |

<p align="center">
  <img src="docs/assets/demo.gif" alt="Cosmic Phantom demo: 13 checks" width="80%">
</p>

## 它解决什么问题

长期使用 Agent 的人都会遇到同一组问题：上下文窗口会丢，摘要会漂，临时说法会被当成决定，旧结论会继续误导新任务。

CP 不是“让 Agent 多记一点”，而是把长期记忆拆成三层，并给每一层明确边界：

1. **证据层**：原始事件，只追加，可重放。
2. **候选层**：从证据里提取的内容，默认不生效。
3. **活跃层**：用户确认过的记忆，有版本、有来源、可纠错。

## 怎么工作

<p align="center">
  <img src="docs/assets/architecture.svg" alt="Cosmic Phantom architecture" width="100%">
</p>

```text
Agent
  ↓ MCP / CLI / hooks
events.db（原始事件）
  ↓ 可重放投影
daily/（按日期的工作日志）
  ↓ 提取
candidates/（待确认，不参与默认检索）
  ↓ 用户确认
domains/（project / preference / knowledge）
  ↓ 检索 + 证据准入
有界注入（身份卡 / 恢复胶囊 / 相关记忆）
```

三个域默认这样使用：

| 域 | 默认范围 | 用途 |
|---|---|---|
| `project` | `workspace` | 当前项目目标、决定、阻塞、下一步 |
| `preference` | `global` | 跨项目偏好、回复风格、长期规则 |
| `knowledge` | 显式检索 | 资料、引用、领域知识 |

## 快速开始

前提：Node.js 22.5+、Git。没有 GPU 也能用；本地向量是可选增强，缺省走词法检索。

```bash
git clone https://github.com/JZzzzStudio/cosmic-phantom.git
cd CosmicPhantom
npm run demo:memory
```

演示只用合成数据，结束后清理临时实例，不写你的真实目录。逐步说明见 [首条记忆演示](docs/FIRST-MEMORY.md)。

### 接入你的 Agent

CP 是标准 MCP 服务器。安装器会把启动命令注册到宿主，并验证真的拉起了 17 个工具：

```bash
npx cosmic-phantom install --root <实例目录> --agent <agent-id>
npx cosmic-phantom verify --root <实例目录>
```

- 宿主矩阵由 [`add-mcp`](https://www.npmjs.com/package/add-mcp) 维护，覆盖 Claude Code、Codex、Cursor、VS Code、Windsurf、Cline 等 25 个宿主
- 安装器会先备份配置，只合并 `cosmic-phantom` 一条，写后回读，失败自动回滚
- 安装完成后必须**彻底退出宿主并重新启动**；已有会话不会热加载 MCP
- 安装器源码在 [`npm/`](npm/)，npm 包尚未发布时可直接在 `npm/` 下运行 `node cli.cjs`

如果你只需要手动配置，MCP 启动命令是：

```bash
<node> --experimental-sqlite <实例>/resources/mcp-server/index.js --root <实例>
```

## 三个硬保证

### 1. 确认门

候选确认前不会进入默认检索、注入或身份卡：

```text
store_memory → candidate（pending）
preview_candidate_confirmation → previewHash
confirm_candidates(previewHash, userConfirmed=true) → active
```

确认前检索为 0 命中，确认后才命中；预览失效时整批拒绝，不做部分写入。

### 2. 来源可追溯

检索结果带来源字段：

```json
{
  "id": "ent-...-v1",
  "source_ref": "legacy:20260811-0018",
  "source_kind": "legacy_migration",
  "source": { "legacy_source": "distilled/2026-08-11.md" }
}
```

标准事件锚是 `events.db:cp-evt-v2:<hash>`；迁移卡回退到旧号或旧路径，不返回 `null` 蒙混。

### 3. 失败显式

`verify` 会检查卡片字段、来源覆盖、索引漂移、隐私出口、队列积压和 fail-open 计数。失败路径必须留下原因，不能把“没建”报成“正常”，也不能把“降级”报成“成功”。

```bash
node --experimental-sqlite memory-cli.js verify --root <实例目录>
```

## 数据在哪

所有数据都在实例目录里，默认 `$HOME/.cosmic-phantom`：

| 路径 | 角色 | 能否重建 |
|---|---|---|
| `events.db` | 原始事件真源 | 否，长期保留 |
| `daily/` | 日期投影 | 是，从事件重放 |
| `candidates/` | 待确认候选 | 否，保留审阅记录 |
| `domains/` | 活跃记忆（三域） | 否，受控演化 |
| `memories/` | 旧版活跃记忆，只读兼容 | 迁移后不再新增 |
| `current-state.json` | 接力状态 | 否，revision 保护 |
| `embedding-db/` | 可选向量资源 | 是，可缺省 |

`daily/`、索引和向量不是新的事实来源，不能反向覆盖原始事件或未确认记忆。

## 🔒 隐私与私有实例

- 公开仓只含代码、文档、合成样例和脱敏数字，不含个人会话、实例数据库或凭据
- 热路径默认不调用云端模型；本地向量缺失时回退词法检索，并报告降级
- 敏感原文默认保留在本地，可显式撤回；导出默认不复活已脱敏内容
- 需要把实例绑定到私有仓时，可启用本机票据（机器、Agent、有效期）；未认证只读
- 票据防的是未认证 Agent 写入，不防本机操作系统用户

### 私有实例（可选）

公开实例默认不要求 GitHub 身份。需要把实例绑定到私有仓时，在实例根启用 `.cp/private.json`：

```bash
node --experimental-sqlite memory-cli.js auth login   --repo <owner/repo> --owner <github-id> --agent <agent-id> --root <实例>
```

之后写命令、MCP 写工具和数据同步都会核验本机票据（机器、Agent、有效期）；换 Agent、换机器、过期或任何同步前都要重验。未认证只读，默认不启用私有标记。票据防的是未认证 Agent 写入，不防本机操作系统用户。

## ⚠️ 当前限制

- 单人本地系统，不是多租户权限系统；`scope` 是内容作用域，不是账号权限
- 默认检索是 BM25；混合检索未设为默认。实测召回无提升、p95 增加 154%，复议门槛写在评测报告里
- `agent` 专属作用域尚未实现，当前只有 `global` / `workspace`
- 规模验证到 275 个实体 / 81 张活跃卡；上千张卡未测
- 宿主接入依赖 MCP 配置与重启；只存数据库/只能 UI 配置的宿主需要手动接入
- 三域迁移保证实体搬移、来源和回滚记录，不等于逐卡正文复核

## 文档

| 目标 | 文档 |
|---|---|
| 首条记忆闭环 | [docs/FIRST-MEMORY.md](docs/FIRST-MEMORY.md) |
| 数据模型与不变量 | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| 产品设计与完成标准 | [docs/PRODUCT-DESIGN.md](docs/PRODUCT-DESIGN.md) |
| 宿主接入契约 | [docs/AGENT-CONFIG.md](docs/AGENT-CONFIG.md) |
| 命令参考 | [docs/CLI.md](docs/CLI.md) |
| 术语表 | [docs/TERMINOLOGY.md](docs/TERMINOLOGY.md) |
| 目录与联动 | [DIRECTORY-MAP.md](DIRECTORY-MAP.md) |
| 安全与隐私 | [SECURITY.md](SECURITY.md) |
| 参与贡献 | [CONTRIBUTING.md](CONTRIBUTING.md) |

## License

引擎代码采用 MIT。个人实例数据、私有仓库和未公开的实例内容不随代码仓分发。