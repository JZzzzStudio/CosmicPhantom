<p align="center">
  <img src="docs/assets/banner.svg" alt="Cosmic Phantom — local-first, confirmation-gated memory for AI agents" width="100%">
</p>

<p align="center">
  <b>Memory your agent should keep — and can actually correct.</b><br>
  Local-first · Confirmation-gated · Replayable · Auditable
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A522.5-339933?logo=node.js&logoColor=white" alt="Node >= 22.5">
  <img src="https://img.shields.io/badge/MCP-17%20tools-5eead4" alt="MCP: 17 tools">
  <img src="https://img.shields.io/badge/data-local--only-111a30" alt="Data stays local">
</p>

<p align="center"><a href="README.md">中文</a> · English</p>

---

## In 30 seconds

- **Evidence first.** Every turn lands in `events.db`: append-only, replayable, exportable.
- **Nothing is remembered without confirmation.** Extracted content waits in `candidates/`.
- **Answers can return to the source.** Results carry `source_ref` back to the card, log, or raw event.

| Without CP | With CP |
|---|---|
| Re-explain past decisions every session | Handoff state and confirmed memory come back |
| A passing remark becomes a permanent fact | Candidates stay isolated until confirmed |
| Corrections fight the old answer | Corrections bind to the current version and retire the old one |
| No idea why the agent said that | Every result expands to its source |

<p align="center">
  <img src="docs/assets/demo.gif" alt="Cosmic Phantom demo: 13 checks" width="80%">
</p>

## What it solves

Long-running agents lose context, drift in summaries, and keep stale conclusions alive. CP does not just store more; it separates memory into three layers with explicit boundaries:

1. **Evidence** — raw events, append-only, replayable.
2. **Candidates** — extracted content that has no effect until confirmed.
3. **Active memory** — confirmed, versioned, traceable, correctable.

## How it works

<p align="center">
  <img src="docs/assets/architecture.svg" alt="Cosmic Phantom architecture" width="100%">
</p>

```text
Agent
  ↓ MCP / CLI / hooks
events.db (raw events)
  ↓ replayable projection
daily/ (dated work log)
  ↓ extraction
candidates/ (pending; never in default retrieval)
  ↓ explicit user confirmation
domains/ (project / preference / knowledge)
  ↓ retrieval + evidence gate
bounded injection (identity card / recovery capsule / memory)
```

| Domain | Default scope | Purpose |
|---|---|---|
| `project` | `workspace` | Current goals, decisions, blockers, next actions |
| `preference` | `global` | Cross-project preferences and standing rules |
| `knowledge` | explicit | References and domain material |

## Quick start

Requires Node.js 22.5+ and Git. No GPU needed; local vectors are optional and BM25 is the default.

```bash
git clone https://github.com/JZzzzStudio/cosmic-phantom.git
cd CosmicPhantom
npm run demo:memory
```

The demo uses synthetic data and cleans up its temporary instance. See [FIRST-MEMORY.md](docs/FIRST-MEMORY.md) for the step-by-step loop.

### Connect your agent

CP is a standard MCP server. The installer writes the launch command into your host config and verifies that 17 tools actually start:

```bash
npx cosmic-phantom install --root <instance> --agent <agent-id>
npx cosmic-phantom verify --root <instance>
```

- Host support comes from [`add-mcp`](https://www.npmjs.com/package/add-mcp): 25 clients including Claude Code, Codex, Cursor, VS Code, Windsurf, and Cline
- The installer backs up the config, merges only `cosmic-phantom`, reads it back, and rolls back on failure
- Fully quit and restart the host afterward; existing sessions do not hot-load MCP
- Installer source: [`npm/`](npm/). If the npm package is not published yet, run `node cli.cjs` there

Manual MCP command:

```bash
<node> --experimental-sqlite <instance>/resources/mcp-server/index.js --root <instance>
```

## Three guarantees

### 1. Confirmation gate

Before confirmation, a candidate is absent from default retrieval, injection, and the identity card:

```text
store_memory → candidate (pending)
preview_candidate_confirmation → previewHash
confirm_candidates(previewHash, userConfirmed=true) → active
```

Retrieval returns zero hits before confirmation and the new card after. A stale preview rejects the whole batch; there is no partial write.

### 2. Provenance

Results carry their source:

```json
{
  "id": "ent-...-v1",
  "source_ref": "legacy:20260811-0018",
  "source_kind": "legacy_migration",
  "source": { "legacy_source": "distilled/2026-08-11.md" }
}
```

Standard event anchors use `events.db:cp-evt-v2:<hash>`. Migrated cards fall back to their legacy id/path instead of returning `null`.

### 3. Failures are visible

`verify` checks card fields, source coverage, index drift, privacy egress, queue backlog, and fail-open counters. “Not initialized” is not reported as “broken”, and degraded mode is not reported as success.

```bash
node --experimental-sqlite memory-cli.js verify --root <instance>
```

## Where the data lives

Everything stays inside the instance directory, `$HOME/.cosmic-phantom` by default:

| Path | Role | Rebuildable |
|---|---|---|
| `events.db` | Raw event source | No; long-lived |
| `daily/` | Dated projection | Yes; replay |
| `candidates/` | Pending review | No; audit trail |
| `domains/` | Active memory (three domains) | No; controlled evolution |
| `memories/` | Legacy active memory, read-only | No new writes after migration |
| `current-state.json` | Handoff state | No; revision-guarded |
| `embedding-db/` | Optional vectors | Yes; may be absent |

Derived layers never overwrite raw events or unconfirmed memory.

## Privacy and private instances

- The public repo contains code, docs, synthetic samples, and redacted numbers — no personal sessions, instance databases, or credentials
- The hot path calls no cloud model; if local vectors are missing, retrieval falls back to BM25 and reports the degradation
- Sensitive content stays local by default and can be explicitly withdrawn; exports do not resurrect redacted content
- Private instances can require a local grant bound to machine, agent, and expiry; unauthenticated access is read-only
- The grant blocks unauthenticated agents, not the local OS user

### Private instances

Public instances do not require a GitHub identity. To bind an instance to a private repository, enable `.cp/private.json` in the instance root:

```bash
node --experimental-sqlite memory-cli.js auth login   --repo <owner/repo> --owner <github-id> --agent <agent-id> --root <instance>
```

Write commands, MCP write tools, and data sync then verify a local grant bound to machine, agent, and expiry. Re-verify after changing agents or machines, when the grant expires, and before any sync. Unauthenticated access is read-only; private mode is **off by default**. The grant blocks unauthenticated agents, not the local OS user.

## Current limitations

- Single-user local system, not multi-tenant; `scope` is content scope, not account permission
- BM25 is the default. Hybrid retrieval is not enabled: measured recall gained nothing and p95 rose 154%; re-entry gates live in the evaluation report
- `agent` scope is not implemented; only `global` / `workspace`
- Scale tested at 275 entities / 81 active cards; thousands of cards are unverified
- Host integration needs MCP config plus a restart; database/UI-only hosts require manual setup
- The three-domain migration guarantees data movement, provenance, and rollback — not a line-by-line review of every card

## Documentation

| Goal | Document |
|---|---|
| First memory loop | [docs/FIRST-MEMORY.md](docs/FIRST-MEMORY.md) |
| Data model and invariants | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Product design | [docs/PRODUCT-DESIGN.md](docs/PRODUCT-DESIGN.md) |
| Agent integration | [docs/AGENT-CONFIG.md](docs/AGENT-CONFIG.md) |
| CLI reference | [docs/CLI.md](docs/CLI.md) |
| Terminology | [docs/TERMINOLOGY.md](docs/TERMINOLOGY.md) |
| Directory map | [DIRECTORY-MAP.md](DIRECTORY-MAP.md) |
| Security | [SECURITY.md](SECURITY.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md) |

## License

MIT for the engine code. Personal instance data, private repositories, and unpublished instance content are not distributed.