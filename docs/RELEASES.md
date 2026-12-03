# 版本规则

CP 对外使用两位序号：**1.01、1.02、1.03……**

npm、`package.json` 和 Git tag 必须使用合法 semver，映射如下：

| 对外显示 | package/npm | Git tag |
|---|---|---|
| 1.01 | `1.0.1` | `v1.0.1` |
| 1.02 | `1.0.2` | `v1.0.2` |
| 1.03 | `1.0.3` | `v1.0.3` |

原因：`1.01` 不是合法 semver，npm 会直接拒绝发布。对外文案、README、Release 标题使用两位序号；工具链使用三位 semver。

升级时同步更新：

- 根 `package.json`
- `npm/package.json` 与 `npm/package-lock.json`
- `plugin/plugin.json`、`plugin/engine/package.json`
- `plugin/lib/config.cjs`、`plugin/lib/state.cjs` 的默认版本
- `VERSION`（对外显示）
- README / Release 说明
