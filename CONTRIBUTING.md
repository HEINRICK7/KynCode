# Contributing to KynCode

[Português (Brasil)](CONTRIBUTING.pt.md) · [Architecture](docs/architecture.md) · [Roadmap](docs/kyncode/roadmap.md)

Contributions that improve agent continuity, observable behavior, reproducible verification and simplicity are welcome. Start with a reproducible problem or a concrete acceptance criterion rather than a proposed abstraction alone.

## Development setup

Fork or clone the repository, install Git and Node.js 24, and run:

```bash
npm ci
npm run build
npm run verify
```

Use `npm run test` for Vitest watch mode. `npm run verify` runs formatting, lint, typechecking, unit tests, build and all seven CLI integration scenarios.

## Design and tests

- Model behavior and invariants in the domain, not in CLI output or persistence.
- Keep application use cases focused; depend on small ports when they protect a real boundary.
- Put filesystem, Git, subprocess and provider-specific adapters in infrastructure; keep presentation thin.
- Use RED → GREEN → REFACTOR for behavior changes. Test the expected state, constraints, transitions and observable results, not incidental implementation details.
- Preserve the original SophiaCode command contracts unless a migration is explicitly scoped and tested.
- Add integration tests when touching worktree identity, file persistence, process execution or external-agent adapters.
- Never introduce raw model conversations, personal credentials, or private project data in tests or fixtures.

The [project governance policy](.kyncode/governance.md) and [AGENTS.md](AGENTS.md) apply to both humans and coding agents. Prefer smaller changes over broad refactors.

## Pull requests

1. Create a focused branch, such as `fix/context-budget`.
2. Add a failing acceptance test when applicable, implement the minimal correction, and refactor carefully.
3. Run `npm run verify`; document any checks that could not run.
4. Update relevant documentation and the changelog for user-visible changes.
5. Submit a PR with motivation, behavior, evidence, and remaining limitations.

Use clear Conventional Commit messages, e.g. `fix(memory): reject ambiguous workflow heads` or `docs: clarify Orca integration limits`.

Report sensitive security findings according to [SECURITY.md](SECURITY.md), not in a public issue. Read the [community guidelines](CODE_OF_CONDUCT.md).
