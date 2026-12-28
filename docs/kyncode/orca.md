# Integração com Orca: v0.4

KynCode não substitui o Orca nem precisa de um fork dele. O Orca executa agentes em worktrees e mantém as convenções de memória/hooks de Claude Code e Codex. KynCode cria um bloco de instruções que essas ferramentas podem ler ao serem iniciadas.

Referências oficiais:
- https://orca.dev/docs
- https://orca.dev/docs/agents/hooks-memory
- https://orca.dev/docs/cli/overview
- https://orca.dev/docs/model/orca-yaml

## Fluxo manual verificável

1. Instale a CLI localmente usando Node.js 24 e npm link, ou use o caminho absoluto de dist/index.js.
2. No terminal do projeto aberto no Orca, execute `kyn setup`.
3. Revise o Git diff e confirme os arquivos .kyncode/governance.md, AGENTS.md, CLAUDE.md. Faça o commit no branch base para próximos worktrees; não sobrescreva instruções de outros agentes.
4. Inicie ou reinicie o agente no worktree que recebeu os arquivos.
5. Dê-lhe uma tarefa real com critérios de aceitação. Peça para consultar `kyn context` e validar os resultados. Para consumo programático, use `kyn context --json`.
6. Execute `kyn doctor` para diagnosticar a instalação. O resultado verifica arquivos, não se o modelo efetivamente cumpriu as regras.

## Handoff no mesmo clone Git

Com a v0.2.0, dois worktrees do mesmo clone compartilham checkpoints no Git common dir. Use `kyn handoff --input resumo.json` no agente A, e `kyn resume <workflow>` no agente B. Consulte [contrato de memória](memory.md) para o JSON obrigatório e a seleção de cabeças divergentes. O resumo não transfere alterações de código; verifique o branch, HEAD e mudanças não commitadas antes de retomar.

## Quality/Spec no worktree

Na v0.3.0, defina critérios via `kyn spec create`, revise `kyn quality plan` e execute os gates somente após autorização explícita do plano. O `kyn spec finish` só aceita evidência aprovada atual no próprio worktree. O handoff pode recuperar o estado de qualidade com `kyn resume <workflow> --spec <id>`. Consulte [contrato](quality.md).

## Contexto seletivo no worktree

Na v0.4, revise `.kyncode/context.json` e execute `kyn index` para inspecionar o corpus. Para uma tarefa nova, `kyn prepare --task "descrição" --agent orca --max-tokens 4000` gera o prompt com política e passagens relevantes. Use o perfil do agente em execução se preferir. O resultado pode ser inserido manualmente no agente ou consumido via campo prompt do JSON. Um checkpoint e uma spec explícitos podem ser anexados. Não existe hook de injeção automática nesta versão; consulte [Context Engine](context.md).

## O que falta

- Validar pessoalmente uma sessão de cada agente no Orca real, incluindo worktrees já existentes.
- Propor um hook de setup de worktree somente depois de verificar a versão e as convenções reais do Orca instalado.
- Validar a retomada dentro do Orca real; a E2E usa Git worktrees e CLI local sem um modelo ou Orca instalado. Não existe sincronização automática entre clones distintos/máquinas.
- Exportar integração como skill e adapter opcional usando o CLI do Orca, sem assumir disponibilidade do comando no Linux (na documentação atual, orca-ide).
- Orquestrar quality gates existentes do Orca sem modificar permissões do agente.

Não ativar permissões irrestritas, não criar bots automaticamente e não copiar arquivos de credenciais para outros worktrees.
