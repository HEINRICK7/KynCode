# KynCode — Changelog

## [0.14.0] - 2027-01-01

### Added
- **Zero-friction onboarding:** `kyn config init --detect` (reads `package.json`, `pnpm-workspace.yaml`, `pom.xml`, `build.gradle`, `pyproject.toml`, `go.mod`, `Cargo.toml`, OpenAPI specs, Stryker, and LCOV), 5 curated templates (`--template`), `kyn config validate`, Draft 2020-12 JSON Schema (`kyn config schema` + committed `schemas/kyncode.config.schema.json`), `doctor` skill `versionDrift` warnings, standalone `npm pack` readiness (removed `private: true`, added `schemas` to `files`), and `scripts/smoke-pack.mjs`.
- **Thin local MCP stdio server:** `kyn mcp serve [--read-only]`, `kyn mcp tools`, and `kyn mcp config` exposing 15 typed JSON-RPC 2.0 MCP tools (`2025-03-26`) without shell dependency or bypassing guardrails.
- **Explorer accountability & CSRF assisted review:** bounded-context diff table + domain coverage delta in `Qualidade`, plus opt-in `kyn control dashboard --serve --review-actions` with per-session `X-KynCode-CSRF` (`timingSafeEqual`), strict loopback Host/Origin checks, `POST /api/review/feedback` (writes to `.kyncode/memory/decisions.md`), and `POST /api/review/approve-challenge`. Default `--serve` stays strictly read-only (`405`), and static offline HTML omits tokens (`< 750KB`).
- **Enterprise contracts, domain mutation testing & multi-language parsers:** semantic OpenAPI 3.x breaking-change diff (`kyn contracts diff` + baseline snapshot on `contracts sync`), optional Tier 3 Stryker JSON / PIT XML mutation testing filtered strictly to `domainGlobs`, and comment-stripping, multi-line, cross-file import parsers for Java, Kotlin, Python, Go, and Rust with an optional plugin registry (`registerLanguageImportParser`).
- **OS signer (`ssh-agent`/sshsig), reusable GitHub Action, managed `pre-push` hook & ROI metrics:** `kyn signer status|sign|verify` (OpenSSH `ssh-keygen -Y` + `ssh-agent` `-U` mode + Ed25519 PEM), `.github/actions/kyncode-gates/action.yml`, non-destructive `kyn hooks status|install --pre-push`, `kyn metrics report [--markdown] [--out]`, and `kyn router plan --data-driven`.
- Added 4 unit test suites and `scripts/smoke-platform.mjs` (`test:platform:e2e`) wired into `verify` and GitHub Actions CI.

## [0.13.0] - 2027-01-01

### Added
- Consolidated official integrations for **Codex**, **Claude Code**, **Kiro**, and **Antigravity** (`src/{domain,application,infrastructure}/integrations/`), distributing adapted copies of the central reusable skill catalog (`skills/{kyncode,kyncode-governance,kyncode-explorer,kyncode-design-review}`) with managed SHA-256 manifests (`.kyncode-skill.json`).
- New central `kyncode-explorer` skill covering read-only `arch scan`, planned `arch propose`, evidence-based `arch apply`/`workflow apply`, and drift verification (`arch verify`/`workflow verify`).
- Extended `kyn setup` and `kyn doctor` with `--agents <all|codex,claude,kiro,antigravity>`, `--scope <project|user|all>`, `--no-skills`, `--adopt-skills`, and `--skip-cli` while preserving existing custom instructions, frontmatter, locally modified/unmanaged skills, symlinks refusal, and read-only host hook inspection (`modifiedByKyncode: false`).
- Added `kiro` and `antigravity` profiles across Context Engine and Harness, write-deny protections for `GEMINI.md`, `.kiro/**`, `.agents/**`, `.agent/**`, and `.gemini/**` in Agent Control, skill root allowances in Registry, and `kiro` agent-reviewer impersonation blocking in Knowledge and Learning engines.
- Added [docs/kyncode/integrations.md](docs/kyncode/integrations.md), unit/integration tests (`tests/kyn-integrations.test.ts`), and E2E smoke test (`scripts/smoke-integrations.mjs`).
- Language-agnostic **Autonomous Harness** modules ([docs/kyncode/autonomous-harness.md](docs/kyncode/autonomous-harness.md), zero new npm dependencies):
  - Unified config & multi-provider routing (`kyn config init|show`, `kyn router plan`) with immutable `requireHumanMergeReview: true`.
  - Decoupled Markdown memory journal (`kyn memory remember|recall|hook`) supporting `onSessionCompact`, `onCheckpoint`, and deduplicated `onGateFailure` hooks with BM25 lexical recall.
  - Active Architecture Guard (`kyn arch guard`) supporting `hexagonal`, `modular-monolith`, `feature-sliced`, and `custom` presets, cycle detection, and frontend `domain/model` ← `api/generated` leak checks.
  - Domain documentation consistency validator (`kyn domain-check`) and opt-in `kyn prepare --auto-domain-docs`.
  - Contract sync & AI manual-edit protection (`kyn contracts check|sync`, `.kyncode/contracts.lock.json`).
  - Tiered quality gates (`kyn gates plan|run --tier 1|2|3|all`) with domain-only coverage parsing (`lcov`, `coverage-summary-json`, `jacoco-xml`).
  - Monorepo affected workspace calculator & runner (`kyn runner affected|verify`).
  - Staged autonomous pipeline (`kyn pipeline start|list|status|advance|rollback|report`) with reversible Git checkpoints (`refs/kyncode/checkpoints/`), automatic rollback after persistent gate failure, `.kyncode/reports/pending-review.md`, and `.kyncode/reports/summary.md`.
  - Explorer UI accountability card and red `#dc2626` highlighting on `arch-guard` violating edges.

### Fixed
- Eliminated the 2 pre-existing circular dependencies among `src/infrastructure/{control,harness,runtime}/workspace.ts` by extracting `src/infrastructure/harness/core.ts` and enabled `kyn arch guard --preset hexagonal` in GitHub Actions CI.

## [0.12.1] - 2026-12-29

### Fixed (Project Explorer audit remediation — all 26 items)
- **Storage symlink security (#9, P1):** `LocalExplorerStore` walks and validates every ancestor directory with `lstat` + `realpath` containment and opens temp files with `O_CREAT | O_EXCL | O_NOFOLLOW` on both reads and writes.
- **Scanner & validator contract (#8, #10, #11, #16, #22, #25):** safe edge IDs (`--`, `<= 128` chars), unlimited AST symbol extraction during verification (plus `unverified_symbols`/`partial_symbol_verification` warnings and missing-symbol checks even when a file exports 0 symbols), symlink-skipping with `coverage` telemetry, explicit `--from-scan` flag on `kyn arch apply`, and non-AST stack counts.
- **Git impact & verification accuracy (#5, #6, #7, #17, #21, #24):** NUL-delimited Git rename/copy parsing (`R`/`C`), honest `baselineValid`/`baselineWarning` reporting, strict edge relation matching, per-file `planned_partial`/`planned_removed` evidence notes, active running current-worktree contract scoping, and live `QualityService.status()` checks (including `stale`).
- **Atomic graph/workflow updates & live polling (#3, #4, #15, #18, #19, #20, #23):** layout computed/validated before saving graphs/workflows, per-proposal `proposalImpacts` synchronized with `--proposal`, true `projectProposalGraph` (`before`/`after`/`compare`/`delta`), non-overlapping sequence-guarded polling merging fresh server layouts while keeping intentional pins, explicit Knowledge/Intelligence error reporting, and ELK/clean-live caching.
- **Explorer UI usability, navigation & accessibility (#1, #2, #12, #13, #14, #26):** automatic viewport `fitView` and compact grid layout for filtered subsets (`minZoom: 0.05`), domain overview drill-down + 1-hop neighborhood focus for large graphs, auto-clearing drawer on view/mode switches, unified searchable node+workflow dropdown with counts and empty state, collapsible mobile menu + overflow-safe tables (`390px`–`1440px`, single-row topbar at `1190px`), full Portuguese `Qualidade` view, `aria-pressed`, `aria-current`, and `:focus-visible`.

## [0.12.0] - 2026-12-28

### Added
- Read-only **Project Explorer** (`src/{domain,application,infrastructure,presentation}/explorer/`, `ui/explorer/`) to map architecture, end-to-end workflows, planned proposals, 3-way impact (`baseline × planned × current worktree`), quality evidence, and non-private Obsidian decisions without acting as an orchestrator or executing project code.
- Persistent separated explorer files (`.kyncode/arch.{graph,workflows,layout}.json` and `.kyncode/arch.proposals/*.json`) with dynamic computation of Git/worktree/contract/knowledge status.
- CLI commands: `kyn arch scan | apply | verify | propose | proposals | layout`, `kyn workflow list | show | apply | verify`, and extended `kyn control dashboard [--out] [--proposal] [--serve] [--port]`.
- Offline React 19 + `@xyflow/react` (MIT) browser UI bundled via `scripts/build-explorer-ui.mjs` into `dist/explorer-ui/bundle.{js,css}` (~522KB) and inlined into a single HTML with zero CDN calls, featuring `Atual`/`Planejado`/`Comparação` modes, 5 views (`Arquitetura`, `Workflows`, `Impacto`, `Qualidade`, `Conhecimento`), `Negócio`/`Técnico` explanations, `DetailDrawer`, responsive wrapping topbar, and dirty-file listing in `Impacto`.
- Deterministic layered layout via unmodified `elkjs@0.12.2` (`EPL-2.0 OR GPL-3.0-or-later`) executed strictly in Node.js (never bundled into the browser HTML), documented in `NOTICE.md`.
- Optional local read-only `--serve` mode strictly bound to `127.0.0.1` (`GET`/`HEAD` only, `405` on mutations, strict CSP, `Cache-Control: no-store`).
- Unit/integration tests (`tests/kyn-explorer.test.ts`), E2E smoke test (`scripts/smoke-explorer.mjs`) with automatic JSX runtime regression alarm, CI step, and [docs/kyncode/explorer.md](docs/kyncode/explorer.md).

### Fixed
- **AST `export const` symbol extraction (`src/infrastructure/explorer/scanner.ts`):** top-level variable declarations now check `VariableDeclarationList -> VariableStatement -> SourceFile` so exported constants are verified accurately.
- **Browser bundle JSX transform (`scripts/build-explorer-ui.mjs`):** configured `jsx: 'automatic'` and `tsconfig.ui.json` after headless Chromium testing caught `ReferenceError: React is not defined` with classic JSX output.
- **ELK spacing & responsive layout:** increased `nodeNodeBetweenLayers` (`132`), `spacing.nodeNode` (`60`), and default node height (`112`) so edge labels and cards never overlap, widened `.search-input` (`214px`), and enabled wrapping `.topbar` for narrow viewports.

## [0.11.0] - 2026-12-28

### Added
- Cumulative **Intelligence Engine** (`src/{domain,application,infrastructure,presentation}/intelligence/`) correlating Quality Engine, Harness, Agent Control (`ControlService.auditHistory()`), and Knowledge Engine evidence without LLMs, external databases, automatic policy edits, or auto-approval.
- Deterministic recurring pattern detection (`kyn learning correlate`) across gate failures, harness interruptions, snapshot invalidations, Agent Control blockers, and linked knowledge staleness, keeping raw logs and private notes opaque.
- Recurrence, knowledge coverage, and obsolescence metrics (`kyn learning metrics`), including `notesWithInvalidEvidence` backed by live repository digest checks.
- Provenance-linked, deduplicated pattern promotion (`kyn learning promote <patternId>`) creating unreviewed `propostas/` notes and immutable `intelligence/v1/promotions/` records, reporting the live `reviewStatus` on deduplicated calls.
- Non-mutating knowledge validity auditor (`kyn knowledge audit`) checking stale/revoked approvals, manual `status: accepted` without receipts, pending proposals, and invalid/drifted provenance references against live repo files and execution receipts.
- Preventive agent recommendations (`kyn learning advise --task ...`) reusing Context Engine BM25 retrieval strictly over current Ed25519-approved `project` notes within the full formatted JSON budget (`budgetScope: "full-json-response"`), paired with warnings for matching stale notes and active recurring patterns.
- Shared project trust authority reuse in Learning Engine (`kyn learning reviewer challenge|add --authority-signature`), upgrading `LearningReviewerBinding` and `LearningReview` to `schemaVersion: 2` under `learning/v2/{reviewers,reviews}` while preserving legacy unsigned `learning/v1/reviews` untouched without auto-trust.
- Unit/integration tests (`tests/kyn-intelligence.test.ts`), multi-delivery/multi-worktree E2E smoke test (`scripts/smoke-intelligence.mjs`), CI step, and updated `GUIA_PARA_AGENTE.md`, `docs/quickstart.md`, `docs/kyncode/roadmap.md`, and `docs/kyncode/intelligence.md`.

### Fixed
- **Single-snapshot vault consistency (`KnowledgeService.snapshotForIntelligence()`):** Intelligence Engine now reads the corpus and verifies Ed25519 review receipts in a single snapshot, asserting `sha256Text(content) === note.sha256 === receipt.contentDigest` before attaching approved bodies (eliminating TOCTOU double-read drift).
- **Frontmatter numeric-only digest preservation (`parseStringScalar`):** unquoted digit-only provenance digests, IDs, and refs (e.g., 64 zeros or 64 decimal digits) are preserved verbatim as strings while `schemaVersion` remains integer-validated.

## [0.10.1] - 2026-12-28

### Security
- Added independent Ed25519 trust authority (`kyn knowledge authority init|show`, optional Git-tracked `.kyncode/knowledge-trust.json` pin) and required authority-signed enrollment (`kyn knowledge reviewer challenge|add`) for every registered human reviewer key.
- Upgraded knowledge review signatures to `kyncode:knowledge-review-signature:v2`, binding all receipt metadata including `worktreeId`, `note` (review rationale), and monotonic `recordedAt` timestamp.
- Added layered rollback/tail-truncation protection: local high-water store (`knowledge/v2/heads/`), vault mirror (`.kyncode-chain-head.json`), and authority-signed external chain-head anchors (`kyn knowledge head show|challenge|anchor|verify`, `--head-anchor` / `--pin`).
- Versioned active reviewer bindings and review receipts as `schemaVersion: 2` under `knowledge/v2/{reviewers,reviews,heads}`, preserving legacy `v0.10.0` `knowledge/v1/{reviewers,reviews}` untouched on disk without auto-trusting legacy approvals (`authority show` reports `legacyV1` counts with `autoTrusted: false`).
- Documented honest local-first security limits in `SECURITY.md` and `docs/kyncode/knowledge.md`.

## [0.10.0] - 2026-12-28

### Added
- Governed Knowledge Engine lifecycle (`kyn knowledge reviewer add|list | propose | recover-proposals | review-challenge | review | export`) storing immutable local records via `FileRecordRepository` under `knowledge/v1/{proposals,reviews,reviewers}` and creating proposal notes atomically (create-only `link()`) inside `propostas/`.
- Cryptographically authenticated human reviews reusing the Native Runtime Ed25519 SPKI verifier (`ed25519Verifier`, `reviewerPublicKey`, `readBounded`) with private keys kept outside agent access. A CLI reviewer name alone never proves identity.
- Explicit domain-separated signing challenge (`kyncode:knowledge-review-signature:v1`) binding `projectId`, `vaultId`, `path`, `noteId`, `contentDigest`, `decision`, `reviewer`, `reviewerPublicKey`, `sequence`, and `previousReceiptId`.
- Atomic cross-worktree sequence serialization via deterministic receipt IDs (`stableRecordId('knowledge-review', [projectId, vaultId, path, sequence])`) and `link()`, plus fail-closed tamper/chain/replay verification across `index`, `search`, `review-challenge`, `review`, `export`, and `prepare --include-knowledge`.
- Vault identity (`vaultId`) tracked on `.kyncode-owner.json`, `config.json` (with deterministic fallback for legacy v0.9.0 configs), proposals, and review receipts; switching vaults cleanly invalidates prior vault approvals and blocks cross-vault signature replay.
- Safe orphan proposal handling: automatic SHA-256-verified rollback when proposal receipt persistence fails, safe idempotent recovery on exact-content `propose` retries, `kyn knowledge recover-proposals [--dry-run]`, and refusal to review unrecovered orphans.
- Anti-self-approval blocking agent labels (`agent:*`, `bot:*`, `ai:*`, `llm:*`, `assistant`, `codex`, `claude`, `opencode`, `orca`, `antigravity`, `gemini`, `gpt`, `copilot`, `cursor`) and registered proposal authors even with valid Ed25519 signatures.
- External Obsidian edits immediately invalidate prior approvals to `stale`; `export` refuses private, unreviewed, stale, and revoked notes, deduplicates repeated `--paths`, and enforces `--max-chars` over the full formatted JSON response.
- Opt-in selective Context Engine integration (`kyn prepare --include-knowledge [--max-knowledge-results 3]`) attaching only current Ed25519-approved `project` passages within `--max-tokens` without evicting mandatory policies, task, explicit attachments, or baseline repository passages.
- Extended unit/integration negative security suite (`tests/kyn-knowledge.test.ts`), full CLI E2E smoke test (`scripts/smoke-knowledge.mjs`), and tag sanitization via `shortText` (`assertContextText`).

## [0.9.0] - 2026-12-28

### Added
- Read-only Knowledge Engine (`kyn knowledge init | index | search`) for Obsidian-compatible Markdown vaults with exclusive `.kyncode-owner.json` namespace ownership, private-note hiding in `index` by default (`--include-private` opt-in), global directory scan limits (`maxScanDepth`, `maxVisitedDirs`, `maxVisitedEntries`, `maxReportedIssues`), full formatted JSON response budgeting (`budgetScope: "full-json-response"`), canonical path checks, symlink/hidden/`.obsidian`/binary/credential rejection, safe frontmatter parsing and deterministic BM25 search reusing `src/domain/context/retrieval.ts`.
- Explicit untrusted-data boundary (`reviewStatus: "unreviewed"`, `authority: "none"`, `untrustedData: true`): manual `status: accepted` never grants approval and vault notes never modify policies or authorize actions.
- End-to-end CLI smoke test (`scripts/smoke-knowledge.mjs`), unit/integration tests (`tests/kyn-knowledge.test.ts`), quality gate (`knowledge-e2e`), CI step and documentation (`docs/kyncode/knowledge.md`).

## [Unreleased] — repository publication preparation

- Bilingual project overview, documentation index and reproducible quickstart.
- Updated architecture, contributor and security guidance; GitHub issue and PR templates.
- Unified local/CI verification and complete preview packaging checks.
- Original upstream MIT attribution and snapshot provenance documented.
- Compatible dependency security updates resolving all 19 `npm audit` advisories (2 transitive production, 17 development) without breaking range changes.
- Git history security review and documentation consistency fixes (`CONTRIBUTING*.md`, `README.md`, `docs/kyncode/orca.md`).
- Added `docs/kyncode/control.md` and `docs/kyncode/runtime.md` to `.kyncode/context.json`, fixed stale link/reference in `docs/prompt-guidelines.md` and `config/docs-config.json`, marked publication item in `docs/kyncode/roadmap.md`, and integrated both histories into `main` via controlled merge (no force push).

## [0.8.0] - 2026-12-28

### Added
- Native agent runtime bindings, opt-in Claude Code and Codex hook configuration, bounded normalized tool checks and sanitized lifecycle/operation receipts.
- Detached Ed25519 approval challenges for allowed commands and current delivery, verified against an independently supplied public key.
- Correlation of preflight decisions with post-tool observations, optional strict runtime delivery enforcement, provider hook protection and dashboard/report integration.
- Native runtime CLI fixture testing real signature validation, wrong key rejection, stale approvals, worktree/session refusal and delivery controls.

### Boundaries
- Hooks are generated for explicit review and installation; no runtime host is installed or tested automatically. This is not a sandbox or proof of full tool coverage.
- Private reviewer keys must remain outside agent access; local storage is not tamper-proof.

## [0.7.0] - 2026-12-28

### Added
- Immutable agent contracts and strict project mode; contract-ready harness startup and completion.
- Exact action preflight, snapshot-bound explicit approvals, scope/security checks of Git-visible changes and potential overlap detection across worktrees.
- Cumulative measured usage records, token/cost limits, explicit delivery and design review with an evidence checklist.
- Local contract history, project report and offline HTML dashboard.
- Real Git/CLI integration scenario for scope, approvals, conflicts, budgets and delivery; no live Orca execution claim.

### Changed
- Harness context carries the contract and cooperative protocol.
- Quality snapshots include control configuration. Revalidate pending deliveries when upgrading.

## [0.6.0] - 2026-12-28

- Insights históricos de qualidade/Harness, falhas recorrentes, métricas por perfil e cobertura explícita de uso.
- Recibos locais de uso por tentativa encerrada; orçamento consultivo, sem coleta de provider.
- Propostas determinísticas e revisões imutáveis por digest de evidências; nenhuma alteração de política automática.
- Registry de metadados de skills/MCPs com proveniência, aprovação por digest e revogação; sem instalação ou execução.
- Skills portáteis de governança e design, testes E2E de análise e registry.

## [0.5.0] - 2026-12-28

- Agent Harness: tentativas limitadas, prazo lógico, pausa/falha/retomada/cancelamento, histórico e proteção contra corrida.
- Contexto da execução, checkpoint e spec; conclusão vinculada a qualidade atual, com diagnóstico de evidência obsoleta.
- Probe e observação read-only da sessão Orca via CLI documentada, sem iniciar ou parar processos.
- E2E Git/worktrees, subprocessos de qualidade e fixture do Orca.

## [0.4.0] - 2026-12-28

- Context Engine local: manifesto explícito, ranking BM25, passagens com linhas e SHA-256.
- Comandos index e prepare, orçamento estimado sobre o prompt integral, políticas obrigatórias.
- Perfis portáteis de agente, anexos explícitos de checkpoint e spec com validação de workflow.
- Restrições de leitura, tripwire de credenciais e E2E entre worktrees, sem API externa.

## [0.3.0] - 2026-12-28

- Spec Engine com critérios associados a gates, histórico e estados derivados.
- Quality Engine real, plano revisável, execução com timeout e saída limitada, evidências e snapshots Git.
- Gate AST para dependências internas JavaScript/TypeScript.
- Conclusão bloqueada por ausência, falha ou obsolescência de evidência.
- Anexo de qualidade no resume, guard do validate legado e E2E CLI.

## [0.2.0] - 2026-12-28

- Adiciona Memory Engine local e handoff explícito por workflow.
- Checkpoints imutáveis, escopo por clone/worktree, histórico e tratamento de divergências.
- Resume packet com orçamento, governança e evidências relatadas.
- E2E da CLI compilada entre dois Git worktrees.

## [0.1.0] - 2026-12-28

- Fundação KynCode: setup, context e doctor sem LLM; bridges não destrutivos.

---

Histórico upstream SophiaCode preservado abaixo (licença MIT).

# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-06-23

### Added
- Estrutura inicial do SophiaCode CLI com comandos flexíveis.
- Módulo de varredura rápida de diretórios (`scanner`) ignorando caminhos desnecessários.
- Módulo de análise estática local (`analyzer`) de tecnologias e imports de arquivos sem custo de API.
- Orquestrador de IA compatível com Google Gemini, OpenAI e provedores locais rodando no Ollama.
- Geração automatizada de pontes na raiz do projeto (`CLAUDE.md` e `AGENTS.md`) para redirecionamento.
- Suíte completa de testes automatizados com Vitest.
- Arquitetura de CI/CD rigorosa para testes e publicação automatizada via GitHub Actions.
