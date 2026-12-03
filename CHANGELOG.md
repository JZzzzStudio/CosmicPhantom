# Changelog

## 1.01 — 2026-12-03

首个按对外版本号发布的版本。内部 semver 为 `1.0.1`，后续 1.02 / 1.03 对应 `1.0.2` / `1.0.3`，规则见 [docs/RELEASES.md](docs/RELEASES.md)。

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