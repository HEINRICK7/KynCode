# Architecture

[Documentation](README.md) · [Project overview](../README.md)

KynCode provides a local, deterministic core around agent workflows. The new engines separate business rules from external dependencies and CLI presentation. The inherited SophiaCode implementation remains in its existing modules until an explicit, tested migration.

## Dependency direction

```mermaid
flowchart TD
    CLI[src/index.ts — composition root] --> P[presentation — CLI commands]
    CLI --> I[infrastructure — Git, files, process and Orca adapters]
    P --> A[application — use cases and contracts]
    A --> D[domain — rules and state transitions]
    I --> A
    I --> D
```

The domain is independent of frameworks, storage, SDKs and UI. Infrastructure implements concrete persistence and integration concerns; application coordinates use cases; presentation adapts inputs and outputs. CLI composition may import adapters. Avoid creating interfaces without an actual boundary, variation, or testability benefit.

## Repository layout

```text
src/
  domain/           Invariants, constraints, retrieval and state transitions
  application/      Use cases, orchestration and ports
  infrastructure/   Git workspace, filesystem, process and Orca adapters
  presentation/     CLI argument handling and result adaptation
  commands/         Inherited interactive SophiaCode commands
  core/             Inherited LLM, filesystem and orchestration modules
  index.ts          CLI composition and dispatch
tests/              Vitest tests
scripts/            Compiled CLI end-to-end scenarios and UI build script
ui/explorer/        React 19 + @xyflow/react browser UI sources (bundled offline to dist/explorer-ui/)
docs/               Guides and engine contracts
skills/             Portable, reviewable agent instructions
.kyncode/           Versioned project policy and configuration
```

## Local data boundaries

| Store | Purpose |
| --- | --- |
| `.kyncode/governance.md`, `AGENTS.md`, `CLAUDE.md` | Reviewable project rules and managed agent bridges. |
| `.kyncode/context.json`, `quality.json`, `registry.json`, `control.json` | Explicit project configuration. |
| `<git-common-dir>/kyncode/` | Private local runtime records shared by worktrees of a single clone. |
| `sophiAgents/` | Legacy configuration and generated documentation, not automatically migrated. |

New engine records are immutable through the CLI, but a user with filesystem access can modify them. KynCode does not provide cross-machine synchronization or tamper-proof storage. Do not commit API keys, credentials, or raw agent transcripts into project context.

## Verification

Quality execution binds a reviewed spec, configuration, worktree and Git snapshot to results. It blocks completion if evidence is absent, failed or stale. The architecture gate inspects TypeScript/JavaScript imports from `domain` and `application`; it is not a proof of all design principles. It does not cover arbitrary languages, dependencies ignored by Git, environment changes, or adversarial concurrent edits.

Orca is external to KynCode. Its local CLI can be inspected explicitly; observations do not establish successful delivery or authorize access. See the [Harness contract](kyncode/harness.md), [Quality contract](kyncode/quality.md) and [Security policy](../SECURITY.md).

Agent Control (v0.7) adds the contract domain model, application orchestration, Git inspection, immutable evidence adapter and CLI/dashboard. A completion callback at the Harness application boundary invokes the control audit, preserving existing quality receipts. No Git, filesystem, or UI dependency leaks into the policy model. See [Agent Control](kyncode/control.md).

## Native Runtime (v0.8)

The runtime domain normalizes a bounded set of provider hook events into policy actions. The application verifies the active contract, attempt and native session; checks actions; correlates pre/post receipts; verifies detached signatures through a port; and requires signed current delivery for runtime-enabled harnesses. The infrastructure adapter resolves Git-root paths, stores local immutable records and performs Ed25519 verification; the CLI generates explicit opt-in hook configuration. The private key never enters KynCode. This architecture does not isolate the agent OS process or prove complete provider coverage. See [Native Runtime](kyncode/runtime.md).

## Knowledge Engine (v0.9–v0.10.1)

The governed Knowledge Engine spans `src/domain/knowledge/`, `src/application/knowledge/`, `src/infrastructure/knowledge/` and `src/presentation/knowledge/`. It reuses the pure Context Engine retrieval primitives (`buildIndex`, `extractTerms`, `rankPassages`), the Native Runtime Ed25519 SPKI verifier (`ed25519Verifier`, `reviewerPublicKey`, `readBounded`) and `FileRecordRepository` for immutable local records (`knowledge/v1/proposals`, `knowledge/v2/{reviews,reviewers,heads}`) plus `knowledge/v1/authority.json` (optionally pinned in `.kyncode/knowledge-trust.json`), vault mirror `.kyncode-chain-head.json`, and optional authority-signed external head anchors. Legacy `v0.10.0` records under `knowledge/v1/{reviewers,reviews}` stay preserved read-only without auto-trust. Reviewer enrollment in both Knowledge Engine and Learning Engine requires an Ed25519 signature from the SAME shared project trust authority (`kyncode:knowledge-reviewer-enrollment:v1` / `kyncode:learning-reviewer-enrollment:v1`). Review receipts bind all metadata including `worktreeId`, `note`, and monotonic `recordedAt` under `kyncode:knowledge-review-signature:v2`, with atomic deterministic sequence slots and fail-closed verification across local high-water marks, vault mirror, and optional external anchor (`kyncode:knowledge-head-anchor:v1`). Notes remain untrusted data with `authority: "none"`. See [Knowledge Engine](kyncode/knowledge.md) and [Security policy](../SECURITY.md).

## Intelligence Engine (v0.11.0)

The cumulative Intelligence Engine adds `src/domain/intelligence/`, `src/application/intelligence/`, `src/infrastructure/intelligence/` and `src/presentation/intelligence/`. It consumes read-only evidence histories from Quality, Harness, Agent Control (`ControlService.auditHistory()`), and Knowledge Engine via a **single consistent vault snapshot** (`KnowledgeService.snapshotForIntelligence()` verifying `sha256Text(content) === note.sha256 === receipt.contentDigest`) without duplicating storage or introducing LLMs/databases. Deterministic promotion records live under `intelligence/v1/promotions/` (`FileRecordRepository`) to deduplicate `kyn learning promote` proposals into `propostas/`. `kyn knowledge audit` validates provenance digests (including numeric-only hex strings preserved by `parseStringScalar`) against live repository files via `readSafeFile` without mutating notes, and `kyn learning advise` reuses Context Engine BM25 retrieval strictly over current approved `project` notes within the full formatted JSON budget. See [Intelligence Engine](kyncode/intelligence.md).

## Project Explorer (v0.12.0)

The read-only Project Explorer spans `src/domain/explorer/`, `src/application/explorer/`, `src/infrastructure/explorer/`, `src/presentation/explorer/`, and browser sources under `ui/explorer/`. Domain schemas and verification (`verifyArchGraph`, `verifyWorkflows`, `mergeLayoutPreservingPinned`, `computeImpact`) contain zero `node:*`, React, or `elkjs` imports. `LocalProjectScanner` extracts TS/JS AST symbols (including top-level `export const` declarations), imports, HTTP/DB/Queue/SDK calls, tests, and non-JS manifests without granting architectural authority (`authority: "none"`). `ElkLayoutEngine` runs unmodified `elkjs` (`EPL-2.0 OR GPL-3.0-or-later`) strictly inside Node.js and is never bundled into the browser HTML. `scripts/build-explorer-ui.mjs` compiles `ui/explorer/` with `jsx: 'automatic'` and `tsconfig.ui.json` into `dist/explorer-ui/bundle.{js,css}` (React 19 + `@xyflow/react`, MIT), inlined by `renderExplorerDashboard` into a single offline HTML file with zero CDN calls. Optional live viewing (`kyn control dashboard --serve`) binds strictly to `127.0.0.1` (`GET`/`HEAD` only, `405` on mutations, strict CSP, `Cache-Control: no-store`). Persistent explorer artifacts live in `.kyncode/arch.{graph,workflows,layout}.json` and `.kyncode/arch.proposals/`, while Git/worktree/contract/knowledge states are derived dynamically. See [Project Explorer](kyncode/explorer.md) and [NOTICE.md](../NOTICE.md).
