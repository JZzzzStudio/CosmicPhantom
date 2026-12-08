<div align="center">
  <img src="docs/assets/hero-banner.jpg" width="100%" alt="Cosmic Phantom — 让 Agent 记住该记的，记错后真正改过来">
  <h1>Cosmic Phantom</h1>
  <p><b>让 Agent 记住该记的，记错后真正改过来。</b></p>
  <p>
    <a href="docs/RELEASES.md"><img src="https://img.shields.io/badge/version-1.02-5B8DEF?style=flat-square" alt="version 1.02"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-7A5CFA?style=flat-square" alt="MIT"></a>
    <img src="https://img.shields.io/badge/node-22.5%2B-5B8DEF?style=flat-square" alt="Node 22.5+">
    <img src="https://img.shields.io/badge/local--first-yes-7A5CFA?style=flat-square" alt="local first">
    <img src="https://img.shields.io/badge/LLM--free-hot--path-22D3EE?style=flat-square" alt="hot path LLM-free">
  </p>
  <p><a href="README.en.md">English</a> · <a href="docs/AGENT-CONFIG.md">接入指南</a> · <a href="docs/ARCHITECTURE.md">架构</a> · <a href="docs/RELEASES.md">版本规则</a></p>
</div>

---

新会话开场，又得把定好的事重新交代一遍？Agent 把一句临时说法、一个误解或一条过期决策带进下一次工作，你只能反复纠正同一个错？

Cosmic Phantom（CP）是一个**本地优先的单人记忆引擎**：长期记忆**生效前可确认、出错后可纠正**，并验证旧内容不再继续误导。它不绑定任何主流 Agent——换宿主、换模型、压缩上下文，该记住的事仍在。

## 🧭 30 秒看懂

```mermaid
flowchart LR
    A["你说一次"] --> B["CP 保守提纯成候选"]
    B --> C["你明确确认"]
    C --> D["下次开工自动带上"]
    C -.-> E["纠正后旧版立刻停用"]
    classDef you fill:#E8F0FE,stroke:#5B8DEF,color:#1A3E72
    classDef gate fill:#F3E8FD,stroke:#7A5CFA,color:#3B1A6B
    classDef mem fill:#E6F4EA,stroke:#34A853,color:#0D3B1E
    class A,C you
    class B,E gate
    class D mem
```

## ✨ 它解决什么

| 你遇到的 | CP 怎么做 |
|---|---|
| 跨会话遗忘 | 目标、下一步、阻塞存在 CP 里；接上 MCP 或宿主适配层后，新会话开场自动带出接力状态。 |
| 记忆越堆越乱 | 候选先隔离，你明确确认后才成为活跃记忆；未确认内容不会悄悄影响 Agent。 |
| 纠正了还出现 | 纠正后旧版本标为被取代，并沿来源与版本关系验证它不再作为有效结果出现。 |
| 不知道 Agent 在想什么 | 每条结果都能回溯到记忆卡、工作日志和原始事件。 |
| 模型不可靠 | 热路径只用确定性词法检索，不调用在线模型；可选向量层缺失时显式降级。 |
| 出错后难排查 | 格式、来源覆盖、派生层漂移、隐私出口、降级统计、最近成功摄取时间，都有检查入口。 |

## 🧱 三条硬规则

- **确认门**：候选与活跃记忆物理分离；没确认的不进检索，也不进注入。
- **单一真源**：`AUTHORITY.md` 权威树是唯一对 Agent 的权威产物；接入端只连 CP，不自留记忆副本。
- **失败显式化**：回退、缺件、低证据、冲突都报出来，不装成成功。

<details>
<summary>还有两条</summary>

- **原始记录优先**：`events.db` 只追加事件或审计墓碑，正常流程不改写原始行。
- **热路径零 LLM**：检索与注入不调用在线模型。

</details>

## 🚀 快速开始

前提：Node.js 22.5+、Git。GPU 不是必需条件。

```bash
git clone https://github.com/JZzzzStudio/CosmicPhantom.git CosmicPhantom
cd cosmic-phantom
npm install

node --experimental-sqlite memory-cli.js verify --root .   # 代码仓自检，不带入个人数据
npm test                                                   # 核心测试

node --experimental-sqlite memory-cli.js verify --root <CP_ROOT>   # 连接已有实例
node resume-context.js fingerprint --root <CP_ROOT>
```

<details>
<summary>宿主适配层与可选向量模型</summary>

宿主适配层在会话内摄取消息与工具调用，开工时注入现行记忆，不起后台进程；参考实现按宿主另行提供。工作进程需 Node 22.5+（含 `node:sqlite`）。实例根可用 `CP_ROOT` 指定。`inject.config.json` 的 `alwaysInject` 填本实例的 `memory_id`，这些记忆会在每个会话开工时固定注入。

向量层为可选增强：准备模型时跑 `node embed.js fetch --root <CP_ROOT>` 与 `node embed.js build --root <CP_ROOT>`；未重建或覆盖不齐时，检索显式降级回词法，不假装有语义增强。

</details>

## 🗃️ 数据分层

`AUTHORITY.md` 权威树是**唯一真源**——任何 Agent 直接读它即可全量装载当前有效事实。它由确定性脚本从已确认活跃记忆与接力状态重铸；`events.db` 是原始证据层，不直接装载；其余皆为可重建投影。

```mermaid
flowchart TB
    subgraph SRC["构建来源（事实层）"]
        M[("domains/<br/>三域活跃记忆")]
        S[("current-state.json<br/>接力状态")]
    end
    E[("events.db<br/>原始证据层")]
    A["AUTHORITY.md 权威树<br/>唯一真源 · Agent 全量装载"]
    subgraph DER["可重建派生层"]
        D["daily/ 日期投影"]
        I["memory-index.db 索引"]
        V["embedding-db 向量（可选）"]
    end
    M --> A
    S --> A
    E --> D
    E -. 证据 .-> M
    M --> I
    M -.-> V
    classDef src fill:#E8F0FE,stroke:#5B8DEF,color:#1A3E72
    classDef ev fill:#F3E8FD,stroke:#7A5CFA,color:#3B1A6B
    classDef truth fill:#E6F4EA,stroke:#34A853,color:#0D3B1E
    classDef derived fill:#F8F9FA,stroke:#9AA0A6,color:#3C4043
    class M,S src
    class E ev
    class A truth
    class D,I,V derived
    style SRC fill:#F7FAFF,stroke:#5B8DEF,color:#1A3E72
    style DER fill:#FCFCFC,stroke:#9AA0A6,color:#3C4043
```

候选先落在 `candidates/unclassified/` 或 `domains/*/candidates/`，你确认后进入三域活跃记忆；拒绝也留审计。派生层不能反向覆盖原始事件或未经确认的记忆。

## 🔎 检索与证据

- **词法检索为默认**：负责明确词面、中文单字、时间、作用域、流程与规则信号；默认只检索项目域（workspace）与偏好域（global）。
- **证据准入**：排序分数不等于答案。区分 `answerable`、`low_coverage`、`no_evidence`，无证据时不给内容。
- **渐进展开**：先给记忆卡，需要时再回链工作日志与原始事件。
- **安全边界**：待确认候选、敏感原文、不适用作用域，不进入默认模型面。

## 🧠 怎么接

任何接入端只做四件事：写入统一事件、按需读取、把你确认的候选提升为活跃记忆、会话结束时提交接力状态。接入差异在适配层，不改 CP 的真源、确认门与检索契约。

| 方式 | 说明 |
|---|---|
| **MCP** | 17 个工具，跨宿主标准入口 |
| **宿主适配层** | 会话内摄取 + 开工注入，不起后台进程（参考实现按宿主提供） |
| **宿主钩子** | 宿主在会话开始、轮次结束、压缩后等时刻回调 CP |
| **适配器** | 把 transcript、JSONL 或手动输入转成统一事件 |
| **CLI** | 命令行手动操作 |

详见 [`docs/AGENT-CONFIG.md`](docs/AGENT-CONFIG.md)。

<details>
<summary>常用命令</summary>

| 类别 | 命令 |
|---|---|
| 检索 | `memory-cli.js search "关键词" --root <CP_ROOT>` |
| 开工注入 | `node inject.js --compose first --root <CP_ROOT> --bm25-only` |
| 候选 | `memory-cli.js domains candidate list --root <CP_ROOT>` |
| 确认 | `memory-cli.js domains candidate confirm --id <ID> --user-confirmed --actor user --root <CP_ROOT>` |
| 纠错 | `memory-cli.js domains correct --id <memory_id> --content "新正文" --user-confirmed --actor user --root <CP_ROOT>` |
| 权威树 | `node authority.js build --root <CP_ROOT>`（三域写入后手动重铸） |
| 健康 | `memory-cli.js verify --root <CP_ROOT>` |
| 事件 | `events.js status --root <CP_ROOT>` |
| 指纹 | `resume-context.js fingerprint --root <CP_ROOT>` |

完整命令表见 `memory-cli.js --help`。

</details>

<details>
<summary>安全与健康检查</summary>

`verify` 检查记忆本身，每一项都对应可重复的证据：

| 检查项 | 说明 |
|---|---|
| 格式与关系 | 卡片字段、索引一致性、悬空替代关系、推断类条目不得标为当前 |
| 派生层漂移 | 恢复清单、蒸馏档案与真源是否一致 |
| 来源覆盖 | 事件库里的来源是否仍可读；关键缺口顶到第一屏 |
| 隐私出口 | 非全局作用域内容不得出现在全局注入面 |
| 降级统计 | fail-open 计数是否一致；有意降级只记账不报红 |
| 摄取状态 | 最近成功摄取时间、错误出口计数 |
| 同步状态 | 引擎仓与数据仓是否同步 |

最低验收标准：`npm test` 通过；同集前后对照不下降；失败路径能回退并留痕；`verify` 不把失效机制报成正常。

</details>

<details>
<summary>仓库结构</summary>

```
CosmicPhantom/
├── plugin/           # 通用 Agent 插件（入口、启动器、适配器契约）
├── resources/        # MCP 服务与资源入口
├── npm/              # npm 分发入口
├── schemas/          # 数据契约 schema
├── skills/           # 可复用技能
├── scripts/          # 打包、体检与发布工具
├── tests/            # 确认门、纠错、三域、弃权、脱敏、插件包、空实例、旧存储封存测试
├── eval/             # 冻结题集、评测器与指标口径
├── docs/             # 架构、配置、版本规则
├── core/             # 规则、工作流、项目不变量
└── lib/              # 可复用校验、同步与 fail-open 模块
```

实例工作与数据层（`work/`、`pro/`、`daily/`、`memories/`、`domains/`、`candidates/`、`archive/`）默认不进公开代码提交。完整说明见 [`DIRECTORY-MAP.md`](DIRECTORY-MAP.md)。

</details>

## ⚠️ 当前限制

- **事件身份与隐私**：完整隐私删除与跨作用域保护仍在持续硬化。
- **本地向量**：可选增强；启用前须用固定题集与词法基线同集对比，不宣称绝对质量。
- **召回率 vs 答对率**：两个不同指标，不能混用。
- **单人本地系统**：不等于多租户权限系统；`scope` 是内容作用域，不是账号权限。
- **注入范围**：宿主适配层只对选中本插件的任务、且只在应用内正常发起的新轮次注入；其它入口靠 MCP 工具按需读。
- **知识域**：默认不参与检索，需显式指定。
- **权威树重铸**：三域写入后需手动 `authority.js build`，自动重铸尚未接线。

## 📚 继续阅读

[数据模型与不变量](docs/ARCHITECTURE.md) · [目录与联动关系](DIRECTORY-MAP.md) · [宿主接入契约](docs/AGENT-CONFIG.md) · [通用插件包](docs/PLUGIN-PACKAGE.md) · [版本规则](docs/RELEASES.md) · [公开术语表](docs/TERMINOLOGY.md) · [评测口径](eval/METRICS.md) · [安全与隐私](SECURITY.md) · [参与贡献](CONTRIBUTING.md)

---

<div align="center">
  <sub>引擎代码采用 MIT。个人实例数据不随代码仓公开分发。</sub>
</div>