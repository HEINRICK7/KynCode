# KynCode

**Governança, contexto e entrega verificável para agentes de desenvolvimento.**

KynCode é um harness local-first para quem já usa Orca, Codex, Claude Code, OpenCode ou outros agentes. Forneça o contexto adequado, preserve decisões entre worktrees e valide entregas com critérios explícitos — sem substituir o executor de agentes que você já utiliza.

[English](README.md) · [Primeiros passos](docs/quickstart.md) · [Documentação](docs/README.md) · [Arquitetura](docs/architecture.md) · [Roadmap](docs/kyncode/roadmap.md)

> [!NOTE]
> **Prévia de desenvolvimento — v0.14.0.** A CLI local, fluxos entre worktrees, Knowledge Engine endurecido, Learning Ed25519 sob autoridade compartilhada, Intelligence Engine, **Project Explorer** (com diff por bounded context e `--serve --review-actions` protegido por CSRF), **Harness Autônomo** (`config init --detect`, JSON Schema, memória Markdown+BM25, `arch guard` ativo em TS/JS/Java/Kotlin/Python/Go/Rust, `domain-check`, `contracts diff` semântico OpenAPI, gates em 3 tiers com cobertura/mutação focadas em domínio, runner de monorepo, pipeline com rollback automático), **MCP stdio server** (`kyn mcp serve`), signer OpenSSH `ssh-agent`/sshsig (`kyn signer`), GitHub Action composta, hook `pre-push` e métricas de ROI (`kyn metrics report`, `kyn router plan --data-driven`) estão implementados e testados automaticamente.

## O que o KynCode resolve?

| Capacidade | O que entrega |
| --- | --- |
| Governança | Política versionável e integração não destrutiva com `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.kiro/steering/kyncode.md` e skills reutilizáveis adaptadas |
| Contexto | Seleção por tarefa com linhas de origem, relevância, hashes e orçamento estimado de tokens |
| Memória | Checkpoints imutáveis e handoff entre worktrees de um mesmo clone Git |
| Especificações | Critérios de aceitação associados a gates configurados |
| Qualidade | Plano revisável, resultados reais e recibos de entrega vinculados ao snapshot |
| Harness | Tentativas limitadas, interrupções, retomadas e observação opcional do Orca |
| Contratos de agentes | Política, escopo, permissões, auditoria, orçamento e revisão de entrega |
| Runtime nativo | Hooks de Claude/Codex, revisão Ed25519 de comandos e entrega, recibos sanitizados |
| Aprendizado | Métricas históricas locais, propostas revisáveis e registro de skills/MCPs |
| Conhecimento | Indexação, busca, propostas, revisão humana por digest, exportação e contexto opt-in em vaults Markdown/Obsidian |
| Project Explorer | Mapa visual offline em React Flow com arquitetura, workflows, propostas planejadas, impacto em 3 vias, qualidade e decisões aprovadas |

## Como funciona

```mermaid
flowchart LR
    H[Desenvolvedor] --> O[Orca ou executor existente]
    O --> A[Agente no worktree Git]
    A <-->|Contexto e progresso| K[KynCode CLI]
    K --> P[Políticas e specs]
    K --> M[Memória e histórico do harness]
    K --> Q[Gates e evidências]
    Q --> R[Entrega revisada]
```

O Orca continua responsável pela execução, sessões, terminais e worktrees. KynCode coordena os contratos do projeto e registra evidências; não é um executor de modelos, sandbox ou mecanismo de autorização.

## Instalação

**Requisitos:** Git, Node.js 24 e npm. Os testes E2E atuais são executados em Linux.

```bash
git clone https://github.com/HEINRICK7/KynCode.git
cd KynCode
npm ci
npm run build
npm link
kyn --version
```

O `npm link` também expõe o alias legado `sophiacode`. Caso tenha SophiaCode instalado separadamente, evite conflitos usando `node /caminho/absoluto/KynCode/dist/index.js` no lugar do binário.

### Instalar sem clonar (tarball da release)

Cada release tagueada publica o `kyncode-<versão>.tgz` exato que o CI construiu e verificou com `npm run test:pack:e2e`, permitindo adotar o KynCode em um projeto real sem clonar este repositório:

```bash
# instalação global
npm install -g https://github.com/HEINRICK7/KynCode/releases/download/v0.14.0/kyncode-0.14.0.tgz
kyn --version

# ou fixada por projeto
npm install --save-dev https://github.com/HEINRICK7/KynCode/releases/download/v0.14.0/kyncode-0.14.0.tgz
npx kyn doctor
```

O pacote expõe os binários `kyn`, `kyncode` e o legado `sophiacode`, e inclui o JSON Schema publicado (`kyn config schema`), o catálogo de skills e o bundle do Explorer. O `kyn doctor` reporta `versionDrift` quando as skills instaladas divergem da CLI, e `kyn setup --scope user` atualiza todos os diretórios de agentes de uma vez.

No terminal do seu projeto aberto no Orca:

```bash
kyn setup
kyn config init --detect   # detecta stack, gates por tier e pacotes do monorepo
kyn config validate
kyn doctor
kyn context
kyn index
kyn prepare --task "Implementar e testar uma feature" --agent codex --max-tokens 4000
```

Se o seu agente roda em sandbox restrito que bloqueia terminal, suba o servidor MCP local e use as mesmas ferramentas governadas de leitura: `kyn mcp serve --read-only`.

Revise a política e os arquivos gerados antes do commit no branch base. Os novos fluxos locais não exigem chave de LLM; os comandos legados podem usar provedores externos. Siga o [tutorial reproduzível](docs/quickstart.md) e o [guia Orca](docs/kyncode/orca.md).

## Fluxo de trabalho

| Etapa | Comandos | Resultado |
| --- | --- | --- |
| Configurar | `kyn setup`, `kyn doctor` | Política e diagnóstico |
| Especificar | `kyn spec create` | Critérios de aceitação |
| Preparar | `kyn prepare`, `kyn harness context` | Contexto com proveniência |
| Executar | `kyn harness start --contract-policy`, `kyn checkpoint` | Tentativa e progresso |
| Transferir | `kyn handoff`, `kyn resume` | Continuidade explícita |
| Validar | `kyn quality plan`, `kyn quality run` | Evidência vinculada ao snapshot |
| Entregar | `kyn spec finish`, `kyn contract audit`, `kyn contract finish` | Conclusão verificável |
| Melhorar | `kyn insights report`, `kyn learning proposals`, `kyn registry list` | Insights e propostas revisáveis |

**Contratos (0.7):** [contratos e guardrails](docs/kyncode/control.md) vinculam a execução a um escopo revisado, bloqueiam entregas em desacordo e geram um painel local com `kyn control dashboard`. O próprio KynCode adota modo estrito para novas execuções.

**Novo em 0.8:** [Runtime nativo](docs/kyncode/runtime.md) para hooks documentados de Claude Code e Codex usados no Orca, aprovações Ed25519 destacadas e observações correlacionadas. O vínculo e a instalação são explícitos; os hooks ainda precisam ser validados no host real.

**Novo em 0.11:** [Intelligence Engine](docs/kyncode/intelligence.md) conecta Quality, Harness, Agent Control e Knowledge Engine via `kyn learning correlate | metrics | promote | advise` e `kyn knowledge audit`, transformando falhas recorrentes verificáveis em propostas deduplicadas com proveniência para revisão humana Ed25519 e orientação preventiva — sem LLM, banco de dados, autoaprovação, edição automática de políticas ou vazamento de notas privadas.

**Novo em 0.12:** [Project Explorer](docs/kyncode/explorer.md) adiciona `kyn arch scan | apply | verify | propose | proposals | layout`, `kyn workflow list | show | apply | verify` e dashboard React Flow offline (`kyn control dashboard --out | --proposal | --serve`).

**Harness Autônomo (`feat/autonomous-harness`):** [Harness Autônomo](docs/kyncode/autonomous-harness.md) adiciona `kyn config`, `kyn router`, `kyn memory remember|recall|hook`, `kyn arch guard`, `kyn domain-check`, `kyn contracts`, `kyn gates` (Tier 1/2/3 + cobertura focada em domínio), `kyn runner` e `kyn pipeline` (checkpoints reversíveis, rollback automático e relatórios assíncronos de accountability).

Consulte `--help` em qualquer comando e o [índice de documentação](docs/README.md) para contratos e exemplos completos.

## Limites importantes

- A memória e os recibos são locais ao clone Git e compartilhados entre seus worktrees. Não há sincronização automática entre máquinas.
- Os gates executam programas locais revisados e não oferecem isolamento. O digest confirma o plano, não a identidade do aprovador.
- Runtime cobre apenas eventos que chegam aos hooks habilitados; não é sandbox, e o material privado do revisor deve permanecer separado.
- Contratos verificam ações propostas e bloqueiam a finalização no KynCode; não interceptam ferramentas automaticamente, e as revisões são locais.
- A conclusão requer evidência atual, mas não comprova que o agente obedeceu todas as instruções.
- O Orca é inspecionado em modo somente leitura; KynCode não inicia, encerra ou monitora continuamente agentes.
- O orçamento de tokens é estimado e o uso de modelos é registrado explicitamente. Propostas não mudam políticas automaticamente; aprovar recursos não instala ou conecta ferramentas.

## Desenvolvimento e contribuição

```bash
npm ci
npm run build
npm run verify
```

[Contribuir](CONTRIBUTING.pt.md) · [Segurança](SECURITY.md) · [Changelog](CHANGELOG.md) · [Roadmap](docs/kyncode/roadmap.md)

GitHub Actions está configurado para verificar PRs e pushes em `main`. A embalagem é manual e não publica no npm.

## Licença e origem

MIT. Derivado do [SophiaCode de Diego Amador e contribuidores](https://github.com/DI3G0Amador/sophiaCode), a partir do snapshot verificado [`2c07fa4`](https://github.com/DI3G0Amador/sophiaCode/tree/2c07fa4a3fb9840f59522611aec35eeee1f09adf). Mantemos a licença, atribuição e comandos legados. Leia [NOTICE](NOTICE.md) e [LICENSE](LICENSE).

## Continuidade para agentes

Consulte o [guia de continuidade e evolução](GUIA_PARA_AGENTE.md) para entender a arquitetura, os guardrails, a baseline `v0.12.0` e a próxima fase de adoção em projetos reais.
