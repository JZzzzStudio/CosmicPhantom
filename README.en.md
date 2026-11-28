# Cosmic Phantom

**Long-term memory for AI agents that users can approve, trace, and correct.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE) [![Node ≥22.5](https://img.shields.io/badge/node-%E2%89%A522.5-339933?logo=node.js&logoColor=white)](https://nodejs.org)

> Local-first, replayable, auditable memory engine for AI agents · universal agent plugin

When work spans many sessions, people have to repeat decisions and correct stale assumptions. Cosmic Phantom (CP) is designed to make persistent memory accountable: proposed memories stay inactive until a user approves them, active memories retain source links, and corrections can be checked against prior versions.

CP is a local-first engine for a single user. It is not a hosted multi-tenant service, and the repository does not include personal memory data.

## What CP provides

- An append-oriented event ledger that can be replayed into readable projections.
- A review boundary between extracted candidates and active memories.
- Search over approved memories, with optional local vector retrieval and explicit fallback behavior.
- Source and revision links to help inspect and correct memory results.
- A generic plugin package with manual, JSONL, and transcript adapter contracts.

## Current status

CP is under active development. The generic plugin and the three-domain memory lifecycle have implementation and tests. Default retrieval includes workspace project memories and global preferences. Existing memory data can be migrated through explicit commands.

## Quick start

Requirements: Node.js 22.5 or newer and Git.

```bash
git clone https://github.com/JZzzzStudio/CosmicPhantom.git
cd CosmicPhantom
npm install
node --experimental-sqlite memory-cli.js verify --root .
```

This checks the engine checkout. Run `npm run demo:memory` for an offline walkthrough of reviewing, retrieving, and correcting one preference in a temporary instance. See the [walkthrough](docs/FIRST-MEMORY.md) for individual commands or the [configuration guide](docs/AGENT-CONFIG.md) to connect an existing instance.

Local vector retrieval is optional. Without its model or runtime, CP should report and use its lexical fallback. See [the plugin package guide](docs/PLUGIN-PACKAGE.md) before packaging the generic plugin.

## Memory lifecycle

```text
source input -> event ledger -> review candidate -> user approval -> active memory -> bounded retrieval
```

A candidate stays outside default search and injection until approval. Use an explicit domain or cross-domain query to retrieve knowledge or other domain and scope combinations.

## Documentation

- [中文 README](README.md)
- [Documentation index](docs/README.md)
- [Architecture and invariants](docs/ARCHITECTURE.md)
- [Product design and v1 acceptance](docs/PRODUCT-DESIGN.md)
- [Agent configuration](docs/AGENT-CONFIG.md)
- [Generic plugin package](docs/PLUGIN-PACKAGE.md)
- [Evaluation methodology and limitations](eval/METRICS.md)
- [Security and privacy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [MIT License](LICENSE)

## Privacy boundary

The public repository is for code, documentation, synthetic examples, and redacted validation numbers. Do not commit personal conversations, memory instances, runtime databases, credentials, unredacted source exports, or machine-specific configuration. See [SECURITY.md](SECURITY.md).
