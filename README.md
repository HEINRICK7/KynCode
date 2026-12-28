# KynCode

**Governance, context and verified delivery for AI coding agents.**

KynCode is a local-first agent harness that complements Orca, Codex, Claude Code and OpenCode. It keeps project policies consistent, selects task-relevant context, preserves decisions across Git worktrees and verifies delivery against explicit acceptance criteria.

> [!NOTE]
> Development preview — v0.6.0. The complete source and eight local development commits are available in the verified Git bundle below. The browsable source branch is awaiting import; this page is a temporary publication entry point.

## Capabilities

| Engine | Purpose |
| --- | --- |
| Governance | Versioned policies and agent instruction bridges |
| Context | Task-specific retrieval with provenance and token budgets |
| Memory | Scoped checkpoints and handoffs across worktrees |
| Specifications | Explicit acceptance criteria and quality gates |
| Quality | Local execution evidence tied to a Git snapshot |
| Harness | Bounded attempts, recovery and optional Orca observations |
| Learning | Local insights, reviewable proposals and skill/MCP registry |

## Get the development preview

Download [KynCode.git.bundle](KynCode.git.bundle) from this repository, then run:

```bash
git clone --branch main KynCode.git.bundle KynCode
cd KynCode
npm ci
npm run build
```

The Git bundle includes the complete source tree, original MIT license, bilingual documentation and development history.

## Status

- 78 automated tests and five CLI integration suites passed locally.
- Real Orca session validation remains pending.
- KynCode is not a model provider, sandbox or replacement for the existing agent runner.
- Not yet published on npm.

## Provenance and license

MIT. Derived from [SophiaCode](https://github.com/DI3G0Amador/sophiaCode) by Diego Amador and contributors, from the verified upstream snapshot at [2c07fa4](https://github.com/DI3G0Amador/sophiaCode/tree/2c07fa4a3fb9840f59522611aec35eeee1f09adf).
