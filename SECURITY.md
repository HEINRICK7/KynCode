# Security policy

KynCode is a development preview. The latest development branch is the current target for security fixes; previous versions do not have a guaranteed support period.

## Report a vulnerability

Please use GitHub's private vulnerability reporting from the repository's **Security** tab if it is enabled. If unavailable, open a minimal issue asking for a private contact channel without including exploit details, secrets, real customer data or credentials. Do not post sensitive evidence in public discussions.

Include the affected version, environment, minimal reproduction, observed impact and a safe description of the expected behavior. There is no promised response-time SLA.

## Trust boundaries

- KynCode is not a sandbox, an identity provider, or a tamper-proof audit system.
- Configured quality gate programs run with the local user's permissions. Review executable paths, scripts and dependencies; never run gates from an untrusted checkout without inspection.
- A plan digest identifies reviewed content, not the person approving it. Snapshot checks do not cover every external dependency or concurrent change.
- Context and runtime records should exclude credentials, private conversations and personal data. Built-in secret detection is a limited defense, not a comprehensive scanner.
- Runtime and Knowledge records are local to a Git clone. In the Knowledge Engine (`v0.10.1`), reviewer keys must be signed by an independent Ed25519 trust authority (optionally pinned in `.kyncode/knowledge-trust.json`), every review receipt signs all metadata (`kyncode:knowledge-review-signature:v2`), and tail-truncation/rollback is checked against local high-water marks, the vault mirror `.kyncode-chain-head.json`, and an optional authority-signed external head anchor. Against an attacker with full local write access to the clone, vault, and anchor file simultaneously, external out-of-band storage (or read-only/CI-pinned anchor) and OS-level key isolation are required.
- Filesystem permissions and backups remain the operator's responsibility.
- Orca session labels are identifiers, not authentication tokens. Observations and skill/MCP registry approval do not expand permissions or authorize tool execution.
- The inherited interactive model and Jira features have separate integration behavior. Review data being sent to providers; new local workflows do not need model credentials.

See the detailed [Quality contract](docs/kyncode/quality.md), [Memory contract](docs/kyncode/memory.md), and [Harness contract](docs/kyncode/harness.md).
