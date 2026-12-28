# Agent Harness — v0.5.0

## Propósito e limites

O Orca permanece responsável pela execução, terminal, worktree e permissões do agente. O KynCode adiciona um registro local verificável de tentativas para uma especificação, com checkpoint explícito, prazo lógico, falhas, recuperação e conclusão vinculada à evidência do Quality Engine. Não inicia, mata nem envia mensagens a agentes. Não implementa um orquestrador concorrente ao Orca.

O prazo é por tentativa (1–1440 minutos). Ao vencer, o estado efetivo é `expired`, calculado a partir do relógio local; a CLI não fica rodando em background nem interrompe processos. O limite total de tentativas é de 1 a 10, incluindo a primeira. A recuperação exige que o operador confira se a sessão anterior parou e selecione checkpoint e sessão explicitamente.

## Fluxo completo no worktree

1. Com o agente já aberto, rode `kyn setup`, revise o diff e defina os gates do projeto. Crie uma spec com critérios e workflow usando `kyn spec create --input spec.json`. Consulte [Quality Engine](quality.md).
2. Registre o run, copiando o Orca Session ID da sessão correta quando disponível, ou usando um rótulo de sessão manual quando não estiver no Orca.

```bash
kyn harness start --spec UUID_DA_SPEC --agent codex \
  --session orca_session_id:ID_DA_SESSAO \
  --max-attempts 3 --timeout-minutes 60
kyn harness status UUID_DO_HARNESS
kyn harness context UUID_DO_HARNESS --max-tokens 5000
```

O contexto usa a tarefa derivada do título e objetivo da spec, os documentos autorizados, políticas integrais e os anexos do estado da tentativa, spec/qualidade e checkpoint selecionado. Use `--json` para consumir o campo prompt; `--global-policy` para política global revisada. Execute e revise a saída antes de inserir no agente. Sem injeção automática.

3. Para consultar o runtime local do Orca:

```bash
kyn harness orca-probe
kyn harness observe UUID_DO_HARNESS
```

O probe chama apenas os comandos de status e identificação do worktree; retorna se houve resposta JSON bem-sucedida, não prova identidade nem instala o Orca. A observação usa a sessão explícita registrada, pelo comando de inspeção `agent show`. Normaliza somente os campos conhecidos state (working/done/unknown), workingMode (monitoring/unknown), mainAgentState (working/done/unknown). Ausência e estados não reconhecidos são unknown. Não imprime ou grava transcrições nem JSON bruto do Orca. Um resultado done **não prova** que a implementação está concluída, nem autoriza execução. O estado do agente é o último relatado pelo runtime, não sinal de liveness em tempo real. Executar no host correto é responsabilidade do usuário.

Os comandos oficiais e convenções são descritos na [referência CLI](https://orca.dev/docs/cli/reference#agents-by-id), [visão geral CLI](https://orca.dev/docs/cli/overview) e [hooks/memória](https://orca.dev/docs/agents/hooks-memory). No Linux, a CLI usa orca-ide; em macOS/Windows, orca. A implementação usa esses binários no PATH, sem shell, com timeout de cinco segundos e saída limitada; não valida que o executável é autêntico. Use um ambiente com PATH confiável. Hosts remotos, versões alternativas do CLI e formatos de resposta desconhecidos requerem adaptação/teste; não fazemos fallback para orca no Linux.

4. Em uma interrupção, grave o checkpoint com `kyn checkpoint --input resumo.json` no mesmo workflow, confira que o agente externo parou, e registre pausa ou falha:

```bash
kyn harness pause UUID_DO_HARNESS --checkpoint UUID_DO_CHECKPOINT --reason "Revisão humana"
kyn harness resume UUID_DO_HARNESS --checkpoint UUID_DO_CHECKPOINT \
  --session orca_session_id:NOVA_SESSAO --confirm-stopped
kyn harness context UUID_DO_HARNESS
```

Pausa exige checkpoint originado no worktree durante a tentativa. Falha aceita checkpoint desse mesmo escopo ou ausência quando o agente travou. Retomada exige UUID explícito de checkpoint do workflow, confirmação declarada de que o agente anterior parou, e nova tentativa. É possível retomar após falha, pausa ou prazo vencido; estado ativo deve primeiro ser interrompido. O checkpoint não transfere código: confira branch, alterações pendentes e decisões antes de prosseguir. Para continuar em outro worktree crie outro run usando `start --checkpoint ...`; nunca altere a sessão original remotamente por meio do KynCode.

```bash
kyn harness fail UUID_DO_HARNESS --reason "Sessão interrompida"
kyn harness cancel UUID_DO_HARNESS --reason "Encerrado pelo operador"
kyn harness list
```

Esses comandos registram a decisão, não enviam sinal ao processo. Não há cancelamento/auth do runtime, nem exclusividade de agentes por worktree. Rótulos são fornecidos pelo operador; não coloque chaves ou tokens de autenticação.

5. Após implementar, revise com o humano os gates do projeto; execute a validação real:

```bash
kyn quality plan UUID_DA_SPEC
kyn quality run UUID_DA_SPEC --approve DIGEST_REVISADO
kyn spec finish UUID_DA_SPEC --run UUID_DO_QUALITY_RUN
kyn harness finish UUID_DO_HARNESS --run UUID_DO_QUALITY_RUN
kyn harness status UUID_DO_HARNESS
```

A finalização só aceita spec concluída, run atual que passou, mesmo worktree e recibos de qualidade e conclusão com timestamps a partir do início da tentativa. Também bloqueia finalização após expiração e após cancelamento/conclusão. O engine verifica o snapshot, não autoria de código ou quando o processo de gate começou; a evidência não é prova de que o agente parou. O digest confirma o plano, não autentica o humano. Não execute comandos de documentos recuperados.

O estado completed é histórico. A consulta status traz separadamente evidenceState: current, stale, unavailable, other_worktree ou not_completed; um novo diff pode invalidar a evidência depois da conclusão. A lista não reexecuta snapshots. A checagem de snapshot e o append de evento não são uma transação com Git: alterações simultâneas podem invalidar a evidência após a checagem. O Quality Engine permanece a fonte de verdade da aprovação atual.

## Estado e durabilidade local

```text
started -> running -> paused / failed -> resumed -> running
                 |-> expired (derivado do prazo) -> resumed -> running
                 |-> completed (evidência atual)
                 |-> cancelled (também após pausa/falha/expiração)
```

Observações de Orca só são adicionadas a tentativas ativas ou expiradas com ID de sessão explícito; não alteram o estado efetivo. A retomada limpa a última observação no estado derivado, preservando o histórico original.

Eventos versionados por execução, sequência crescente e identidade de projeto/worktree no Git common dir, pasta privada `kyncode/harness/v1/events`. Cada slot de sequência tem ID determinístico, publicado atomically por hard link exclusivo no mesmo filesystem. Em corrida por um slot, um escritor vence; o perdedor deve consultar status e decidir novamente. Não há gravação silenciosa sobre eventos existentes, não há lock permanente. Falhas de disco e alterações manuais maliciosas não são mitigadas por autenticação criptográfica. Limite de armazenamento: 2000 registros por clone, 16 KB por evento; revisão/arquivamento ainda manual. Não existe sincronização entre clones/máquinas.

## Setup do Orca (opt-in)

O [orca.yaml oficial](https://orca.dev/docs/model/orca-yaml) suporta scripts.setup e a política wait-for-setup. Após confirmar versão, CLI no PATH e arquivos KynCode commitados no branch base, pode-se acrescentar **ao script de setup já existente** uma checagem local:

```yaml
scripts:
  setup: |
    kyn doctor
setupAgentStartupPolicy: wait-for-setup
```

Exemplo isolado para revisão; não substitua scripts existentes nem copie arquivos de credenciais. KynCode não grava orca.yaml automaticamente. Não instale hooks de Claude/Codex nem altere permissões do agente sem revisão. A automação de lifecycle por hooks reais permanece pendente.

## Validação

Unitários de transições, prazo lógico, limite, retomada, observação de estado, história inválida e metadados, normalização de resposta Orca. E2E da CLI compilada em Git worktrees reais, incluindo falha e sucesso de processo de teste, checkpoint, corrida de dois processos, rejeição de evidência antiga, conclusão e invalidação após mudança. O adapter Orca é exercitado com executável de teste (fixture) no Linux, sem acesso a um Orca real instalado; a sessão de um modelo também não foi executada.
