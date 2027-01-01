# KynCode CLI — Reference by Purpose

Verified against `kyn <group> --help` (`v0.12.0+` with official agent integrations). Always confirm flags in the active environment with `kyn <group> --help`.

Most commands accept `--project <path>` (Git worktree root) and `--input <file|->` (`-` reads JSON from stdin).

## 1. Governance, Integrations & Context

```bash
kyn setup [--agents all|codex,claude,kiro,antigravity] [--scope project|user|all] [--no-skills] [--adopt-skills] [--project <path>]
kyn doctor [--agents all|codex,claude,kiro,antigravity] [--scope project|user|all] [--skip-cli] [--project <path>]
kyn context [--max-chars 24000] [--json] [--project <path>]
kyn index [--project <path>]
kyn prepare --task "<text>" [--agent generic|codex|claude|kiro|antigravity|opencode|orca] [--max-tokens 4000] \
  [--global-policy <path>] [--checkpoint <id>] [--spec <id>] \
  [--include-knowledge] [--max-knowledge-results 3] [--json] [--project <path>]
```

## 2. Memory & Handoff

```bash
kyn checkpoint --input <file|-> [--project <path>]
kyn handoff --input <file|-> [--project <path>]
kyn memory list [--workflow <name>] [--project <path>]
kyn memory show <checkpointId> [--project <path>]
kyn resume <workflow> [--checkpoint <id>] [--spec <id>] [--max-chars 24000] [--project <path>]
```

## 3. Specifications & Quality Gates

```bash
kyn spec create --input <file|-> [--project <path>]
kyn spec list [--workflow <name>] [--project <path>]
kyn spec show <specId> [--project <path>]
kyn spec status <specId> [--project <path>]
kyn spec finish <specId> --run <runId> [--project <path>]

kyn quality plan <specId> [--project <path>]
kyn quality run <specId> --approve <approvalDigest> [--project <path>]
kyn quality history <specId> [--project <path>]
```

## 4. Harness & Orca (read-only observations)

```bash
kyn harness start --spec <specId> --agent <profile> --session <sessionId> [--contract-policy <file|->] [--project <path>]
kyn harness list [--project <path>]
kyn harness status <harnessId> [--project <path>]
kyn harness context <harnessId> [--project <path>]
kyn harness pause <harnessId> [--project <path>]
kyn harness fail <harnessId> [--project <path>]
kyn harness resume <harnessId> [--project <path>]
kyn harness cancel <harnessId> [--project <path>]
kyn harness finish <harnessId> --run <runId> [--project <path>]
kyn harness observe <harnessId> [--project <path>]
kyn harness orca-probe [--project <path>]
```

Orca `done` status never proves verified delivery. Check exact `start`/`pause`/`fail`/`resume`/`observe` flags via `kyn harness <subcmd> --help`.

## 5. Agent Control & Contracts

```bash
kyn contract create --harness <harnessId> --input <file|-> [--project <path>]
kyn contract list [--project <path>]
kyn contract history <contractId> [--project <path>]
kyn contract check <contractId> --input <file|-> [--project <path>]
kyn contract approve-action <contractId> --input <file|-> --digest <digest> --note "<text>" [--project <path>]
kyn contract usage <contractId> --tokens <count> --cost-micros <count> [--attempt <number>] [--project <path>]
kyn contract audit <contractId> [--project <path>]
kyn contract review <contractId> --kind delivery|design [--checklist <file|->] --digest <digest> --note "<text>" [--project <path>]
kyn contract finish <contractId> --run <runId> [--project <path>]

kyn control report [--project <path>]
kyn control dashboard [--project <path>]
```

Exit codes for `contract check`: `0` = `allow`, `2` = `review`, `1` = `deny` or error.

## 6. Native Runtime (opt-in hooks & detached Ed25519)

```bash
kyn runtime bind <contractId> --provider <claude|codex> --session <nativeSessionId> --public-key <pub.pem> [--project <path>]
kyn runtime config <bindingId> [--project <path>]
kyn runtime identify [--project <path>]
kyn runtime hook <bindingId> [--project <path>]
kyn runtime challenge <requestId> --input <file|-> [--project <path>]
kyn runtime delivery-request <bindingId> --digest <reviewDigest> [--project <path>]
kyn runtime approve <requestId> --signature <sig.bin> [--project <path>]
kyn runtime report [--project <path>]
kyn runtime history <bindingId> [--project <path>]
```

`kyn runtime bind` currently supports `--provider claude|codex` only (Kiro and Antigravity use cooperative contracts and host permissions). Never overwrite existing host hooks or enable bypass flags.

## 7. Knowledge Engine (Obsidian Markdown vault, `v0.10.1+`)

```bash
kyn knowledge init --vault <absPath> [--namespace <slug>] [--head-anchor <file>] [--update] [--project <path>]
kyn knowledge authority init --public-key <authority.pub.pem> [--write-policy] [--project <path>]
kyn knowledge authority show [--project <path>]
kyn knowledge reviewer challenge --reviewer <human> --public-key <pub.pem> [--json] [--project <path>]
kyn knowledge reviewer add --reviewer <human> --public-key <pub.pem> --authority-signature <sig.bin> [--project <path>]
kyn knowledge reviewer list [--project <path>]
kyn knowledge index [--include-private] [--head-anchor <file>] [--project <path>]
kyn knowledge search "<query>" [--type <type>] [--include-proposals] [--include-private] [--limit 10] [--max-chars 12000] [--head-anchor <file>] [--project <path>]
kyn knowledge propose --input <file|-> [--project <path>]
kyn knowledge recover-proposals [--dry-run] [--project <path>]
kyn knowledge review-challenge <notePath> --decision approve|reject|revoke --digest <sha256> --reviewer <human> --note "<text>" [--recorded-at <iso>] [--head-anchor <file>] [--json] [--project <path>]
kyn knowledge review <notePath> --decision approve|reject|revoke --digest <sha256> --reviewer <human> --note "<text>" --recorded-at <iso> --signature <sig.bin> [--head-anchor <file>] [--project <path>]
kyn knowledge head show [--head-anchor <file>] [--project <path>]
kyn knowledge head challenge [--anchored-at <iso>] [--head-anchor <file>] [--json] [--project <path>]
kyn knowledge head anchor --signature <sig.bin> --anchored-at <iso> --out <file> [--pin] [--project <path>]
kyn knowledge head verify --anchor <file> [--project <path>]
kyn knowledge export [--paths a.md,b.md] [--type <type>] [--max-chars 24000] [--head-anchor <file>] [--project <path>]
kyn knowledge audit [--project <path>]
```

## 8. Learning, Usage, Insights & Intelligence (`v0.11.0+`)

```bash
kyn insights report [--project <path>]
kyn usage record --input <file|-> [--project <path>]
kyn usage list [--project <path>]

kyn learning reviewer challenge|add|list
kyn learning proposals [--project <path>]
kyn learning review-challenge <proposalId> [--project <path>]
kyn learning review <proposalId> [--project <path>]
kyn learning reviews [--project <path>]
kyn learning correlate [--workflow <name>] [--min-occurrences 2] [--project <path>]
kyn learning metrics [--workflow <name>] [--min-occurrences 2] [--project <path>]
kyn learning promote <patternId> [--workflow <name>] [--id <slug>] [--type lesson|pattern|runbook|decision|architecture] [--author <label>] [--author-role agent|human] [--min-occurrences 2] [--project <path>]
kyn learning advise --task "<text>" [--workflow <name>] [--max-results 5] [--max-chars 12000] [--min-occurrences 2] [--project <path>]
```

## 9. Skill & MCP Registry

```bash
kyn registry list [--project <path>]
kyn registry show <id> [--project <path>]
kyn registry approve <id> --digest <reviewDigest> --note "<text>" [--project <path>]
kyn registry revoke <id> --digest <reviewDigest> --note "<text>" [--project <path>]
kyn registry history [--project <path>]
```

## 10. Project Explorer (`v0.12.0+` — verify with `kyn arch --help`)

Only available when `kyn --version` is `0.12.0+` and `kyn arch --help` succeeds.

```bash
kyn arch scan [--project <path>]
kyn arch apply --input <file|-> [--project <path>]
kyn arch verify [--project <path>]
kyn arch propose --input <file|-> [--project <path>]
kyn arch proposals [--project <path>]
kyn arch layout --input <file|-> [--project <path>]

kyn workflow list [--project <path>]
kyn workflow show <id> [--mode all|business|technical] [--project <path>]
kyn workflow apply --input <file|-> [--project <path>]
kyn workflow verify [id] [--project <path>]

kyn control dashboard [--out <file>] [--proposal <id>] [--serve] [--port 4310] [--project <path>]
```

Notes:
- `arch scan` is read-only (`authority: "none"`, `scannerIsProposal: true`).
- `arch verify` and `workflow verify` exit `1` on missing files, missing symbols, or stale digests.
- `control dashboard --serve` binds strictly to `127.0.0.1`, accepts `GET`/`HEAD` only (`405` on mutations), and serves offline React Flow HTML with zero CDN calls.
- Persistent files: `.kyncode/arch.{graph,workflows,layout}.json` and `.kyncode/arch.proposals/*.json`.

## 11. Autonomous Harness & Professional Platform (`>= 0.13.0` / `0.14.0`)

```bash
kyn config init [--preset hexagonal|modular-monolith|feature-sliced|custom] [--template node-ts-hexagonal|spring-modulith|python-clean|go-clean|monorepo-web-api] [--detect] [--autonomous] [--force] [--project <path>]
kyn config show|validate [--project <path>]
kyn config schema [--out <path>] [--project <path>]
kyn router plan [--stage spec_domain_docs|domain_core|adapters_contracts|client_frontend_e2e] [--data-driven] [--project <path>]
kyn memory remember --category decision|convention|gate-failure --title "<t>" --summary "<s>" [--rationale "<r>"] [--context <bc>] [--tags a,b] [--project <path>]
kyn memory recall "<query>" [--category <cat>] [--limit 10] [--max-chars 8000] [--project <path>]
kyn memory hook <onSessionCompact|onCheckpoint|onGateFailure> --input <file|-> [--project <path>]
kyn arch guard [--preset <preset>] [--source-root <dir>] [--no-cycles-check] [--project <path>]
kyn domain-check [--touched a,b] [--project <path>]
kyn contracts check|sync [--project <path>]
kyn contracts diff [--base <file-or-ref>] [--current <file>] [--allow-breaking] [--project <path>]
kyn gates plan|run [--tier 1|2|3|all] [--project <path>]
kyn runner affected|verify [--base <ref>] [--all] [--project <path>]
kyn pipeline start --name "<n>" --objective "<o>" [--autonomous] [--tasks a,b] [--project <path>]
kyn pipeline list|status <id>|advance <id>|rollback <id>|report <id> [--project <path>]
kyn mcp serve [--read-only] [--project <path>]
kyn mcp tools|config [--read-only] [--project <path>]
kyn signer status
kyn signer sign --input <file> --key <ssh-or-pem> --out <sig> [--namespace kyncode]
kyn signer verify --input <file> --public-key <file> --signature <sig> [--principal reviewer] [--namespace kyncode]
kyn hooks status|install [--pre-push] [--force] [--project <path>]
kyn metrics report [--markdown] [--out <path>] [--project <path>]
kyn control dashboard --serve [--review-actions] [--port 4310] [--project <path>]
```
