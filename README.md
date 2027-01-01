# KynCode

**Governance, context and verified delivery for AI coding agents.**

KynCode is a local-first agent harness for teams that already use Orca, Codex, Claude Code, OpenCode or other coding agents. Give each agent the right project context, preserve decisions across worktrees, and verify delivery against explicit acceptance criteria — without replacing your existing agent runner.

[Português (Brasil)](README.pt.md) · [Quickstart](docs/quickstart.md) · [Documentation](docs/README.md) · [Architecture](docs/architecture.md) · [Roadmap](docs/kyncode/roadmap.md)

> [!NOTE]
> **Development preview — v0.14.0.** The local CLI, worktree flows, hardened governed Knowledge Engine, shared-authority Ed25519 Learning reviews, Intelligence Engine, **Project Explorer** (with bounded-context diff and opt-in CSRF-protected `--serve --review-actions`), **Autonomous Harness** (`config init --detect`, JSON Schema, Markdown+BM25 memory journal, active `arch guard` across TS/JS/Java/Kotlin/Python/Go/Rust, `domain-check`, OpenAPI semantic `contracts diff`, tiered gates with domain-only coverage & mutation testing, monorepo runner, staged auto-rollback pipeline), thin local **MCP stdio server** (`kyn mcp serve`), OpenSSH `ssh-agent`/sshsig signer (`kyn signer`), reusable GitHub Action, managed `pre-push` hook, and ROI metrics (`kyn metrics report`, `kyn router plan --data-driven`) are implemented and automatically verified.

## Why KynCode?

Agent runners manage sessions and tools. KynCode provides the project-level contracts that make independent sessions easier to coordinate and review.

| Capability | What it provides |
| --- | --- |
| Governance | Versioned project rules and non-destructive `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, and `.kiro/steering/kyncode.md` bridges plus adapted reusable skills |
| Context | Task-specific retrieval with source lines, relevance, digests and estimated token budgets |
| Memory | Immutable, scoped checkpoints and handoffs shared across worktrees of one Git clone |
| Specifications | Explicit acceptance criteria connected to configured quality gates |
| Quality | Reviewable execution plans, real process results and snapshot-bound completion receipts |
| Harness | Bounded attempts, checkpoints, interruption and recovery records, optional Orca observations |
| Agent contracts | Deny-by-default action checks, write scope, budget, audit and delivery review |
| Native runtime | Claude/Codex hook adapters, detached Ed25519 command/delivery review, sanitized receipts |
| Learning | Local historical metrics, evidence-linked proposals and reviewable skill/MCP metadata |
| Knowledge | Governed Markdown/Obsidian vault indexing, search, proposals, human review receipts, export and opt-in context integration |
| Project Explorer | Offline React Flow map of architecture, workflows, planned proposals, 3-way impact, quality and approved Obsidian decisions |

## How it fits together

```mermaid
flowchart LR
    H[Developer] --> O[Orca or existing agent runner]
    O --> A[Coding agent in Git worktree]
    A <-->|Read context and record progress| K[KynCode CLI]
    K --> P[Project policies and specs]
    K --> M[Local checkpoint and harness history]
    K --> Q[Quality gates and evidence]
    Q --> R[Reviewed delivery]
```

KynCode is a coordination and verification layer, not a replacement for Orca, a model provider, a sandbox or an authorization system.

## Get started

**Requirements:** Git, Node.js 24 and npm. Linux is the environment used for the current automated end-to-end checks.

```bash
git clone https://github.com/HEINRICK7/KynCode.git
cd KynCode
npm ci
npm run build
npm link
kyn --version
```

`npm link` also exposes the legacy `sophiacode` alias. If that could conflict with an existing installation, skip it and invoke `node /absolute/path/to/KynCode/dist/index.js` instead.

### Install without cloning (release tarball)

Every tagged release ships the exact `kyncode-<version>.tgz` that CI built and verified with `npm run test:pack:e2e`, so you can adopt KynCode in a real project without cloning this repository:

```bash
# global install
npm install -g https://github.com/HEINRICK7/KynCode/releases/download/v0.14.0/kyncode-0.14.0.tgz
kyn --version

# or pinned per project
npm install --save-dev https://github.com/HEINRICK7/KynCode/releases/download/v0.14.0/kyncode-0.14.0.tgz
npx kyn doctor
```

The tarball exposes the `kyn`, `kyncode` and legacy `sophiacode` binaries and ships the published JSON Schema (`kyn config schema`), the agent skills catalog and the Explorer bundle. `kyn doctor` reports `versionDrift` when installed skills do not match the CLI, and `kyn setup --scope user` refreshes every agent directory at once.

In the root of your own Git project or Orca worktree:

```bash
kyn setup
kyn config init --detect   # autodetect stack, tiered gates and monorepo packages
kyn config validate
kyn doctor
kyn context
kyn index
kyn prepare --task "Implement and test a new feature" --agent codex --max-tokens 4000
```

If your agent runs in a restricted sandbox that blocks shell access, start the local MCP server instead and let it call the same governed read-only tools: `kyn mcp serve --read-only`.

Review the generated governance policy and bridge changes before committing them. You can use KynCode without an LLM API key for its new local workflows. The legacy SophiaCode commands may still use external model providers.

Follow the [hands-on quickstart](docs/quickstart.md) to create a real specification, run a gate and verify a completion. See the [Orca integration guide](docs/kyncode/orca.md) for multi-worktree use.

## The agent workflow

| Step | Commands | Result |
| --- | --- | --- |
| Set up | `kyn setup`, `kyn doctor` | Project rules and diagnostic |
| Define | `kyn spec create` | Acceptance criteria |
| Prepare | `kyn prepare`, `kyn harness context` | Relevant context and provenance |
| Execute | `kyn harness start --contract-policy`, `kyn checkpoint` | Attempt and progress records |
| Transfer | `kyn handoff`, `kyn resume` | Explicit recovery context |
| Verify | `kyn quality plan`, `kyn quality run` | Reviewable, snapshot-bound evidence |
| Deliver | `kyn spec finish`, `kyn contract audit`, `kyn contract finish` | Completion tied to current evidence |
| Improve | `kyn insights report`, `kyn learning proposals`, `kyn registry list` | Historical insights and review candidates |

**Contracts (0.7):** [Agent Control](docs/kyncode/control.md) binds a reviewed scope to an attempt, blocks noncompliant delivery and generates an offline dashboard with `kyn control dashboard`. KynCode itself enables strict contracts for new executions.

**New in 0.8:** [Native Runtime](docs/kyncode/runtime.md) adds documented Claude Code and Codex hook adapters, detached Ed25519 reviews and correlated observations. Installation is explicit; a real provider/Orca host validation remains outstanding.

**New in 0.11:** [Intelligence Engine](docs/kyncode/intelligence.md) connects Quality, Harness, Agent Control and Knowledge Engine via `kyn learning correlate | metrics | promote | advise` and `kyn knowledge audit`, turning recurring verified failures into deduplicated, provenance-linked proposals for human Ed25519 review and preventive guidance — with zero LLMs, databases, auto-approval, policy edits or private-note leakage.

**New in 0.12:** [Project Explorer](docs/kyncode/explorer.md) adds `kyn arch scan | apply | verify | propose | proposals | layout`, `kyn workflow list | show | apply | verify`, and an offline React Flow dashboard (`kyn control dashboard --out | --proposal | --serve`).

**Autonomous Harness (`feat/autonomous-harness`):** [Autonomous Harness](docs/kyncode/autonomous-harness.md) adds `kyn config`, `kyn router`, `kyn memory remember|recall|hook`, `kyn arch guard`, `kyn domain-check`, `kyn contracts`, `kyn gates` (Tier 1/2/3 + domain-only coverage), `kyn runner`, and `kyn pipeline` (reversible checkpoints, auto-rollback, and asynchronous accountability reports).

Every command supports help through `--help`. The [documentation index](docs/README.md) links to detailed contracts and examples.

## Project boundaries

- New workflows run locally. Memory and receipts live in the Git common directory, shared across worktrees of one clone, not synchronized between machines.
- The quality runner executes configured local programs after plan review. It is not a sandbox; review scripts and dependencies before execution.
- Runtime only covers events received by enabled hooks; it is not an OS sandbox. Keep the reviewer private key outside the agent’s access.
- Contracts check proposed actions and enforce completion in KynCode, not automatic interception of the external agent.
- The approval digest binds the reviewed plan, not a person's identity. Completion depends on applicable evidence; it does not prove that a model obeyed every instruction.
- Orca observations are read-only and optional. KynCode does not launch, stop or monitor external processes continuously.
- Token budgets are estimates. Usage reporting is explicit; learning does not automatically modify policies, and registry approval does not install or connect tools.

## Develop and contribute

```bash
npm ci
npm run build
npm run verify
```

See [contribution guidelines](CONTRIBUTING.md), [security](SECURITY.md), [changelog](CHANGELOG.md) and the [development roadmap](docs/kyncode/roadmap.md). GitHub Actions are configured to run the same checks on pull requests and pushes to `main`. Release packaging is a manual preview; no automatic npm publishing is configured.

## License and provenance

MIT. KynCode builds on [SophiaCode](https://github.com/DI3G0Amador/sophiaCode) by Diego Amador and contributors, using the verified upstream snapshot at [`2c07fa4`](https://github.com/DI3G0Amador/sophiaCode/tree/2c07fa4a3fb9840f59522611aec35eeee1f09adf). The original license and legacy commands are preserved. See [NOTICE](NOTICE.md) and [LICENSE](LICENSE) for attribution and compatibility.

## Agent continuity

See [GUIA_PARA_AGENTE.md](GUIA_PARA_AGENTE.md) (Portuguese) for the agent handoff guide, guardrails, verification baseline (`v0.12.0`) and real-project adoption guidance.
