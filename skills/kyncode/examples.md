# KynCode CLI — JSON Input & Output Examples

Every JSON block below uses illustrative placeholders (never real credentials, private keys, or live IDs). Replace IDs and digests with values returned by real CLI runs.

## 1. `kyn doctor` (output)

```json
{
  "ready": true,
  "policy": {
    "path": ".kyncode/governance.md",
    "ready": true
  },
  "bridges": [
    { "path": "AGENTS.md", "ready": true },
    { "path": "CLAUDE.md", "ready": true },
    { "path": "GEMINI.md", "ready": true },
    { "path": ".kiro/steering/kyncode.md", "ready": true }
  ],
  "kyncodeVersion": "0.12.0",
  "scope": "project",
  "skillsSource": "/path/to/KynCode/skills",
  "profiles": ["generic", "codex", "claude", "kiro", "antigravity", "opencode", "orca"],
  "integrations": {
    "codex": {
      "id": "codex",
      "displayName": "Codex",
      "profile": "codex",
      "runtimeGatewaySupported": true,
      "hooks": {
        "path": "~/.codex/hooks.json",
        "status": "present_preserved",
        "modifiedByKyncode": false
      }
    }
  },
  "warnings": []
}
```

## 2. `.kyncode/quality.json` (project gate configuration)

```json
{
  "schemaVersion": 1,
  "gates": [
    {
      "id": "tests",
      "kind": "command",
      "program": "npm",
      "args": ["run", "test:run"],
      "timeoutMs": 60000
    },
    {
      "id": "architecture",
      "kind": "architecture",
      "sourceRoot": "src"
    }
  ]
}
```

## 3. `kyn spec create --input -` (input)

```json
{
  "workflow": "payments",
  "title": "Prevent duplicate webhook processing",
  "objective": "Ensure repeated payment events are recorded only once",
  "criteria": [
    {
      "id": "dedup",
      "description": "Repeated events do not create duplicate entries",
      "gates": ["tests"]
    },
    {
      "id": "layers",
      "description": "Domain does not import infrastructure or UI",
      "gates": ["architecture"]
    }
  ]
}
```

## 4. `kyn checkpoint --input -` and `kyn handoff --input -` (input)

Use `status: "in_progress" | "ready" | "blocked"` for `checkpoint` and `"ready" | "blocked"` for `handoff`. Omit `parentId` only on the first checkpoint of a workflow.

```json
{
  "workflow": "payments",
  "agent": "codex",
  "session": "session-01",
  "objective": "Deduplicate incoming payment webhooks",
  "status": "ready",
  "decisions": ["Keep deduplication rule in domain layer"],
  "completed": ["Added failing regression test"],
  "filesChanged": ["src/domain/payment.ts", "tests/payment.test.ts"],
  "checks": [
    {
      "name": "test:run",
      "status": "passed",
      "evidence": "12/12 passing locally"
    }
  ],
  "blockers": [],
  "nextAction": "Request review of quality plan before running spec finish"
}
```

## 5. Agent Control policy (`--contract-policy` / `kyn contract create`) and `contract check`

Contract policy JSON:

```json
{
  "reads": ["src/**", "tests/**", "package.json", "AGENTS.md"],
  "writes": ["src/domain/payment/**", "tests/payment.test.ts"],
  "deny": ["src/domain/payment/private/**"],
  "commands": [{ "program": "npm", "args": ["run", "test:run"] }],
  "tools": ["browser.inspect"],
  "tokenLimit": 25000,
  "costLimitMicros": 2000000,
  "designReview": false
}
```

`kyn contract check <contractId> --input -` action payload:

```json
{
  "kind": "write",
  "target": "src/domain/payment/dedup.ts",
  "args": []
}
```

## 6. `kyn knowledge propose --input -` (input)

Proposals are created as unreviewed drafts in `propostas/`. Approval always requires a detached Ed25519 signature from an authority-enrolled human reviewer.

```json
{
  "id": "adr-001-dedup",
  "type": "decision",
  "visibility": "project",
  "title": "Store idempotency keys in domain model",
  "summary": "Keep webhook deduplication deterministic and independent of transport.",
  "body": "# Context\n\nWebhooks may arrive more than once.\n\n# Decision\n\nDeduplicate inside domain.",
  "author": "agent:codex",
  "authorRole": "agent",
  "provenance": [
    {
      "kind": "git",
      "ref": "0000000000000000000000000000000000000000",
      "path": "src/domain/payment.ts"
    }
  ]
}
```

## 7. Project Explorer (`v0.12.0+` — check `kyn arch --help` first)

Minimal `arch.graph.json` (`kyn arch apply --input -`):

```json
{
  "schemaVersion": 1,
  "project": "demo",
  "updatedAt": "2026-12-29T10:00:00.000Z",
  "domains": [
    {
      "id": "payments",
      "label": "Payments",
      "description": "Payment ingestion and deduplication"
    }
  ],
  "nodes": [
    {
      "id": "pay-domain",
      "label": "Payment Domain",
      "kind": "module",
      "layer": "domain",
      "domain": "payments",
      "responsibility": "Validates and deduplicates payment events",
      "files": ["src/domain/payment.ts"],
      "symbols": ["deduplicatePayment"],
      "tests": ["tests/payment.test.ts"],
      "specIds": [],
      "knowledgeRefs": [],
      "verificationState": "verified_code",
      "evidence": [{ "source": "ast", "file": "src/domain/payment.ts" }]
    }
  ],
  "edges": []
}
```

Minimal `workflow.json` (`kyn workflow apply --input -`):

```json
{
  "id": "receive-payment",
  "name": "Receive Payment",
  "category": "business",
  "status": "implemented",
  "summary": {
    "business": "Validates an incoming payment event once before storing it.",
    "technical": "Runs deduplicatePayment in domain layer."
  },
  "entryPoint": "validate-event",
  "specIds": [],
  "knowledgeRefs": [],
  "steps": [
    {
      "id": "validate-event",
      "label": "Validate and deduplicate",
      "kind": "action",
      "responsibility": "Reject duplicate payment events",
      "businessExplanation": "Prevents charging or crediting the same event twice.",
      "technicalExplanation": "Calls deduplicatePayment in src/domain/payment.ts.",
      "inputs": ["Raw event"],
      "outputs": ["Validated event"],
      "businessRules": ["One record per event ID"],
      "nodeId": "pay-domain",
      "files": ["src/domain/payment.ts"],
      "symbols": ["deduplicatePayment"],
      "tests": ["tests/payment.test.ts"],
      "evidenceLevel": "verified_code",
      "evidence": [{ "source": "ast", "file": "src/domain/payment.ts" }]
    }
  ],
  "transitions": []
}
```

Minimal planned proposal (`kyn arch propose --input -`):

```json
{
  "schemaVersion": 1,
  "id": "retry-queue",
  "title": "Add failed-event retry queue",
  "objective": "Recover missed webhook notifications without changing existing ingestion.",
  "createdAt": "2026-12-29T10:00:00.000Z",
  "author": "agent:codex",
  "status": "planned",
  "summary": {
    "business": "Ensures missed events are reprocessed automatically.",
    "technical": "Adds a worker module linked to pay-domain."
  },
  "addNodes": [
    {
      "id": "retry-worker",
      "label": "Retry Worker (planned)",
      "kind": "worker",
      "layer": "worker",
      "domain": "payments",
      "responsibility": "Reprocesses missed payment events",
      "files": ["src/worker/retry.ts"],
      "symbols": [],
      "tests": [],
      "specIds": [],
      "knowledgeRefs": [],
      "verificationState": "planned",
      "evidence": [{ "source": "proposal", "note": "Not implemented yet" }]
    }
  ],
  "modifyNodes": [
    {
      "id": "pay-domain",
      "reason": "Expose retry eligibility helper",
      "files": ["src/domain/payment.ts"]
    }
  ],
  "removeNodeIds": [],
  "addEdges": [
    {
      "id": "e-retry-domain",
      "from": "retry-worker",
      "to": "pay-domain",
      "relation": "depends_on",
      "label": "checks idempotency",
      "reason": "Reuses deduplication invariant",
      "evidenceLevel": "planned",
      "evidence": [{ "source": "proposal", "note": "Planned edge" }]
    }
  ]
}
```
