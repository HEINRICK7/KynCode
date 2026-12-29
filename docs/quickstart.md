# Quickstart / Primeiros passos

[Documentation](README.md) · [Overview](../README.md) · [Português](../README.pt.md)

This tutorial verifies a real gate in a disposable Git repository, without an LLM key or an Orca installation. Os comandos são os mesmos no terminal de um worktree Orca.

## 1. Build and link the CLI

From a clone of KynCode, with Git and Node.js 24 installed:

```bash
npm ci
npm run build
npm link
kyn --version
```

The link includes the legacy `sophiacode` alias. Skip `npm link` if it would conflict with an existing global installation; replace each `kyn` with `node /absolute/path/to/KynCode/dist/index.js`.

## 2. Prepare a disposable project

Use a temporary directory to avoid changing existing files. The commands below assume a POSIX shell.

```bash
mkdir kyncode-demo && cd kyncode-demo
git init
kyn setup
kyn doctor
printf '# Demo\n\nA local task acceptance test.\n' > README.md
```

Create a real test and explicit gate configuration:

```bash
cat > demo.test.mjs <<'JS'
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('a repeated event is counted once', () => {
  assert.equal(new Set(['event-1', 'event-1']).size, 1);
});
JS
cat > .kyncode/quality.json <<'JSON'
{
  "schemaVersion": 1,
  "gates": [
    {"id":"tests", "kind":"command", "program":"node", "args":["--test", "demo.test.mjs"], "timeoutMs":60000}
  ]
}
JSON
cat > spec.json <<'JSON'
{
  "workflow": "demo",
  "title": "Deduplicate events",
  "objective": "Count a repeated event once",
  "criteria": [{"id":"dedup", "description":"Repeated events are counted once", "gates":["tests"]}]
}
JSON
```

Review the generated files and create the initial commit. Git must have a configured author identity.

```bash
git add .
git diff --cached
git commit -m "test: define local acceptance example"
kyn prepare --task "Deduplicate events" --agent codex --max-tokens 4000
```

## 3. Collect evidence and finish

```bash
kyn spec create --input spec.json
```

Copy the returned spec ID. Replace `SPEC_ID` below with that ID. Inspect the plan and only execute a gate you have reviewed.

```bash
kyn quality plan SPEC_ID
kyn quality run SPEC_ID --approve REVIEWED_DIGEST
kyn spec status SPEC_ID
kyn spec finish SPEC_ID --run RUN_ID
kyn spec status SPEC_ID
```

Replace `REVIEWED_DIGEST` with the plan's `approvalDigest`, and `RUN_ID` with the returned run ID. The final status should be `done`. If you edit the test afterward, the prior completion is stale; a new reviewed run is required. The example test demonstrates the mechanism, not a production deduplication implementation.

## 4. Knowledge, Learning and Intelligence (v0.11.0)

With an explicit local Obsidian-compatible vault outside Git and external Ed25519 public keys (keep private keys outside agent access):

```bash
kyn knowledge init --vault /path/to/obsidian-vault --namespace my-project
kyn knowledge authority init --public-key /path/to/authority.pub.pem --write-policy

# Enroll a human reviewer for both Knowledge and Learning under the SAME trust authority
kyn knowledge reviewer challenge --reviewer human:lead --public-key /path/to/lead.pub.pem --json
kyn knowledge reviewer add --reviewer human:lead --public-key /path/to/lead.pub.pem --authority-signature k-enroll.sig
kyn learning reviewer challenge --reviewer human:lead --public-key /path/to/lead.pub.pem --json
kyn learning reviewer add --reviewer human:lead --public-key /path/to/lead.pub.pem --authority-signature l-enroll.sig

# Detect recurring verified failures, promote deduplicated proposals and advise before coding
kyn learning correlate --workflow demo
kyn learning metrics --workflow demo
kyn learning promote PATTERN_ID --workflow demo
kyn knowledge review-challenge propostas/NOTE.md --decision approve --digest SHA256 --reviewer human:lead --note "Verified receipts" --json
kyn knowledge review propostas/NOTE.md --decision approve --digest SHA256 --reviewer human:lead --note "Verified receipts" --recorded-at ISO_UTC --signature review.sig
kyn knowledge head challenge --json
kyn knowledge head anchor --signature anchor.sig --anchored-at ISO_UTC --out /outside/head-anchor.json --pin
kyn learning advise --task "Deduplicate events" --workflow demo --max-chars 8000
kyn prepare --task "Deduplicate events" --include-knowledge --json
kyn knowledge audit
```

See [Knowledge Engine](kyncode/knowledge.md), [Learning Engine](kyncode/learning.md) and [Intelligence Engine](kyncode/intelligence.md) for full contracts and local-environment limits.

## 5. Project Explorer (v0.12.0)

Map the repository, document functional workflows, propose planned changes, and inspect everything offline in React Flow (no CDN, no LLM):

```bash
kyn arch scan
kyn arch apply --input arch.graph.json
kyn workflow apply --input workflow.json
kyn workflow list
kyn workflow show my-flow --mode business
kyn arch propose --input proposal.json
kyn arch verify
kyn workflow verify
kyn control dashboard --proposal my-proposal --out explorer.html
# Optional local read-only server bound strictly to 127.0.0.1
kyn control dashboard --serve --port 4319 --proposal my-proposal
```

See [Project Explorer](kyncode/explorer.md) for data files, evidence levels, `elkjs` licensing boundaries, and scanner limits.

## 6. Next steps with an agent

In a real project, adapt the policy, scope and gates to your stack. Use [Orca integration](kyncode/orca.md), [Memory](kyncode/memory.md), [Harness](kyncode/harness.md), and [Quality](kyncode/quality.md) to coordinate work and recovery. Run `kyn --help` or `kyn quality --help` to explore the CLI.
