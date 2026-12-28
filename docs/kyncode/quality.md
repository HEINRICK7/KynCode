# Spec e Quality Engine — KynCode 0.3.0

## Contrato

O KynCode diferencia:
- **Especificação**: comportamento desejado com critérios associados a gates explícitos.
- **Run de qualidade**: evidências obtidas localmente ao executar todos os gates necessários, vinculadas à configuração, especificação e snapshot Git.
- **Conclusão**: recibo criado somente a partir do run atual e aprovado. Não altera arquivos de código nem o Jira.

Nesta versão, o motor exige uma raiz de worktree Git e `kyn setup`; não executa comandos extraídos da memória, instruções de agentes ou especificações. A configuração dos gates é explícita, revisável e independente das descrições dos critérios.

## 1. Criar a configuração do projeto

Crie e revise `.kyncode/quality.json`. Exemplo para projeto TypeScript (adapte aos scripts reais, não invente comandos que não existem):

```json
{
  "schemaVersion": 1,
  "gates": [
    { "id": "tests", "kind": "command", "program": "npm", "args": ["run", "test:run"], "timeoutMs": 60000 },
    { "id": "build", "kind": "command", "program": "npm", "args": ["run", "build"], "timeoutMs": 60000 },
    { "id": "architecture", "kind": "architecture", "sourceRoot": "src" }
  ]
}
```

Todos os gates configurados são obrigatórios. Até 16 gates, IDs únicos, timeout de 50 a 180.000 ms nos comandos. A lista de executáveis autorizados pelo schema contém entrypoints conhecidos (npm, node, pnpm, yarn, go, cargo, mix etc.), sem shell direto e sem interpolação. Isso **não** torna npm scripts, node ou outros programas seguros por si mesmos. Revise sua configuração, os scripts e o código; nenhum comando precisa ser baixado automaticamente pelo KynCode.

Por padrão o runner transmite um conjunto mínimo de variáveis de ambiente, não inclui chaves arbitrárias, não salva stdout/stderr brutos, encerra o grupo de processos em Linux ao ultrapassar limite de tempo/2 MiB de saída e registra código de saída, duração, tamanho e hashes de saída. A execução pode acessar arquivos/rede disponíveis ao usuário e scripts podem chamar outros programas; é processo local confiável, **não sandbox**. Timeout/limites não garantem controle de processos que escapem do grupo. O plano não autentica um humano: seu digest é uma confirmação de conteúdo, não um token secreto. A política instrui o agente a obter revisão/autorização antes de executar.

## 2. Criar a especificação

Exemplo de `spec.json` (dados ilustrativos):

```json
{
  "workflow": "pix-monitor",
  "title": "Evitar duplicidade de Pix",
  "objective": "Preservar um único evento de recebimento por identificador",
  "criteria": [
    {"id":"dedup", "description":"Eventos repetidos não alteram o saldo duas vezes", "gates":["tests"]},
    {"id":"layers", "description":"O domínio não depende de infraestrutura ou UI", "gates":["architecture"]},
    {"id":"compile", "description":"Código compila", "gates":["build"]}
  ]
}
```

`legacyTask` opcional associa um identificador de tarefa SophiaCode como referência informacional; não migra nem fecha a tarefa legada, e o novo modelo não reutiliza automaticamente subtasks geradas pelo LLM. Não declare `done` no JSON. Cada critério exige pelo menos um gate configurado. Critérios descritivos devem ser realmente cobertos pelos testes escolhidos: sucesso do processo não demonstra, sozinho, cobertura semântica.

```bash
kyn spec create --input spec.json
kyn spec list --workflow pix-monitor
kyn spec show UUID_DA_SPEC
kyn spec status UUID_DA_SPEC
```

A entrada aceita `--input -` via stdin. O create retorna UUID. A spec é imutável pela CLI; para alterar requisitos, crie outra e registre sua relação no histórico do workflow.

## 3. Revisar, executar e concluir

```bash
kyn quality plan UUID_DA_SPEC
# Revise config, scripts, snapshot e approvalDigest retornados.
# Após autorização explícita:
kyn quality run UUID_DA_SPEC --approve DIGEST_REVISADO
kyn quality history UUID_DA_SPEC
kyn spec status UUID_DA_SPEC
kyn spec finish UUID_DA_SPEC --run UUID_DO_RUN_APROVADO
```

O plan não executa nada. O digest vincula spec, config, snapshot e worktree. Se algum desses elementos muda, prepare/revise novo plano. O run executa gates em ordem e encerra no primeiro que não passe, ou se o snapshot divergir; persiste resultados completos/parciais e retorna status de processo 1 em caso de reprovação. Gates não executados não são registrados como passados.

| Estado atual | Significado |
|---|---|
| planned | Sem evidência de execução. |
| blocked | Último run aplicável falhou ou foi invalidado. |
| stale | Há histórico, mas não há run que corresponda ao worktree, spec, config e snapshot atuais. |
| ready | Todos os gates do último run aplicável passaram e o snapshot permaneceu igual. |
| done | Existe recibo de conclusão para esse último run aplicável e estado atual. |

O estado é derivado a cada consulta; um arquivo alterado depois da conclusão invalida a aprovação atual, sem apagar o histórico. O finish exige explicitamente o run mais recente correspondente ao estado e worktree atuais, recusa resultado de outro worktree ou antigo e é idempotente para o mesmo run na execução sequencial. Não fecha Jira nem modifica subtasks originais. O `validate` legado é recusado se houver governança KynCode, inclusive dashboard/chat (não é um gate verificado).

Recibos são locais e imutáveis **via API/CLI**, não invioláveis por alguém com acesso ao filesystem. A qualidade é vinculada ao conteúdo observado, não uma certificação criptográfica de execução.

## 4. Snapshots e arquitetura

O snapshot usa HEAD, branch, índice Git e hashes de arquivos regulares rastreados e não rastreados/não ignorados; inclui a política e configuração de qualidade mesmo se ignoradas. Compara antes e após cada gate. Artefatos ignorados como dist/node_modules são excluídos. Alterações temporárias que se desfazem dentro de um comando, dependências ignoradas, ambiente externo, arquivos fora do projeto e mudanças concorrentes adversariais não são totalmente capturadas. Não é uma imagem hermética. Evite rodar enquanto outro agente edita o mesmo worktree.

Limites iniciais: Git disponível, 12.000 caminhos, 64 MiB/arquivo, 512 MiB total; symlinks/submodules e arquivos fora desses limites falham explicitamente. O gate arquitetural analisa AST TypeScript/JavaScript das pastas `<sourceRoot>/domain/` e `<sourceRoot>/application/`. Permite imports relativos dentro das camadas internas permitidas; rejeita imports externos, aliases, dinâmicos não literais e dependências que apontam para fora. Não verifica semântica de DI, SOLID, comportamento, imports gerados por macros ou todos os mecanismos de dependência. Projetos que usam outros layouts/linguagens devem configurar seus próprios checks. Sem arquivos compatíveis não aprova.

## 5. Memória e Orca

Spec, runs e completions ficam em `<git-common-dir>/kyncode/quality/v1/{specs,runs,completions}/` usando a mesma estratégia local de arquivos privados da memória. Compartilhados entre worktrees do mesmo clone, sem commit ou transmissão automática; aprovação de outro worktree **não é reutilizada**. Identificadores não se transferem para clones distintos sem futura migração.

No workflow em que existe um handoff, indique a spec associada:

```bash
kyn resume pix-monitor --spec UUID_DA_SPEC
```

O pacote inclui estado atual, critérios, ID de run/recibo e resultados de gates, separados dos checks autorrelatados do checkpoint. O campo `quality` é opcional, só inclui spec do workflow solicitado; conta no orçamento de caracteres. Se outro agente mudar o código ou usar outro worktree, o status poderá ser stale e deverá revalidar localmente.

## 6. Testes

```bash
npm ci
npm run build
npm run test:run
npm run test:memory:e2e
npm run test:quality:e2e
npm run typecheck
npm run lint
npm run format:check
```

A E2E de qualidade usa processos independentes e um repositório Git temporário: falha real do processo, violação real de import, correção, finish, alteração posterior, rejeição cross-worktree, mutação durante gate e evidência no resume. Não usa um modelo de IA nem uma sessão Orca real.
