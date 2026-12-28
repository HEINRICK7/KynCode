# Memory Engine e handoff — KynCode 0.2.0

## Objetivo

Agentes alternados no Orca devem recuperar um resumo explícito de uma tarefa sem pedir a mesma explicação ao desenvolvedor. A memória não é uma transcrição de chat, não injeta automaticamente prompts e não executa comandos relatados por agentes.

## Contrato de checkpoint

Exemplo completo de entrada para o primeiro checkpoint do workflow `pix-monitor` (valores ilustrativos, não fatos do projeto):

```json
{
  "workflow": "pix-monitor",
  "agent": "codex",
  "session": "sessao-01",
  "objective": "Evitar duplicação de eventos Pix",
  "status": "ready",
  "decisions": ["Manter a regra de deduplicação no domínio"],
  "completed": ["Reproduzir o comportamento"],
  "filesChanged": ["src/domain/event.ts"],
  "checks": [{"name":"test:run","status":"not_run","evidence":"Ainda não executado"}],
  "blockers": [],
  "nextAction": "Escrever teste RED de deduplicação"
}
```

- Todos os campos acima são obrigatórios; arrays podem ser vazios. A sessão é um identificador informado pelo agente, não uma identidade autenticada.
- Status: `in_progress` (checkpoint intermediário), `ready` (entrega para outro agente) ou `blocked` (exige pelo menos um bloqueio). Não existe `done` nesta fase; finalizar com gates verificados fica para a Quality Engine.
- Checks: `passed`, `failed` ou `not_run`; sempre informe evidência ou motivo. São relatos, não atestados de execução.
- `parentId` é omitido no primeiro registro e obrigatório nas continuações. Use o UUID recebido de uma seleção explícita; não invente IDs.
- Checkpoints recebem UUID v4, timestamp UTC, schemaVersion 1 e escopo capturado localmente. Não use dados de autenticação em nenhum campo.
- O esquema rejeita campos não reconhecidos, caminhos absolutos/sensíveis, resumos vazios ou grandes demais e alguns padrões evidentes de credenciais. Isso é uma proteção básica, não um DLP completo.

## Comandos

No terminal, na raiz do worktree:

```bash
kyn setup
kyn checkpoint --input /tmp/checkpoint.json
kyn handoff --input /tmp/handoff.json
kyn memory list --workflow pix-monitor
kyn memory show UUID_DO_CHECKPOINT
kyn resume pix-monitor
kyn resume pix-monitor --checkpoint UUID_DO_CHECKPOINT --max-chars 24000
```

**Atenção:** `checkpoint` e `handoff` são alternativas para registrar uma revisão. Se o segundo continuar um workflow já existente, informe o `parentId` correto. O handoff aceita apenas ready/blocked; checkpoint também aceita in_progress. Todos os comandos de memória aceitam `--project <raiz>` e retornam JSON. A entrada aceita `--input -` para stdin, sem gravar arquivo de rascunho no repositório. O comando resume é somente leitura.

O pacote de retomada contém checkpoint íntegro, identidade do destino, política e contexto arquitetural disponíveis, advertências e orçamento. O orçamento conta os caracteres UTF-16 do JSON compacto do checkpoint e dos corpos dos documentos, não tokens nem overhead do JSON de saída. Política e checkpoint são obrigatórios e não são truncados. Se não couberem, falha com instrução de aumentar o orçamento; documentos opcionais podem ser omitidos.

## Persistência e isolamento

- Git: `<git-common-dir>/kyncode/memory/v1/checkpoints/<uuid>.json`; o Git common dir é o mesmo entre worktrees do mesmo clone. A memória não aparece no status Git e não é enviada por commit/push.
- Sem Git: `$XDG_STATE_HOME/kyncode/projects/<project-id>/memory/v1/checkpoints` (ou `~/.local/state`). Git deve estar instalado para detectar o tipo de workspace. O escopo é derivado da raiz canônica e a memória fica fora da pasta do projeto.
- UUIDs não são nomes fornecidos pelo agente; arquivos imutáveis pelo serviço, publicados atomicamente e sem sobrescrita após escrita e flush. O sistema de arquivos precisa suportar hard links. A implementação local foi testada em Linux, não assegura recuperação de toda falha de hardware/energia.
- Diretórios novos privados (0700), arquivos privados (0600) em Unix; rejeita symlinks nos caminhos gerenciados e registros inválidos. Não é uma sandbox contra um processo malicioso do mesmo usuário ou alterações adversariais concorrentes.
- A identidade é local, baseada em hash do Git common dir/raiz canônica. Mover ou copiar pastas para outro caminho, clonar em outra máquina e migrar um repositório não migram a identidade automaticamente. Não inventar sincronização entre clones.
- Históricos são limitados a 2000 checkpoints por leitura; não há expurgo automático. A versão não implementa exportação, importação ou migração de identidade.
- O arquivo de origem é preservado quando uma revisão é criada. Não há ponteiro global mutável de "última sessão". A retomada sem UUID só seleciona se houver uma única cabeça no workflow.
- Duas revisões do mesmo pai são duas cabeças válidas, não um erro de escrita. A leitura recusa escolher automaticamente e informa os IDs; escolha com `--checkpoint`. Ainda não existe merge automático de memória.

## Fluxo real no Orca

1. Rode `kyn setup` e versione AGENTS.md, CLAUDE.md e .kyncode/governance.md após revisar o diff.
2. Agente A trabalha no worktree 1, registra resumo explícito com `kyn handoff --input ...`.
3. Agente B, no worktree 2 do mesmo clone Git, recebe o identificador do workflow. Execute `kyn memory list --workflow ...` e `kyn resume ...`.
4. Revise as advertências, compare os arquivos/branch e confirme como as mudanças de código serão integradas. Não assumir que o checkpoint transfere os arquivos não commitados; a memória não faz cherry-pick/merge nem muda permissões.
5. B retoma a tarefa, registra outro checkpoint com `parentId` igual ao escolhido e suas próprias verificações, bloqueios e próxima ação.

A prova automatizada usa dois worktrees Git reais, processos CLI independentes e continuação de uma revisão. A execução dentro de Claude Code/Codex via Orca ainda deve ser validada pelo usuário; neste estágio nenhum hook é instalado. Aprendizados não são promovidos automaticamente a políticas.

## Validação reproduzível

```bash
npm ci
npm run build
npm run test:run
npm run test:memory:e2e
npm run typecheck
npm run lint
npm run format:check
```

A E2E cria repositórios temporários, simula a saída dos agentes usando JSON explícito, confirma a retomada entre worktrees, divergências, orçamento, rejeição básica de credenciais e ausência de alterações Git.
