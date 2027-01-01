# KynCode Memory — Convenções e Checkpoints

<!-- kyn-memory-entry {"schemaVersion":1,"id":"e566ac58-ea8b-4ae1-876e-5b5684122456","createdAt":"2027-01-01T12:25:11.555Z","category":"convention","hook":"manual","title":"Symlink refusal and atomic writes on Git hooks and workspace discovery","summary":"Always validate directories and target files with lstat+realpath containment and O_CREAT|O_EXCL|O_NOFOLLOW temp-file rename (including --force paths).","rationale":"Prevented symlink traversal in git-hooks.ts and stack-detector.ts during v0.14.0 post-feature audit.","boundedContext":"security","tags":["audit","p0","symlink"],"evidence":[],"fingerprint":null} -->
### Symlink refusal and atomic writes on Git hooks and workspace discovery
- **Data:** 2027-01-01T12:25:11.555Z | **Hook:** manual | **Contexto:** security

Always validate directories and target files with lstat+realpath containment and O_CREAT|O_EXCL|O_NOFOLLOW temp-file rename (including --force paths).

**Justificativa:** Prevented symlink traversal in git-hooks.ts and stack-detector.ts during v0.14.0 post-feature audit.

**Tags:** audit, p0, symlink

<!-- kyn-memory-entry {"schemaVersion":1,"id":"5ce28fe7-f354-4de6-91ee-af69ed7efb8a","createdAt":"2027-01-01T12:25:12.589Z","category":"convention","hook":"manual","title":"Avoid mutual domain imports when deduplicating helpers","summary":"Place shared pure domain helpers (like matchesDomainGlobs) in dedicated leaf files such as src/domain/gates/domain-match.ts instead of importing back from parent model modules.","rationale":"Eliminated the gates/model.ts <-> gates/mutation.ts cycle caught by hexagonal arch guard dogfooding.","boundedContext":"architecture","tags":["audit","p1","cycles"],"evidence":[],"fingerprint":null} -->
### Avoid mutual domain imports when deduplicating helpers
- **Data:** 2027-01-01T12:25:12.589Z | **Hook:** manual | **Contexto:** architecture

Place shared pure domain helpers (like matchesDomainGlobs) in dedicated leaf files such as src/domain/gates/domain-match.ts instead of importing back from parent model modules.

**Justificativa:** Eliminated the gates/model.ts <-> gates/mutation.ts cycle caught by hexagonal arch guard dogfooding.

**Tags:** audit, p1, cycles

<!-- kyn-memory-entry {"schemaVersion":1,"id":"b7e50452-ef2f-40e5-a9ec-db6a6c4ae8f1","createdAt":"2027-01-01T12:25:13.583Z","category":"convention","hook":"manual","title":"Strip inline YAML comments before checking empty nested map headers","summary":"Apply stripInlineComment before testing whether a YAML value is empty so lines like '/ping: # health' parse as nested maps instead of string scalars.","rationale":"Caught by v0.14.0 OpenAPI diff regression test.","boundedContext":"contracts","tags":["audit","p1","openapi"],"evidence":[],"fingerprint":null} -->
### Strip inline YAML comments before checking empty nested map headers
- **Data:** 2027-01-01T12:25:13.583Z | **Hook:** manual | **Contexto:** contracts

Apply stripInlineComment before testing whether a YAML value is empty so lines like '/ping: # health' parse as nested maps instead of string scalars.

**Justificativa:** Caught by v0.14.0 OpenAPI diff regression test.

**Tags:** audit, p1, openapi

