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
git clone https://github.com/JZzzzStudio/cosmic-phantom.git
cd cosmic-phantom
npm run demo:memory
```

The demo uses synthetic data and offline keyword retrieval, installs no third-party dependencies, and removes its temporary instance. See the [walkthrough](docs/FIRST-MEMORY.md) for individual commands or the [configuration guide](docs/AGENT-CONFIG.md) to connect an existing instance.

Engine checkout self-check:

```bash
node --experimental-sqlite memory-cli.js verify --root .
```

Local vector retrieval is optional. Install the optional runtime before fetching or building a model; without it, CP reports and uses its lexical fallback. See [the plugin package guide](docs/PLUGIN-PACKAGE.md) before packaging the generic plugin.

## Memory lifecycle

```text
source input -> event ledger -> review candidate -> user approval -> active memory -> bounded retrieval
```

A candidate stays outside default search and injection until approval. Use an explicit domain or cross-domain query to retrieve knowledge or other domain and scope combinations.

### Review and correct memories

Top-level `add` creates a pending, unclassified candidate and passes through `--scope` and `--source-ref`. The legacy `--source` flag remains an alias for `--source-ref`. Run `node --experimental-sqlite memory-cli.js` with the following arguments, using the same `--root <CP_ROOT>` for each command. After classification, review the preview and confirm with its returned hash.

```text
add "Use tables for weekly reports" --scope global --source-ref 'manual:weekly-report'
domains candidate classify --id <candidate-id> --domain preference --user-confirmed --actor <id>
domains candidate preview --id <candidate-id>
domains candidate confirm --id <candidate-id> --preview-hash <hash> --user-confirmed --actor <id>
```

To correct an active memory, preview against its current version ID. After user approval, submit the same ID and content with the correction preview’s hash.

```text
domains correct --id <current-version> --content "Use bullet points for weekly reports" --preview
domains correct --id <current-version> --content "Use bullet points for weekly reports" --preview-hash <hash> --user-confirmed --actor <id>
```

If the correction was committed but verification did not complete, use `domains correct --verify --id <new-version>` with the returned new version ID. If a stale lock interrupted candidate confirmation, wait until the lock is cleared and rerun the original `domains candidate confirm` command with the same preview hash.

### Activate a memory directly

Use the separate `domains activate` command when the user’s original request explicitly calls for immediate activation. Supply `manual:<id>` or an existing user event anchor as the source reference. Review the preview, then submit the same content, domain, scope, and source reference with its hash. Use the original explicit request as the basis for `--user-confirmed` and identify the confirming user with `--actor`.

```text
domains activate --content "Use tables for weekly reports" --domain preference --scope global --source-ref 'manual:weekly-report' --preview
domains activate --content "Use tables for weekly reports" --domain preference --scope global --source-ref 'manual:weekly-report' --preview-hash <hash> --user-confirmed --actor <id>
```

## Private instances

Public checkouts do not require a GitHub identity. To bind an instance to a private repository, enable `.cp/private.json` in the instance root and sign a local grant:

```bash
node --experimental-sqlite memory-cli.js auth login --repo <owner/repo> --owner <github-id> --agent <agent-id> --root <CP_ROOT>
```

Login checks that the current GitHub identity can push to that private repository, then issues a local grant bound to the machine, agent, and an expiry window. Write commands, MCP write tools, and data sync verify the grant first. A different agent, a different machine, an expired grant, or any sync attempt must re-verify. Unauthenticated access is read-only. Use `auth status` to inspect and `auth logout` to revoke. The marker is off by default.

The grant stops unauthenticated agents from writing; it does not defend against the local OS user.

## Current limitations

- Event identity, source replacement, complete privacy deletion, and cross-scope protection are still being hardened; this is not presented as production-complete.
- Private-instance authorization is opt-in and off by default; offline writes only last for the grant's validity window.
- Local vector retrieval is optional; compare it with the lexical baseline on a frozen set before claiming a gain.
- Migration preserves entities, provenance, and rollback records; it is not a line-by-line review of every migrated card.
- Recall, end-to-end answer accuracy, and reader headroom are different metrics and must not be conflated.
- A single-user local system is not a multi-tenant permission system; `scope` is a content scope, not an account permission.
- Relationship graphs and topic trees are derived navigation, may lag the active card set, and do not generate answers by default.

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
