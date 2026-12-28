# KynCode

Infraestrutura local-first de governança, contexto e continuidade para agentes de desenvolvimento. O Orca continua responsável por execução, terminais, worktrees e orquestração; KynCode oferece instruções e contexto consistentes para os agentes.

**Status:** versão de desenvolvimento (0.6.0), não publicada. A governança é instrucional, não uma sandbox ou um mecanismo obrigatório de autorização. A memória local é persistente e compartilhada entre worktrees do mesmo clone Git; não sincroniza clones remotos.

## Instalação local

Use Node.js 24. Na raiz do KynCode:

```bash
npm ci
npm run build
node dist/index.js --help
# Opcional: expõe kyn, kyncode e o alias legado sophiacode no PATH.
# Não use se quiser manter uma instalação global distinta do SophiaCode.
npm link
```

## Usando no Orca

Abra o projeto real no Orca e, no terminal na raiz do worktree:

```bash
kyn doctor
kyn setup
kyn doctor
kyn context
kyn context --json --max-chars 24000
```

Sem npm link, execute `node /caminho/para/kyncode/dist/index.js setup` a partir da raiz do projeto.

- `setup` cria `.kyncode/governance.md` se ausente e injeta somente um bloco demarcado em `AGENTS.md` e `CLAUDE.md`. Preserva textos existentes, não pede chave e não chama LLM.
- `doctor` retorna JSON e código de saída 1 caso alguma peça esteja faltando ou desatualizada.
- `context` inclui a política integral e, se disponíveis, os dois documentos arquiteturais da pasta histórica `sophiAgents/context/`. O limite conta caracteres UTF-16 dos corpos, **não tokens**. Partes opcionais que não cabem são listadas como omitidas.
- Os três comandos aceitam `--project /caminho/da/raiz` e funcionam sem prompt interativo.

Revise o diff antes de versionar os três arquivos criados. Faça isso no branch de base para que novos worktrees recebam as instruções. Não compartilhe segredos em documentos de contexto. A leitura é restrita a caminhos conhecidos e não segue links simbólicos ativos; não é uma fronteira de segurança contra alterações concorrentes maliciosas.

Veja [guia Orca](docs/kyncode/orca.md), [auditoria inicial](docs/kyncode/audit.md) e [roadmap](docs/kyncode/roadmap.md).

## Context Engine: contexto específico da tarefa

```bash
kyn index
kyn prepare --task "Corrigir deduplicação do Pix" --agent orca --max-tokens 4000
kyn prepare --task "Revisar regras de negócio" --agent codex --json
```

Configure a lista explícita de documentos em `.kyncode/context.json`. O mecanismo lexical local seleciona passagens relevantes com caminho, linha, hash e termos encontrados. A política local é obrigatória; uma política global explicitamente selecionada também entra por inteiro. O orçamento usa **estimativa** de tokens do prompt, não um tokenizer real. Os perfis generic/codex/claude/opencode/orca geram instruções portáteis, não iniciam agentes. É possível incluir checkpoint e spec por UUID. Consulte o [contrato de contexto](docs/kyncode/context.md).

## Memória e transferência entre agentes

```bash
kyn checkpoint --input resumo.json
kyn handoff --input entrega.json
kyn memory list --workflow pix-monitor
kyn resume pix-monitor
```

Use um resumo estruturado conforme o [contrato de memória](docs/kyncode/memory.md), com objetivo, decisões, progresso, arquivos, checks relatados, bloqueios e próxima ação. Em um workflow existente, informe o UUID do checkpoint pai. A recuperação não executa comandos nem integra alterações Git. Se houver cabeças divergentes, escolha explicitamente com `--checkpoint <uuid>`. Rode `kyn setup` após atualizar da v0.1.0 para renovar somente os blocos gerenciados nos arquivos de instruções.

## Especificações e Quality Gates

Na raiz de um worktree Git, configure `.kyncode/quality.json` conforme os scripts reais do projeto e crie uma spec com critérios associados a gates.

```bash
kyn spec create --input spec.json
kyn quality plan UUID_DA_SPEC
kyn quality run UUID_DA_SPEC --approve DIGEST_REVISADO
kyn spec status UUID_DA_SPEC
kyn spec finish UUID_DA_SPEC --run UUID_DO_RUN
kyn resume pix-monitor --spec UUID_DA_SPEC
```

O plano não executa comandos; o digest é uma confirmação do conteúdo revisado, não autenticação humana. Todos os gates configurados são obrigatórios e o resultado é persistido. A aprovação vale para o snapshot/worktree atuais, não para alterações futuras. O runner não é sandbox. Consulte o [contrato completo](docs/kyncode/quality.md), exemplos e limites. O comando legado `validate` fica desabilitado em projetos com governança KynCode; os demais fluxos originais continuam disponíveis.

## Agent Harness: ciclo de execução

Com o agente aberto no Orca e uma spec criada:

```bash
kyn harness start --spec UUID_DA_SPEC --agent codex --session orca_session_id:ID_DA_SESSAO
kyn harness status UUID_DO_HARNESS
kyn harness context UUID_DO_HARNESS
kyn harness observe UUID_DO_HARNESS
```

O Harness registra tentativas, observações opcionais do Orca, prazo lógico, pausas, falhas, retomadas e conclusão associada a uma spec concluída e a evidência atual. Não lança nem encerra processos e não substitui o Orca. Use `kyn harness orca-probe` para verificar as respostas da CLI no host local. Consulte o [contrato Harness](docs/kyncode/harness.md) para a sequência completa, limites, exemplo de setup e recuperação.

## Learning & Observability: métricas e melhoria revisada

```bash
kyn insights report --workflow pix-monitor
kyn learning proposals
kyn registry list
```

A versão 0.6 agrega evidências históricas locais, distingue falhas e invalidações, e cria propostas vinculadas a IDs de recibos. O uso de modelos só é registrado via relatório explicitamente fornecido; ausência não significa zero e orçamento é consultivo. Aprovações do registry são vinculadas aos metadados e SHA-256 do arquivo local; não conectam MCPs ou instalam skills. Consulte [Learning](docs/kyncode/learning.md) e [Registry](docs/kyncode/registry.md). Duas skills portáteis do KynCode ficam inicialmente pendentes de revisão.

## Compatibilidade e créditos

Derivado do [SophiaCode de Diego Amador e contribuidores](https://github.com/DI3G0Amador/sophiaCode), commit [2c07fa4](https://github.com/DI3G0Amador/sophiaCode/tree/2c07fa4a3fb9840f59522611aec35eeee1f09adf), sob licença MIT. Mantemos a licença e os comandos originais: `init`, `mvp`, `task`, `dev`, `skill`, `bridge`, `validate`, `jira`, `jira-mcp`, `chat`. O armazenamento `sophiAgents/` e configurações legadas não foram migrados. Esses fluxos podem exigir modelo, chaves e confirmação; consulte a [documentação original](https://github.com/DI3G0Amador/sophiaCode/blob/2c07fa4a3fb9840f59522611aec35eeee1f09adf/README.pt.md).

## Desenvolvimento

```bash
npm run build
npm run typecheck
npm run test:run
npm run test:memory:e2e
npm run test:quality:e2e
npm run test:context:e2e
npm run test:harness:e2e
npm run test:learning:e2e
npm run lint
npm run format:check
```

Não publique no npm ainda: o pacote está marcado como privado e o workflow de embalagem é manual.

[Licença MIT](LICENSE)
