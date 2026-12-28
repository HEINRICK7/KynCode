# Auditoria inicial da base SophiaCode

Base verificada: DI3G0Amador/sophiaCode, main, 2c07fa4a3fb9840f59522611aec35eeee1f09adf. Árvore d26fbc83d0c37a5a3d3956840ce2f73ee68eaf4d. Os 57 blobs foram recuperados pela API, verificados contra seus hashes Git e reconstruídos localmente. O clone Git direto apresentou erro de certificado; nossa cópia representa a árvore exata, não todo o histórico. A autoria e o LICENSE MIT original foram preservados. O patch deve ser aplicado sobre um fork real para preservar o histórico.

## Capacidades verificadas por código

| Recurso | Evidência | Direção |
|---|---|---|
| CLI e dashboard | src/index.ts, src/commands/commands.ts | Reaproveitar os comandos, adicionar fluxo não interativo. |
| Contexto e análise local | src/core/orchestrator.ts, src/core/fs/analyzer.ts, scanner.ts, writer.ts | Manter compatibilidade; substituir gradualmente por use cases isolados. |
| Provedores LLM | src/core/ai/providers.ts | Preservar adapters existentes; o núcleo novo não depende de modelo. |
| MVPs e tarefas | src/commands/mvp.ts, task.ts, dev.ts | Reaproveitar contratos e melhorar validação de estados e evidências. |
| Bridges | src/commands/bridge.ts e src/core/fs/writer.ts | Preservar caminhos existentes; adicionar blocos idempotentes para AGENTS.md e CLAUDE.md. |
| Jira MCP | src/core/mcp/jiraServer.ts | Integração opcional; não confundir com runtime MCP genérico. |
| Validação | src/commands/validate.ts | Fluxo interativo e script opcional; ainda não é gate obrigatório. |

## Lacunas verificadas que ainda não foram corrigidas

- O README upstream descreve MAP.md/Agents.md em documentos arquiteturais antigos, mas writer.ts usa sophiAgents/context/architecture.md e coding-patterns.md.
- validate.ts permite faltar ou pular o script de qualidade e marca todas as subtarefas locais concluídas; falhas na integração Jira não impedem toda finalização local. Não usar esse comando legado como evidência de aprovação obrigatória.
- global-config.ts guarda chaves de API no arquivo JSON global; revisar proteção e substituir armazenamento por referência externa segura.
- scanner.ts exclui .env, mas não expressa uma política universal de exclusão de todas as variantes de segredos; revisar symlinks, escopo e inclusão de dados antes de enviar contexto a modelos.
- A ponte antiga Codex gera llms.txt, enquanto o fluxo novo usa AGENTS.md conforme padrão de memória do agente.
- O núcleo legado mistura prompts, persistência e orquestração. Evitar reescrita indiscriminada: migrar por fatias.
- A ausência de sandbox, memória cross-worktree, testes de política executável e integrações reais do Orca impede alegar governança coercitiva.

## Validação inicial

- Antes das mudanças: build, 29 testes em 10 arquivos, lint e format check passaram.
- Após a primeira fatia: build, typecheck, lint, format check e 34 testes em 11 arquivos passaram.
- Smoke test com CLI compilada e workspace temporário: doctor falha em projeto sem setup; setup cria 3 arquivos; repetir setup não altera nada; context JSON contém a política; doctor passa; orçamento insuficiente termina com código 1; instruções antigas são mantidas.
- Testes reais de Jira, LLM, Orca e segurança adversarial não foram realizados. A análise é inicial, não uma auditoria de segurança completa.

## Validação v0.2.0 — memória e handoff

- Build, typecheck, lint e format check aprovados.
- Vitest: 46 testes em 12 arquivos (12 novos testes de memória desde a v0.1.0).
- Smoke CLI: dois Git worktrees reais, processos separados, criação e leitura de checkpoints, próxima ação preservada, continuidade por parentId, divergência exige UUID explícito, falha de orçamento, rejeição de padrão evidente de credencial e Git status limpo.
- Não foi executado um agente LLM real dentro do Orca. A verificação automatizada demonstra a persistência e transferência do resumo, não uma garantia de comportamento do modelo.
