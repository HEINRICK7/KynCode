# Intelligence Engine (v0.11.0) — Inteligência acumulativa baseada em evidências

[Documentação](../README.md) · [Learning Engine](learning.md) · [Knowledge Engine](knowledge.md) · [Arquitetura](../architecture.md)

O Intelligence Engine (`v0.11.0`) conecta evidências verificáveis do **Quality Engine**, **Harness**, **Agent Control** e **Knowledge Engine** para detectar recorrências determinísticas, promover propostas com proveniência e deduplicação para o vault Obsidian, auditar obsolescência e oferecer recomendações preventivas antes de novas implementações — **sem LLM, sem banco de dados externo, sem autoaprovação e sem alteração automática de políticas**.

> [!IMPORTANT]
> **Recorrência não prova causalidade.** Notas aprovadas e avisos preventivos continuam sendo dados de referência (`authority: "none"`, `untrustedData: true`, `policyChanged: false`). Nenhuma proposta gerada por `kyn learning promote` é autoaprovada e nenhuma nota privada é incluída em correlações, métricas de conteúdo, auditorias ou recomendações (exibindo apenas a contagem opaca `privateNotesOmitted`).

## Comandos

```bash
kyn learning correlate [--workflow <nome>] [--min-occurrences 2] [--project <raiz>]
kyn learning metrics [--workflow <nome>] [--min-occurrences 2] [--project <raiz>]
kyn learning promote <patternId> [--workflow <nome>] [--id <slug>] [--type lesson|pattern|runbook|decision|architecture] [--author <label>] [--author-role agent|human] [--min-occurrences 2] [--project <raiz>]
kyn learning advise --task "<descrição da tarefa>" [--workflow <nome>] [--max-results 5] [--max-chars 12000] [--min-occurrences 2] [--project <raiz>]
kyn knowledge audit [--project <raiz>]
```

- **`correlate`:** cruza recibos de qualidade, eventos de interrupção/pausa do Harness, bloqueios de contratos do Agent Control e notas públicas (`visibility: project`) do vault para detectar:
  - `recurring_gate_failure` (agrupado por `workflow` + `configDigest` + `gateId`),
  - `recurring_harness_interruption`,
  - `recurring_quality_invalidation`,
  - `recurring_control_blocker`,
  - `recurring_knowledge_staleness`.
  Não inclui stdout/stderr brutos nem diagnósticos textuais não sanitizados.
- **`metrics`:** calcula métricas de **recorrência** (`totalPatterns`, `byKind`, `totalPromotions`, `approvedPromotions`), **cobertura** (`workflowCoverageRatio`, `approvedNotes`, `pendingProposals`, `privateNotesOmitted`) e **obsolescência** (`staleNotes`, `revokedNotes`, `stalenessRatio`, `obsolescenceRatio`).
- **`promote`:** converte um `patternId` atual em uma proposta em `propostas/` com `status: proposed`, `authorRole: "agent"` (padrão) e `provenance` apontando para os recibos correlacionados. Deduplica por `(projectId, vaultId, patternKey)` em `intelligence/v1/promotions/` para evitar duplicatas no Obsidian.
- **`knowledge audit`:** verifica notas `project` em busca de aprovações `stale` ou `revoked`, `status: accepted` manual sem recibo assinado, propostas pendentes e evidências inválidas (`missing_repo_file`, `changed_provenance_digest`, `missing_quality_run`, `invalidated_quality_run`, `missing_spec`, `missing_harness_run`, `missing_harness_event`, `missing_control_contract`, `missing_referenced_note`, `changed_referenced_note_digest`). **Nunca altera notas nem políticas.**
- **`learning advise`:** antes de uma nova tarefa, retorna passagens **somente de notas `project` com aprovação Ed25519 atual**, avisos para notas `stale`/`revoked` relevantes (sem corpo) e padrões recorrentes ativos, respeitando `--max-chars` sobre a resposta JSON formatada inteira (`budgetScope: "full-json-response"`).
- **Consistência de snapshot único:** `KnowledgeService.snapshotForIntelligence()` lê o corpus e verifica os recibos Ed25519 `v2` em um único snapshot (`sha256Text(content) === note.sha256 === receipt.contentDigest`), impedindo que uma edição concorrente no vault seja associada a uma aprovação anterior.
- **Reutilização da autoridade compartilhada:** propostas promovidas para o Obsidian e propostas de aprendizado usam a mesma autoridade Ed25519 (`kyn knowledge authority init` / `.kyncode/knowledge-trust.json`), sem mecanismos paralelos de confiança.
