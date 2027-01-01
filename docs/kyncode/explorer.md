# KynCode — Project Explorer (v0.12.1)

[Documentação](../README.md) · [Arquitetura](../architecture.md) · [Knowledge Engine](knowledge.md) · [Intelligence Engine](intelligence.md)

O **Project Explorer** é um mapa visual, local-first e somente leitura para entender sistemas antes, durante e depois do trabalho dos agentes. **Não** é um orquestrador de workflows como n8n: ele não executa comandos, fluxos nem scripts descobertos no código.

## Arquivos persistentes e separação de estado

| Arquivo / Pasta | Responsabilidade |
| --- | --- |
| `.kyncode/arch.graph.json` | Arquitetura semântica revisada (domínios, nós, arestas, arquivos, símbolos e evidências). |
| `.kyncode/arch.workflows.json` | Workflows funcionais e técnicos de ponta a ponta com explicações em modo `business` e `technical`. |
| `.kyncode/arch.layout.json` | Coordenadas manuais e nós fixados (`pinned: true`), preservados após atualizações. |
| `.kyncode/arch.proposals/*.json` | Propostas arquiteturais planejadas (`status: "planned"`), sem alterar `arch.graph.json`. |

Status de worktree, alterações desde o commit base, resultados de gates, contratos ativos e notas de conhecimento são calculados **dinamicamente** e não poluem os JSONs versionados.

## Comandos CLI

```bash
# 1. Descobrir módulos, stacks, manifests e relações AST sem gravar arquivos
kyn arch scan

# 2. Aplicar um grafo arquitetural validado preservando nós fixados (ELK em Node.js)
kyn arch apply --input grafo.json

# 2b. Ou aplicar diretamente o suggestedGraph revisado a partir da saída completa de kyn arch scan
kyn arch scan > scan.json
kyn arch apply --input scan.json --from-scan

# 3. Detectar arquivos ausentes, símbolos ausentes, digests obsoletos e notas desatualizadas (exit 1 em divergência)
kyn arch verify

# 4. Registrar e listar propostas arquiteturais planejadas sem alterar arch.graph.json
kyn arch propose --input proposta.json
kyn arch proposals

# 5. Persistir coordenadas manuais e nós fixados
kyn arch layout --input arch.layout.json

# 6. Documentar, inspecionar e verificar workflows
kyn workflow apply --input workflow.json
kyn workflow list
kyn workflow show <id> --mode all|business|technical
kyn workflow verify [id]

# 7. Gerar dashboard HTML offline (React Flow embutido, sem CDN) ou servir localmente em modo somente leitura
kyn control dashboard --out explorer.html --proposal <id>
kyn control dashboard --serve --port 4319 --proposal <id>
```

## Modos, visões e níveis de evidência

- **Três modos:** `Atual` (visão por domínios em grafos `> 20` nós ou módulos com foco em vizinhança), `Planejado` (delta da proposta: novos nós, afetados e removidos) e `Comparação` (`Antes` / `Depois` real com remoções e alterações aplicadas / `Comparar` união completa com impacto por proposta sincronizado com `--proposal`).
- **Cinco visões:** `Arquitetura`, `Workflows`, `Impacto`, `Qualidade` e `Conhecimento`.
- **Explicações:** alternância `Negócio` / `Técnico` em fluxos e nós no `DetailDrawer`.
- **Níveis de evidência:** `verified_code`, `observed_runtime`, `planned`, `inferred` e `inconsistent`. Relações estáticas não equivalem a comprovação de execução em produção.

## Guardrails e segurança

- Arquitetura estritamente em camadas (`domain/explorer`, `application/explorer`, `infrastructure/explorer`, `presentation/explorer`) verificada pelo gate AST (`runGate`).
- O scanner AST não tem autoridade arquitetural (`authority: "none"`, `scannerIsProposal: true`); toda mudança semântica passa por `kyn arch apply` / `kyn workflow apply`.
- Bloqueio de traversal, symlinks em **toda a cadeia de ancestrais** (`lstat` + `realpath` + `O_NOFOLLOW` em leituras e gravações), `.env`, credenciais e arquivos ocultos fora de `.kyncode`. No `arch scan`, symlinks de código são omitidos com aviso em `coverage.skippedSymlinks` sem abortar a varredura.
- `applyGraph` e `applyWorkflow` calculam e validam o layout **antes** de gravar grafo/workflow, evitando estado parcial em falhas de layout.
- Impacto conta apenas contratos `running` no worktree atual, suporta renomeações/cópias Git (`-z`), valida ancestral comum da baseline (`baselineValid`), distingue implementação parcial (`planned_partial`) e verifica estado atual de gates (`QualityService.status()` incluindo `stale`).
- Notas `visibility: private` do vault Obsidian permanecem opacas (apenas contagem agregada de omitidas).
- O dashboard HTML funciona 100% offline (sem CDN, sem rede externa e sem chamadas obrigatórias a LLM).
- O modo opcional `--serve` escuta exclusivamente em `127.0.0.1`, aceita apenas `GET`/`HEAD` (`405` para mutações), envia CSP estrita e `Cache-Control: no-store`.

## Licenciamento de terceiros

- `react`, `react-dom` e `@xyflow/react`: **MIT** (embutidos em `dist/explorer-ui/bundle.{js,css}`).
- `elkjs` (`0.12.2`): **EPL-2.0 OR GPL-3.0-or-later**, mantido sem modificação **apenas em Node.js** para layout determinístico e **nunca** embutido no HTML do navegador. Ver [NOTICE.md](../../NOTICE.md).

## Limites honestos

- O scanner AST prioriza relações diretas em JavaScript/TypeScript (imports, `fetch`/HTTP, acesso a banco/fila, SDKs e testes) e descoberta de manifests em outras stacks (Android/Gradle, Python, Go, Rust, SQL). Injeção de dependência indireta via raiz de composição é sinalizada como `unverified_edge` (aviso), em vez de ser inventada.
- Não substitui revisão humana, testes reais nem contratos do Agent Control / Native Runtime.
- A validação inicial cobriu o próprio KynCode em clone descartável com vault Obsidian de teste; o uso cotidiano em projetos como **NaConta**, **Plantoo** e **Visada Insights** é o próximo passo pós-review.
