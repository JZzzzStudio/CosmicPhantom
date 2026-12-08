# Changelog

## 1.02 — 2026-12-04

主题：项目待办成为一等实体，开工时由系统带出。

### Added

- 项目待办实体化：`todo-view.js` 把 project 域实体解析成计数、P0 焦点、父子树与异常报告
- `lib/todo-render.js`：带预算的待办段渲染；超预算先砍焦点，计数与全量指针必留
- 注入链带出待办：身份卡新增 `<todo-state>`；`update-snapshot` 把同一段写进 AGENTS.md 快照
- `scripts/import-backlog-todos.mjs`：把 `pro/cp-backlog` 台账落成 project 域实体（dry-run 默认）
- 宿主扩展 `host-extensions/cp-context-inject.mjs`：`before_agent_start` 注入身份卡与恢复胶囊（保留，当前宿主未接）
- `scripts/install-host-extensions.cjs --pi`：安装到 Pi 扩展目录

### Changed

- `inject --report/--verify` 口径与真实注入一致：身份卡不再重复计入状态块（5561→3196B），预算告警不再虚高
- 身份卡预算新增 `todo` 段（420B），待办段在状态块之后、收尾义务之前

### Fixed

- 测试沙箱清单跟随层 5 删除：去掉 `link-graph.js` / `graph-refine.js` / `graph-edges.js`，补 `lib/state-render.js`

### Known

- 标题字段加权（`CP_TITLE_WEIGHT`）默认关闭：同集 heldout MRR .8333→.75、nDCG .6399→.5377，不达门槛
- 恢复胶囊仍无宿主链路；其状态内容当前由 AGENTS.md 快照承载

## 1.01 — 2026-12-03

首个按对外版本号发布的版本。版本号统一用两位次版本格式：1.01、1.02，下一版是 1.03；不使用 1.0.x 写法。规则见 [docs/RELEASES.md](docs/RELEASES.md)。

### Added

- npm 发布入口 `cosmic-phantom`：`install` / `status` / `remove` / `verify`，通过标准安装器 `add-mcp` 覆盖 25 个宿主
- 安装器写前备份、只合并 `cosmic-phantom`、写后回读、失败回滚、实拉 17 工具校验
- README 2.0：banner、架构图、演示 GIF、社交预览、中英双语同结构
- `docs/CLI.md` 命令参考、`docs/RELEASES.md` 版本规则、`VERSION` 对外版本
- 迁移实体来源引用：`source_ref` 回退 `legacy:<旧号>`，不再返回 `null`

### Changed

- 一个实例 = 一个项目：删除项目身份层与状态分片，项目边界就是实例根目录
- 状态渲染收敛到唯一实现，注入只保留一份门禁与状态
- 收尾链固定为 6 步；`update-snapshot` 等运行时脚本纳入部署清单
- 语义索引未覆盖三域时只报一条状态，不再刷多条噪声

### Fixed

- `wrap-up` 删除账本后残留未定义变量，六步走完即崩溃
- `index` 按可见性过滤导致 `indexDrift` 永久为 true，收尾第 1 步无法通过
- `update-snapshot` 不在部署清单，实例长期使用旧快照逻辑
- verify 仍提示已删除的 `view refresh` / `relink` 命令

### Removed

- 离线反思、标签治理、关系图 / 主题树、旧账本工具及其测试
- 已下线的派生导航与旧部署清单
- 相关代码与验收点见 `attic/layer5-20261203` 与实例停放清单

### Verification

- 全量 CI 通过；`verify:relay` 17/17
- 插件生命周期 94/94；安装器 25/25；文档一致性 43/43
- 真实例部署后 `wrap-up --skip-state` 六步通过
- npm `cosmic-phantom@1.0.1` 已发布，`npx` 全新环境实测 17 工具