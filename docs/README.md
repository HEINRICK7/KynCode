# KynCode documentation

[Project overview](../README.md) · [Português](../README.pt.md)

## Start here

| Guide | Description |
| --- | --- |
| [Quickstart](quickstart.md) | Set up a temporary Git project and verify a specification locally. |
| [Orca integration](kyncode/orca.md) | Manual setup, worktrees, handoffs and optional session inspection. |
| [Architecture](architecture.md) | Responsibilities, dependencies and local persistence. |

## Engine contracts

| Module | Reference |
| --- | --- |
| Governance and bridges | [Orca setup](kyncode/orca.md) · [Official agent integrations](kyncode/integrations.md) |
| Context Engine | [Corpus, budgets, provenance](kyncode/context.md) |
| Knowledge Engine | [Read-only Markdown/Obsidian vaults, isolation, deterministic search](kyncode/knowledge.md) |
| Intelligence Engine | [Recurring failure correlation, deduplicated promotion, audit, preventive advise](kyncode/intelligence.md) |
| Project Explorer | [Architecture & workflow map, React Flow offline UI, Node-only ELK, 3-way impact](kyncode/explorer.md) |
| Autonomous Harness | [Unified config, memory journal, arch guard, contracts, tiered gates, runner, staged pipeline](kyncode/autonomous-harness.md) |
| Memory Engine | [Checkpoint, handoff, recovery](kyncode/memory.md) |
| Spec and Quality Engine | [Criteria, plans, gate execution, snapshots](kyncode/quality.md) |
| Native Runtime | [Claude/Codex hooks, detached approvals, lifecycle evidence](kyncode/runtime.md) |
| Agent Control | [Policy, scope, permissions, budget, delivery review and dashboard](kyncode/control.md) |
| Agent Harness | [Attempts, lifecycle, recovery, observations](kyncode/harness.md) |
| Learning & Observability | [Metrics, usage, proposals](kyncode/learning.md) |
| Skill and MCP Registry | [Resource review and digests](kyncode/registry.md) |

The detailed engine contracts are currently in Portuguese. CLI help and the main project overview are available in English.

## Project development

- [Roadmap](kyncode/roadmap.md): completed work and limitations.
- [Initial upstream audit](kyncode/audit.md): historical findings, not a current certification.
- [Contributing](../CONTRIBUTING.md), [security](../SECURITY.md) and [changelog](../CHANGELOG.md).
- [Upstream provenance and legacy commands](../NOTICE.md).

- [Historical upstream requirements](upstream/original-requirements.pt.md) (archived; may describe unimplemented or superseded behavior).
