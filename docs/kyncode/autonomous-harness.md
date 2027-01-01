# Harness Autônomo — Especificação Implementada (`feat/autonomous-harness`)

> **Referência Base:** [Engenheiro de Software mostra como programa com I.A (Iago Freitas)](https://www.youtube.com/watch?v=h4UT2O-2FpA)  
> **Documento de origem:** `especifica_o_aut_noma_do_harness_kyncode.md`

Este módulo generaliza de forma **agnóstica de linguagem e sem novas dependências npm** as práticas de engenharia assistida por IA para dentro do KynCode, mantendo todos os guardrails de segurança existentes (nenhum auto-merge em `main`, comandos allowlisted sem shell, proteção contra symlinks e tripwire de credenciais).

## Mapeamento de módulos

| Prática do vídeo | Comando KynCode | Implementação |
| --- | --- | --- |
| Configuração unificada | `kyn config init \| show` | `.kyncode/config.json` (fallback `kyn.config.json`) — `autonomousMode`, `maxAutoFixRetries`, `rollbackOnFailure`, `requireHumanMergeReview: true` |
| Roteamento multi-provedor | `kyn router plan [--stage]` | Recomendação de agente/tier (`reasoning`/`balanced`/`fast`) por estágio sem executar LLM |
| AI Memory (passiva + ativa) | `kyn memory remember \| recall \| hook` | Journal Markdown legível em `.kyncode/memory/{decisions,conventions,gate-failures}.md` com busca BM25 e hooks `onSessionCompact`, `onCheckpoint`, `onGateFailure` |
| `docs/domain/` + glossário | `kyn domain-check` e `kyn prepare --auto-domain-docs` | Detecção de termos conflitantes e contextos tocados sem documentação |
| ArchUnit / Spring Modulith | `kyn arch guard` | Presets `hexagonal`, `modular-monolith`, `feature-sliced`, `custom` + detecção de ciclos + vazamento `domain/model` ← `api/generated` (saída JSON para autocorreção) |
| Contratos OpenAPI → Front | `kyn contracts check \| sync` | Lockfile `.kyncode/contracts.lock.json` detectando drift de triggers e bloqueando edição manual pela IA nos arquivos gerados |
| Quality Gates em camadas | `kyn gates plan \| run --tier 1\|2\|3\|all` | Tier 1 (rápido: arch-guard + manual-edit + comandos), Tier 2 (domínio + cobertura **focada em domínio** em LCOV/Istanbul/JaCoCo + docs/domain), Tier 3 (sync de contratos + integração/E2E/build) |
| Monorepo + CI local | `kyn runner affected \| verify` | Descoberta de workspaces e ordenação topológica transitiva |
| Fluxo incremental + rollback | `kyn pipeline start \| list \| status \| advance \| rollback \| report` | Estágios `spec_domain_docs` → `domain_core` → `adapters_contracts` → `client_frontend_e2e`, snapshots Git reversíveis em `refs/kyncode/checkpoints/`, rollback automático após `maxAutoFixRetries` preservando `.kyncode/memory/` e `.kyncode/reports/` |
| Accountability no Dashboard | `kyn control dashboard` | Card **Harness Autônomo & Accountability** na visão `Qualidade` + arestas com violação de `arch-guard` destacadas em vermelho (`#dc2626`) |

## Limites e segurança

- **Sem auto-merge:** `requireHumanMergeReview` é sempre `true` e não pode ser desabilitado no schema.
- **Execução segura:** comandos em `gates`, `contracts` e `runner` usam exclusivamente executáveis allowlisted com `shell: false`, timeout e ambiente sanitizado.
- **Sem SQLite nativo:** busca lexical BM25 roda em memória sobre Markdown legível versionável (zero vulnerabilidades npm adicionadas).
- **Cobertura focada em domínio:** evita metas cegas em adapters/UI; suporta `lcov`, `coverage-summary-json` e `jacoco-xml`.
- **Relatórios assíncronos:** `.kyncode/reports/pending-review.md` (ao isolar falha após rollback automático) e `.kyncode/reports/summary.md` (consolidado por bounded context, decisões autônomas, status dos gates e checkpoints prontos para revisão humana).

## Plataforma profissional (`v0.14.0`)

- **Onboarding zero-atrito:** `kyn config init --detect`, `--template <nome>`, `kyn config validate`, `kyn config schema` (schema versionado em `schemas/kyncode.config.schema.json`) e alerta de `versionDrift` no `kyn doctor`.
- **MCP Server local:** `kyn mcp serve [--read-only]`, `kyn mcp tools` e `kyn mcp config` (15 ferramentas tipadas via stdio JSON-RPC 2.0 `2025-03-26`, sem depender de shell).
- **Accountability no Explorer:** tabela **Diff por Bounded Context** + delta de cobertura de domínio + ações opt-in em `kyn control dashboard --serve --review-actions` protegidas por token CSRF por sessão (`X-KynCode-CSRF`).
- **Contratos, Mutação e Multi-linguagem:** `kyn contracts diff` (breaking changes OpenAPI 3.x), mutação opcional no Tier 3 (`stryker-json`/`pit-xml` em `domainGlobs`) e parser estrutural multi-linha sem falsos positivos de comentários para Java, Kotlin, Python, Go e Rust (`registerLanguageImportParser`).
- **Segurança operacional, CI e ROI:** `kyn signer status|sign|verify` (`ssh-agent`/`ssh-keygen -Y`/PEM), action composta `.github/actions/kyncode-gates/action.yml`, hook `kyn hooks status|install --pre-push`, `kyn metrics report [--markdown] [--out]` e `kyn router plan --data-driven`.
