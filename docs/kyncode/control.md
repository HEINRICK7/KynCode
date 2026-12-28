# Agent Control — contratos e guardrails

[Documentação](../README.md) · [Harness](harness.md) · [Orca](orca.md) · [Qualidade](quality.md)

KynCode v0.7.0 adiciona uma camada local de controle de entrega ao harness existente. O contrato imutável vincula spec, harness, worktree Git, commit-base, política e limites de consumo. O Orca continua responsável pelo agente e seus processos.

| Engine | Comportamento implementado |
| --- | --- |
| Policy | Política JSON estrita e deny por padrão. |
| Permission | Decisão allow, deny ou review; comandos e tools exigem aprovação de snapshot. |
| Scope | Diff relativo à base, incluindo worktree, index, HEAD e untracked não ignorados. |
| Acceptance | Conclusão do harness exige spec finalizada, gates atuais, auditoria e review. |
| Conflict | Sobreposição conservadora dos escopos de escrita não encerrados. |
| Security | Caminhos administrativos e sensíveis protegidos; varredura limitada de credenciais. |
| Design | Review obrigatório quando declarado ou detectada mudança de UI; checklist manual. |
| Budget | Uso cumulativo por tentativa em tokens e micros de USD; limite e cobertura. |
| Project intelligence | Spec, contexto, memória, registry, propostas e relatório dos contratos. |
| Observability | Histórico de recibos, status, auditoria e dashboard HTML offline. |

## Adoção

Execute kyn setup em um Git worktree e revise e commite a configuração antes de iniciar agentes. Para obrigar contratos nas execuções KynCode, crie .kyncode/control.json:

```json
{"schemaVersion":1,"requireContract":true}
```

O próprio KynCode usa esse modo. Sem esse arquivo, fluxos legados permanecem compatíveis. Proteja a configuração por Git e permissões reais do host. Não habilite o modo estrito enquanto houver harness legados que precisem finalizar sem contrato. O upgrade altera o esquema de snapshot: revalide entregas pendentes.

Use o [modelo de política](../../config/agent-contract.example.json) para adaptar o escopo à tarefa. Salve a política revisada fora do worktree, ou versione antes do início:

```json
{
  "reads": ["src/**", "tests/**", "package.json", "AGENTS.md"],
  "writes": ["src/domain/payment/**", "tests/payment.test.ts"],
  "deny": ["src/domain/payment/private/**"],
  "commands": [{"program":"npm","args":["run","test:run"]}],
  "tools": ["browser.inspect"],
  "tokenLimit": 25000,
  "costLimitMicros": 2000000,
  "designReview": false
}
```

Seletores aceitam caminho relativo exato ou pasta terminada em /**; sem glob genérico, caminhos absolutos, travessia ou .git. Deny prevalece. Comandos e argumentos são literais, não shell; tools são IDs revisados pelo usuário, com argumentos literais da chamada incluídos no digest de aprovação, não autorização automática de MCP. Network é negado no protocolo. Preflight não executa ações. Orçamentos null desativam o respectivo limite; 1 USD = 1.000.000 micros. Nunca registre estimativa como medição.

## Fluxo no Orca

1. Crie e revise spec, critérios e gates. Abra a sessão/worktree no Orca sem iniciar mudanças.
2. Registre a execução no worktree limpo com commit existente:

```bash
kyn harness start --spec SPEC_ID --agent orca --session orca_session_id:SESSAO_CONFIRMADA --contract-policy /caminho/policy.json
kyn harness context HARNESS_ID
```

O retorno inclui contract.id. O contexto inclui a política e instruções de preflight. O comando registra a execução externa; não inicia o Orca. Se o vínculo falhar, cancela o registro. Alternativamente, em projeto não estrito, kyn contract create --harness HARNESS_ID --input policy.json vincula a primeira tentativa antes de alterações.

3. Cheque ações antes da execução:

```bash
echo '{"kind":"write","target":"src/domain/payment/amount.ts","args":[]}' | kyn contract check CONTRACT_ID --input -
```

Exit 0 = allow; exit 2 = review; exit 1 = deny ou erro. Não execute quando review ou deny. Comandos/tools listados exigem aprovação explícita de exatamente a mesma ação:

```bash
echo '{"kind":"command","target":"npm","args":["run","test:run"]}' | kyn contract check CONTRACT_ID --input -
echo '{"kind":"command","target":"npm","args":["run","test:run"]}' | kyn contract approve-action CONTRACT_ID --input - --digest DIGEST_DO_CHECK --note "Comando e scripts revisados"
```

Cheque novamente imediatamente antes de executar pelo host. O recibo vale para a mesma ação, tentativa e snapshot; não é token de uso único e não autentica o aprovador.

4. Registre consumo cumulativo medido antes de retomar ou finalizar:

```bash
kyn contract usage CONTRACT_ID --tokens 12000 --cost-micros 350000
```

Atualizações não decrescentes; use --attempt N para registrar medição tardia de tentativa anterior antes da conclusão. O motor faz a soma da última medição por tentativa. O Learning mantém recibos históricos separados: não some os mesmos dados duas vezes.

5. Revise o plano, execute gates e finalize a spec (IDs e digests são os devolvidos pela CLI):

```bash
kyn quality plan SPEC_ID
kyn quality run SPEC_ID --approve DIGEST_DO_PLANO
kyn spec finish SPEC_ID --run QUALITY_RUN_ID
kyn contract audit CONTRACT_ID
```

Audit retorna JSON e exit 1 enquanto houver bloqueio, inclusive review pendente. Corrija findings, conflitos, orçamento e gates antes de registrar revisão.

6. Registre revisão humana da entrega:

```bash
kyn contract review CONTRACT_ID --kind delivery --digest REVIEW_DIGEST --note "Critérios, diff, testes e evidências revisados"
```

Quando designRequired for true, examine desktop/mobile, consistência visual, navegação pelo teclado, contraste, estados de interação e clareza do conteúdo. Parta do [modelo de revisão](../../config/design-review.example.json), que inicia com todos os itens false. Confirme manualmente cada item e referencie evidência verdadeira:

```json
{
  "visualConsistency": true,
  "responsive": true,
  "accessibility": true,
  "interactionStates": true,
  "contentClarity": true,
  "evidenceRef": "Registro local de revisão visual"
}
```

```bash
kyn contract review CONTRACT_ID --kind design --checklist /caminho/checklist.json --digest REVIEW_DIGEST --note "Design e acessibilidade revisados"
kyn contract audit CONTRACT_ID
kyn contract finish CONTRACT_ID --run QUALITY_RUN_ID
```

O comando kyn harness finish HARNESS_ID --run QUALITY_RUN_ID passa pela mesma guarda obrigatória quando houver contrato; no modo estrito recusa harness sem contrato. Spec finish é recibo intermediário de qualidade, não encerramento do contrato. Mudanças de snapshot, uso, tentativas ou conflitos invalidam reviews correspondentes. Confirme parada do agente no Orca antes de cancelar e liberar escopos.

## Observabilidade

```bash
kyn contract list
kyn contract history CONTRACT_ID
kyn control report
kyn control dashboard > /tmp/kyncode-dashboard.html
```

O HTML é um snapshot offline sem scripts externos. Exporte fora do worktree para evitar invalidar evidência. O relatório inclui contratos, estados, uso, conflitos potenciais, qualidade histórica e bloqueios atuais no worktree. Outros worktrees aparecem como registros históricos. Para análise histórica detalhada use kyn insights report, kyn learning proposals e kyn registry list.

## Limites e segurança

- Protocolo cooperativo e guarda obrigatória na conclusão pelo KynCode, **não sandbox ou interceptador de ferramentas do Orca**. Não impede processos externos de agir sem consultar o CLI. Use permissões, isolamento e credenciais controladas pelo host.
- Auditoria examina as diferenças visíveis relativas à base, index, HEAD e arquivos untracked não ignorados. Não reconstrói ações transitórias, arquivos removidos, commits intermediários com conteúdo revertido, histórico de acessos, dados de rede ou arquivos ignorados. Recusa index oculto, caminhos inseguros e conteúdo não examinável (1 MiB por versão, 16 MiB total, 2.000 paths). Não é scanner de CVEs ou DLP completo.
- Gates são comandos locais revisados no fluxo Quality, não interceptados automaticamente pelo preflight de ações. Revise os scripts e dependências. A proteção administrativa se aplica ao contrato, não impede alterações do mantenedor humano fora dele.
- Recibos locais não autenticam identidades nem oferecem storage inviolável. Quem tem acesso ao filesystem pode modificá-los.
- Conflitos são sobreposições potenciais, não merge conflicts comprovados. Não há transação global entre o audit, alterações concorrentes de outros processos e a publicação da conclusão. Pausa, falha e expiração mantêm reserva até encerramento.
- Sem importação automática de consumo, controle de cobrança ou teste visual automatizado. Checklist é manual; orçamento depende de medições honestas. Em hosts onde o Orca/provedor não expõe tokens medidos por tentativa, defina `tokenLimit: null` (em vez de fabricar valores).
- Ferramentas externas do host (por exemplo, indexadores globais como `graft`) podem criar arquivos não rastreados como `.gitignore` ou `.ignore`, que a auditoria estrita sinaliza corretamente como `outside_scope`.
- Integração real de hooks e execução com a versão instalada do Orca permanece para validação. Os E2E usam Git/CLI reais e fixture no teste de Orca, não um agente real.

## Evolução 0.8

O [Native Runtime](runtime.md) adiciona hooks opcionais, vínculo de sessão nativa, revisão destacada Ed25519 para comandos e entrega, correlação pre/post e modo estrito de Runtime. Contratos antigos continuam cooperativos; as limitações de isolamento do host permanecem.
