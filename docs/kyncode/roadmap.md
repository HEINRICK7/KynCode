# KynCode — PRD e roadmap incremental

## Propósito
Criar um núcleo local-first e independente de fornecedor para que agentes iniciados pelo Orca compartilhem políticas, conhecimento contextual, especificações verificáveis, memória persistente e validações de entrega. O Orca gerencia execução; KynCode não replica worktrees, terminais, bots ou orquestradores.

## Fase 1 — Fundação
- [x] Base SophiaCode identificada e árvore verificada.
- [x] CLI kyn 0.1.0; manter compatibilidade com o binário e armazenamento legados.
- [x] Bíblia Técnica em política local versionável, sem LLM.
- [x] Bridges não destrutivas com AGENTS.md e CLAUDE.md.
- [x] Contexto de política e arquitetura legada com orçamento e omissões explícitas.
- [x] Doctor automatizável e testes de comportamento.
- [x] Publicação do repositório KynCode e histórico local (import do snapshot upstream).
- [ ] Teste no Orca do Henrique, em dois agentes e dois worktrees.

## Fase 2 — Memória e handoff

Persistir checkpoint versionado por workflow (objetivo, decisões, arquivos alterados, testes, bloqueios, próxima ação), com identidade de projeto e worktree. Começar com arquivo por sessão e leitura determinística. Não compartilhar estado mutável por symlink global. Aprendizados só viram políticas após revisão humana. Não incluir credenciais, conteúdo bruto de sessões ou informação de outros projetos por padrão.

Critério: agente B recebe checkpoint de A e retoma uma tarefa sem repetir a decisão; revisões concorrentes não se sobrescrevem.

- [x] Checkpoints versionados, imutáveis via CLI, UUID e relacionamento pai.
- [x] Identidade local e isolamento de projetos/worktrees; memória comum no mesmo clone Git.
- [x] Validação estrutural, rejeição básica de credenciais e publicação atômica.
- [x] Comandos checkpoint, handoff, memory list/show e resume com contexto e orçamento.
- [x] Cabeças divergentes exigem escolha; E2E em processos independentes e worktrees reais.
- [ ] Validar retomada com agentes reais e Orca instalado.
- [ ] Política de retenção, exportação e migração futura; não sincronizar entre clones sem autorização.

Ver [contrato de memória](memory.md).

## Fase 3 — Quality e Spec engines
Reaproveitar os modelos de MVP/task existentes. Especificar critérios mensuráveis, estados e transições; implementar gates configurados explicitamente com exit code, timeout e evidências. Fechamento requer todos os gates obrigatórios e tarefas verificadas; nunca marcar tudo done apenas pela solicitação do agente. Não executar comandos extraídos de documentos de contexto.

Critério: teste obrigatório falhou → tarefa não pode finalizar; correção → revalidação → sucesso; evidências persistidas.

- [x] Specs imutáveis, critérios e associação explícita a gates.
- [x] Configuração explícita e plano revisável com digest de aprovação.
- [x] Execução de processos, timeout, limite de saída e evidência real sem logs brutos.
- [x] Gate de arquitetura AST TypeScript/JavaScript para domain/application.
- [x] Recibos de run e conclusão associados ao worktree, configuração, spec e snapshot.
- [x] Bloqueio de resultados falhos/antigos e invalidação após mudança.
- [x] Integração opcional com resume, guard do validate legado e E2E.
- [ ] Testar dentro do Orca real, validar gates específicos de cada stack e migrar MVPs/tasks legados.
- [ ] Autorização autenticada e execução isolada permanecem fora desta fase.

Ver [contrato Quality/Spec](quality.md).

## Fase 4 — Context engine e adaptadores
Seleção por tarefa, proveniência, orçamento em tokens mediante tokenizer opcional, políticas globais vs locais, descoberta de contexto com índice local. Instruções universalmente portáveis; adapters Codex, Claude, OpenCode e Orca via contratos pequenos e somente quando houver variação real.

Critério: contexto tem fonte e justificativa, política obrigatória nunca é truncada, arquivos sensíveis excluídos.

- [x] Manifesto revisável de documentos e limites de leitura local.
- [x] Índice lexical BM25 em memória, reconstruído no worktree atual a cada chamada.
- [x] Passagens com caminho, linhas, digest, termos e score de relevância.
- [x] Políticas integralmente obrigatórias, global explícita e orçamento estimado do prompt.
- [x] Perfis de instrução generic, Codex, Claude, OpenCode e Orca.
- [x] Anexos explícitos de checkpoint e spec; validação de workflow e escopo.
- [x] Testes de regressão e CLI E2E em worktrees.
- [ ] Tokenizer por modelo e ranking semântico, ambos opcionais após necessidade medida.
- [ ] Teste integrado com agente e runtime Orca reais.

Ver [contrato Context Engine](context.md).

## Fase 5 — Harness integrado ao Orca
Validar CLI e hooks oficialmente disponíveis (não presumir versão ou flags). Integrar aos runs, eventos e checkpoints de execução existentes. Permissões permanecem explícitas e controladas pelo agente/Orca; KynCode não é sandbox. Registre tentativas, falhas, retomada e limites de execução.

Critério: agente novo executa planejamento, implementação e qualidade no Orca com estado auditável; retomada após falha conserva evidências.

- [x] Máquina de estados versionada, eventos imutáveis com sequência e publicação concorrente protegida.
- [x] Registro de spec, agente/sessão, escopo de worktree, prazo lógico e limites de tentativas.
- [x] Pausa/falha/retomada explícita usando checkpoints, contexto integrado e confirmação declarada.
- [x] Conclusão condicionada a recibos atuais de qualidade e spec; status informa evidência obsoleta.
- [x] Adapter read-only para CLI Orca, probe e observação de sessão sem tratar estado done como conclusão.
- [x] E2E real Git/CLI e fixture de integração do Orca.
- [ ] Teste no Orca e LLM reais; validar lifecycle hooks e integração com hosts/versões diferentes.
- [ ] Monitoramento contínuo ou acionamento por hooks, controle de processos e autenticação continuam fora do escopo.

Ver [contrato de Harness](harness.md).

## Fase 6 — Aprendizado e observabilidade
Registry de skills/MCPs com autorização e proveniência; telemetria local opt-in, métricas de custo somente se o agente expuser dados confiáveis, geração de propostas de melhoria e governança de design. Nunca enviar código ou memória para terceiros sem consentimento explícito.

- [x] Métricas históricas locais por workflow, gate/configuração e agente, com invalidações e proveniência.
- [x] Uso opt-in por tentativa encerrada, fonte declarada, cobertura e orçamento consultivo.
- [x] Recomendações determinísticas de investigação de recorrências, revisão imutável vinculada à evidência, sem modificar política.
- [x] Registry local de skill/MCP com SHA-256, revisão, revogação e referências remotas não verificadas, sem conectar/instalar.
- [x] Duas skills portáteis de governança e design para revisão explícita.
- [x] E2E local em worktrees com qualidade, retomada, consumo declarado, propostas e registry.
- [ ] Importadores de uso autenticados por fornecedor, monitoramento em tempo real.
- [ ] Avaliar aprendizado e eficiência em tarefas reais comparáveis; não concluir causalidade a partir das contagens.
- [ ] Integrar e validar no Orca real, sem instalar hooks ou habilitar ferramentas automaticamente.

Ver [Learning](learning.md) e [Registry](registry.md).

## Fase 7 — Agent Control (v0.7)
- [x] Contratos imutáveis ligados a spec, harness, baseline e worktree.
- [x] Preflight deny-by-default, aprovação de comando/tool vinculada a snapshot, modo estrito opt-in.
- [x] Auditoria de escopo Git, credenciais comuns, sobreposição entre contratos e orçamento por tentativa.
- [x] Checklist visual manual, gates atuais, review humano e finalização integrada ao harness.
- [x] Relatório local dos contratos, histórico de recibos e dashboard HTML offline.
- [ ] Interceptação real de ferramentas, execução isolada e autenticação de revisão.
- [ ] Telemetria autenticada de provedor, análise de segurança profunda, revisão visual automatizada e validação com instalação real do Orca.

Ver [Agent Control](control.md).

## Fase 8 — Native Runtime (v0.8)
- [x] Adaptadores PreToolUse de Claude Code e Codex, configuração gerada opt-in, ausência de instalação automática.
- [x] Binding imutável de sessão nativa, worktree, tentativa e chave pública; proteção de configuração.
- [x] Comandos literais revisados com assinaturas Ed25519 destacadas, snapshot atual e domínio de aprovação.
- [x] Evidências pre/post correlacionadas, auditoria sanitizada, assinatura de entrega e modo estrito opcional.
- [x] Dashboard/relatório com runtime, testes de integração com Git e fixtures JSON.
- [ ] Validar instalação e cobertura nas versões reais do Orca/Claude/Codex; configurar isolamento e identidade independente de revisão.
- [ ] Automação de consumo de provedores com proveniência, controle de cobrança e teste visual automatizado.

Ver [Native Runtime](runtime.md).

## Próxima fase: 9 — Uso diário e medição em projetos reais
Consolidado o núcleo até a `v0.12.0` (Governance, Context, Memory, Quality, Harness, Learning com autoridade compartilhada Ed25519, Agent Control, Native Runtime, Knowledge Engine endurecido, Intelligence Engine e Project Explorer visual offline), a prioridade deixa de ser adicionar novos módulos e passa a ser **usar o KynCode diariamente em projetos reais** (como **NaConta**, **Plantoo** e **Visada Insights**), medindo redução real de retrabalho, erros recorrentes, consumo de contexto e violações arquiteturais, além de validar isolamento de chaves no sistema operacional e hooks nativos do Claude Code/Codex.

## Project Explorer (v0.12.0)
- [x] Scanner AST read-only para JS/TS (imports, símbolos incluindo `export const`, HTTP, DB, Queue, SDK, testes) e descoberta de manifests de outras stacks (`kyn arch scan`).
- [x] Grafos semânticos (`.kyncode/arch.graph.json`), workflows ponta a ponta (`.kyncode/arch.workflows.json`), propostas planejadas (`.kyncode/arch.proposals/`) e layouts manuais pinados (`.kyncode/arch.layout.json`).
- [x] Verificação determinística de divergências (`kyn arch verify`, `kyn workflow verify`) retornando exit `1` em arquivos/símbolos ausentes ou notas obsoletas, diferenciando arestas indiretas (`unverified_edge`).
- [x] Layout automático determinístico via `elkjs` (`EPL-2.0 OR GPL-3.0-or-later`) **somente em Node.js** e interface React 19 + `@xyflow/react` (MIT) embutida em HTML offline sem CDN (`kyn control dashboard --out|--proposal`) ou servidor local somente leitura (`--serve`, `127.0.0.1`).
- [x] Três modos (`Atual`, `Planejado`, `Comparação`), cinco visões (`Arquitetura`, `Workflows`, `Impacto`, `Qualidade`, `Conhecimento`), explicações `Negócio`/`Técnico`, `DetailDrawer`, opacidade de notas privadas e validação real no KynCode + Chromium headless.
- [ ] Adoção cotidiana em **NaConta**, **Plantoo** e **Visada Insights** com evolução guiada apenas por necessidades reais de uso.

Ver [Project Explorer](explorer.md).

## Knowledge Engine e Intelligence Engine (v0.9–v0.11.0)
- [x] Configuração explícita de vault Markdown/Obsidian fora do Git (`kyn knowledge init`), sem sobrescrever notas existentes.
- [x] Indexação somente de metadados (`kyn knowledge index`) com validação canônica, bloqueio de symlinks/hidden/`.obsidian`/binários/YAML perigoso/credenciais e isolamento entre projetos (`v0.9.0`).
- [x] Busca lexical determinística (`kyn knowledge search`) reaproveitando o motor BM25 do Context Engine, sem rede, LLM ou app Obsidian obrigatório (`v0.9.0`).
- [x] Propostas revisáveis (`kyn knowledge propose`), recuperação segura de órfãs (`kyn knowledge recover-proposals`), recibos imutáveis assinados e encadeados por `vaultId` e sequência atômica, exportação sanitizada (`kyn knowledge export`) e integração seletiva opt-in (`kyn prepare --include-knowledge`) (`v0.10.0`).
- [x] Autoridade de confiança Ed25519 compartilhada (`kyn knowledge authority init|show`, `.kyncode/knowledge-trust.json`), cadastro assinado de revisores (`kyn knowledge reviewer challenge|add`, `kyn learning reviewer challenge|add`), assinatura `v2` de metadados completos, proteção contra rollback em 3 camadas (`knowledge/v2/heads/`, `.kyncode-chain-head.json`, `kyn knowledge head anchor|verify`) e migração `v0.10.0` → `v2` sem auto-confiança (`v0.10.1` + integração `LearningReview`).
- [x] Aprendizado revisável entre entregas, correlação de evidências (`kyn learning correlate`), promoção deduplicada (`kyn learning promote`), auditoria não mutativa (`kyn knowledge audit`), recomendações preventivas (`kyn learning advise`), métricas (`kyn learning metrics`), snapshot único consistente do vault e suporte a digests hexadecimais numéricos no frontmatter (`v0.11.0`).
- [ ] Adoção contínua em projetos reais com vaults Obsidian de produção e medição empírica de retrabalho/contexto.

Ver [Knowledge Engine](knowledge.md) e [Intelligence Engine](intelligence.md).

## Arquitetura de evolução
Novos módulos ficam sob src/domain, src/application, src/infrastructure e src/presentation conforme necessidade real. A composição ocorre na CLI. Preservar código legado até teste de regressão e migração explícita. Nada de monorepo ou banco de dados antes de necessidade concreta.
