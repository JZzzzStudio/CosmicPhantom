<div align="center">
  <img src="docs/assets/hero-banner.jpg" width="100%" alt="Cosmic Phantom — memory agents can approve, trace, and truly correct">
  <h1>Cosmic Phantom</h1>
  <p><b>Memory agents can approve, trace, and truly correct.</b></p>
  <p>
    <a href="docs/RELEASES.md"><img src="https://img.shields.io/badge/version-1.02-5B8DEF?style=flat-square" alt="version 1.02"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-7A5CFA?style=flat-square" alt="MIT"></a>
    <img src="https://img.shields.io/badge/node-22.5%2B-5B8DEF?style=flat-square" alt="Node 22.5+">
    <img src="https://img.shields.io/badge/local--first-yes-7A5CFA?style=flat-square" alt="local first">
    <img src="https://img.shields.io/badge/LLM--free-hot--path-22D3EE?style=flat-square" alt="hot path LLM-free">
  </p>
  <p><a href="README.md">中文</a> · <a href="docs/AGENT-CONFIG.md">Integration guide</a> · <a href="docs/ARCHITECTURE.md">Architecture</a> · <a href="docs/RELEASES.md">Version rules</a></p>
</div>

---

A new session starts and you must explain the same decisions again? An agent carries a one-off remark, a misunderstanding or an outdated decision into the next task, and you keep correcting the same mistake?

Cosmic Phantom (CP) is a **local-first, single-user memory engine**: long-term memory is **confirmable before it takes effect and correctable after it goes wrong**, and superseded content is verified to no longer mislead. It is not bound to any mainstream agent — switch hosts, switch models, compact the context, and what should be remembered is still there.

## 🧭 Understand it in 30 seconds

```mermaid
flowchart LR
    A["You say it once"] --> B["CP distils a candidate"]
    B --> C["You confirm explicitly"]
    C --> D["Next task starts with it"]
    C -.-> E["After a correction the old version stops"]
    classDef you fill:#E8F0FE,stroke:#5B8DEF,color:#1A3E72
    classDef gate fill:#F3E8FD,stroke:#7A5CFA,color:#3B1A6B
    classDef mem fill:#E6F4EA,stroke:#34A853,color:#0D3B1E
    class A,C you
    class B,E gate
    class D mem
```

## ✨ What it solves

| What you run into | What CP does |
|---|---|
| Forgetting across sessions | Objective, next steps and blockers live in CP; once MCP or a host adapter is connected, a new session opens with the relay state. |
| Memory piling up | Candidates are isolated first and become active memory only after your explicit confirmation; unconfirmed content never quietly changes the agent. |
| Corrections that keep coming back | After a correction the old version is marked superseded, and source and version links verify it no longer appears as a current result. |
| Not knowing what the agent thinks | Every result traces back to a memory card, the work log and the raw event. |
| Unreliable models | The hot path uses deterministic lexical retrieval and calls no online model; the optional vector layer degrades explicitly when absent. |
| Hard to diagnose | Format, source coverage, derived-layer drift, privacy exits, fallback statistics and the last successful ingest time all have a check entry. |

## 🧱 Three hard rules

- **Confirmation gate**: candidates and active memories are physically separated; unconfirmed content enters neither retrieval nor injection.
- **Single source of truth**: the `AUTHORITY.md` authority tree is the only authoritative artifact for agents; a host connects to CP and keeps no memory copy of its own.
- **Failures are explicit**: fallbacks, missing parts, low evidence and conflicts are reported, not disguised as success.

<details>
<summary>Two more</summary>

- **Raw records first**: `events.db` only gets appended events or audit tombstones; the normal flow never rewrites raw rows.
- **No LLM on the hot path**: retrieval and injection call no online model.

</details>

## 🚀 Quick start

Requirements: Node.js 22.5 or newer and Git. A GPU is not required.

```bash
git clone https://github.com/JZzzzStudio/CosmicPhantom.git CosmicPhantom
cd cosmic-phantom
npm install

node --experimental-sqlite memory-cli.js verify --root .   # engine self-check, no personal data
npm test                                                   # core tests

node --experimental-sqlite memory-cli.js verify --root <CP_ROOT>   # connect an existing instance
node resume-context.js fingerprint --root <CP_ROOT>
```

<details>
<summary>Host adapter and the optional vector model</summary>

A host adapter ingests messages and tool calls inside the session and injects active memory at task start, with no background process; reference implementations are provided per host. Its worker needs Node 22.5+ (with `node:sqlite`). The instance root can be set with `CP_ROOT`. Put your instance's `memory_id` values into `alwaysInject` in `inject.config.json`; those memories are injected at the start of every session.

The vector layer is an optional enhancement: to prepare the model run `node embed.js fetch --root <CP_ROOT>` and `node embed.js build --root <CP_ROOT>`. Until it is rebuilt, or when coverage is incomplete, retrieval degrades explicitly back to lexical and never pretends to have semantic enhancement.

</details>

## 🗃️ Data layers

The `AUTHORITY.md` authority tree is the **single source of truth** — any agent can read it directly to load all current facts. It is recast by a deterministic script from confirmed active memory and relay state; `events.db` is the raw evidence layer and is not loaded directly; everything else is a rebuildable projection.

```mermaid
flowchart TB
    subgraph SRC["Build sources (fact layer)"]
        M[("domains/<br/>three-domain active memory")]
        S[("current-state.json<br/>relay state")]
    end
    E[("events.db<br/>raw evidence layer")]
    A["AUTHORITY.md authority tree<br/>single source of truth · full agent load"]
    subgraph DER["Rebuildable derived layer"]
        D["daily/ date projection"]
        I["memory-index.db index"]
        V["embedding-db vectors (optional)"]
    end
    M --> A
    S --> A
    E --> D
    E -. evidence .-> M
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

Candidates land in `candidates/unclassified/` or `domains/*/candidates/` first and become three-domain active memory after your confirmation; rejections keep an audit record. A derived layer can never overwrite raw events or unconfirmed memory.

## 🔎 Retrieval and evidence

- **Lexical retrieval by default**: explicit wording, single Chinese characters, time, scope, procedure and rule signals; by default it searches the project domain (workspace) and the preference domain (global).
- **Evidence admission**: a ranking score is not an answer. It distinguishes `answerable`, `low_coverage` and `no_evidence`, and returns nothing when there is no evidence.
- **Progressive expansion**: memory cards first, then links back to the work log and raw events on demand.
- **Safety boundary**: pending candidates, sensitive raw text and out-of-scope content never enter the default model surface.

## 🧠 How to integrate

Any host does four things: write unified events, read on demand, promote the candidates you confirmed, and commit relay state when a session ends. Integration differences live in the adapter layer and do not change CP's source of truth, confirmation gate or retrieval contract.

| Option | Meaning |
|---|---|
| **MCP** | 17 tools; the cross-host standard entry |
| **Host adapter** | In-session ingestion and task-start injection, no background process (reference implementations per host) |
| **Host hooks** | The host calls CP at session start, turn end, after compaction and similar moments |
| **Adapters** | Convert transcripts, JSONL or manual input into unified events |
| **CLI** | Manual operation from the command line |

See [`docs/AGENT-CONFIG.md`](docs/AGENT-CONFIG.md).

<details>
<summary>Common commands</summary>

| Category | Command |
|---|---|
| Search | `memory-cli.js search "keywords" --root <CP_ROOT>` |
| Task-start injection | `node inject.js --compose first --root <CP_ROOT> --bm25-only` |
| Candidates | `memory-cli.js domains candidate list --root <CP_ROOT>` |
| Confirm | `memory-cli.js domains candidate confirm --id <ID> --user-confirmed --actor user --root <CP_ROOT>` |
| Correct | `memory-cli.js domains correct --id <memory_id> --content "new text" --user-confirmed --actor user --root <CP_ROOT>` |
| Authority tree | `node authority.js build --root <CP_ROOT>` (recast manually after three-domain writes) |
| Health | `memory-cli.js verify --root <CP_ROOT>` |
| Events | `events.js status --root <CP_ROOT>` |
| Fingerprint | `resume-context.js fingerprint --root <CP_ROOT>` |

Full command list: `memory-cli.js --help`.

</details>

<details>
<summary>Safety and health checks</summary>

`verify` checks memory itself, and every item maps to repeatable evidence:

| Check | Meaning |
|---|---|
| Format and relations | Card fields, index consistency, dangling supersede links, inferred entries must not be marked current |
| Derived-layer drift | Whether the recovery manifest and distillation archives still match the sources |
| Source coverage | Whether sources in the event ledger are still readable; critical gaps surface first |
| Privacy exits | Content outside the global scope must not appear on the global injection surface |
| Fallback statistics | Whether fail-open counters are consistent; intentional degradation is recorded, not reported red |
| Ingestion state | Last successful ingest time and error-outlet counts |
| Sync state | Whether the engine repository and the data repository are in sync |

Minimum acceptance bar: `npm test` passes; before/after comparison on the same frozen set does not regress; failure paths fall back and leave a trace; `verify` does not report a dead mechanism as healthy.

</details>

<details>
<summary>Repository layout</summary>

```
CosmicPhantom/
├── plugin/           # generic agent plugin (entry, launcher, adapter contracts)
├── resources/        # MCP server and resource entry points
├── npm/              # npm distribution entry
├── schemas/          # data contract schemas
├── skills/           # reusable skills
├── scripts/          # packaging, health-check and release tooling
├── tests/            # confirmation gate, correction, three domains, abstention, redaction, plugin package, empty instance, legacy-store seal
├── eval/             # frozen question sets, runners and metric definitions
├── docs/             # architecture, configuration and version rules (history in docs/legacy/)
├── core/             # rules, workflows, project invariants
└── lib/              # reusable validation, sync and fail-open modules
```

Instance work and data layers (`work/`, `pro/`, `daily/`, `memories/`, `domains/`, `candidates/`, `archive/`) are not committed to the public repository by default. Full description: [`DIRECTORY-MAP.md`](DIRECTORY-MAP.md).

</details>

## ⚠️ Current limitations

- **Event identity and privacy**: complete privacy deletion and cross-scope protection are still being hardened.
- **Local vectors**: an optional enhancement; before enabling, compare on a frozen set against the lexical baseline and do not claim absolute quality.
- **Recall vs answer accuracy**: two different metrics that must not be mixed.
- **Single-user local system**: not a multi-tenant permission system; `scope` is content scope, not account permission.
- **Injection reach**: the host adapter injects only for tasks that selected the plugin and only for new turns started normally in the app; other entry points read on demand through MCP tools.
- **Knowledge domain**: not searched by default; it must be requested explicitly.
- **Authority recast**: run `authority.js build` manually after three-domain writes; automatic recast is not yet wired.

## 📚 Further reading

[Data model and invariants](docs/ARCHITECTURE.md) · [Directories](DIRECTORY-MAP.md) · [Host integration contract](docs/AGENT-CONFIG.md) · [Generic plugin package](docs/PLUGIN-PACKAGE.md) · [Version rules](docs/RELEASES.md) · [Public terminology](docs/TERMINOLOGY.md) · [Evaluation methodology](eval/METRICS.md) · [Security and privacy](SECURITY.md) · [Contributing](CONTRIBUTING.md)

---

<div align="center">
  <sub>Engine code is MIT. Personal instance data is not distributed with the code repository.</sub>
</div>