# Project provenance

KynCode is an independent evolution of [SophiaCode](https://github.com/DI3G0Amador/sophiaCode), by Diego Amador and contributors, under the MIT license.

- Upstream source: https://github.com/DI3G0Amador/sophiaCode
- Imported snapshot: `2c07fa4a3fb9840f59522611aec35eeee1f09adf`
- The original copyright and MIT terms remain in [LICENSE](LICENSE).
- The local KynCode history begins with an import of that verified tree; it is not the complete upstream Git commit history. Refer to the upstream repository for its original history.

KynCode retains the legacy `sophiacode` executable alias and the `init`, `mvp`, `task`, `dev`, `skill`, `bridge`, `validate`, `jira`, `jira-mcp`, and `chat` commands. Existing `sophiAgents/` storage is not automatically migrated. Legacy `validate` is unavailable in projects managed by KynCode governance. See the [original documentation](https://github.com/DI3G0Amador/sophiaCode/blob/2c07fa4a3fb9840f59522611aec35eeee1f09adf/README.pt.md).

Orca, Codex, Claude Code, and OpenCode are separately maintained products. Project compatibility does not imply affiliation, endorsement, or an official integration.

## Third-party runtime and UI dependencies (v0.12.0 Project Explorer)

- `react`, `react-dom`, `@xyflow/react`, `esbuild`: licensed under the MIT License.
- `elkjs` (`elkjs/lib/elk.bundled.js`, upstream: https://github.com/kieler/elkjs): dual-licensed under `EPL-2.0 OR GPL-3.0-or-later`. KynCode consumes `elkjs` **unmodified** in Node.js for deterministic automatic graph layout (it is **not** modified, forked, or bundled into the browser UI HTML output). KynCode's own source code remains MIT-licensed. If you redistribute binaries/bundles including `elkjs`, comply with the EPL-2.0 (or GPL-3.0-or-later) notice and source-availability terms for `elkjs`.
