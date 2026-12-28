# Learning & Observability Engine — v0.6.0

O KynCode agora analisa o histórico local do Quality Engine e do Harness, calcula indicadores com proveniência, registra relatórios de uso fornecidos explicitamente e propõe melhorias determinísticas. Não usa LLM, não envia dados para fora do clone e não altera políticas automaticamente.

## Métricas históricas

```bash
kyn insights report
kyn insights report --workflow pix-monitor
kyn insights report --workflow pix-monitor --token-budget 50000 --cost-budget-micros-usd 2500000
```

Os dois limites são comparações **posteriores e consultivas**, não bloqueadores de chamadas a modelos. 1 USD = 1.000.000 micro-USD. O valor 2500000 equivale a USD 2,50.

O relatório JSON contém:

- Specs e recibos de qualidade históricos: runs aprovados, falhos, invalidados por mudança/snapshot indisponível, recibos de conclusão. Runs invalidados ficam fora da agregação por gate. Os gates são agrupados por workflow, digest da configuração e ID para não misturar configurações diferentes; os resultados informam contagem, duração média dos gates executados, e IDs dos runs que falharam. Não são causas-raiz.
- Histórico do Harness: runs/attempts/retries, interrupções relatadas, pausas, observações, estado efetivo calculado pelo relógio e métricas por perfil de agente. completed é histórico; o relatório não revalida snapshots nem comprova o estado atual dos processos. Para aprovação atual use `kyn spec status` ou `kyn harness status`. Os perfis recebem tarefas diferentes, portanto não existe ranking de desempenho, atribuição causal ou medição real de latência de modelo.
- Uso explícito: número de tentativas abrangidas por relatórios de tokens e custos, totais reportados, origem declarada e orçamento. Sem amostras, o total é null; zero significa que alguém informou zero. Orçamento exceeded só indica que a soma reportada excedeu o limite; se há tentativas sem medição e a soma não excedeu, o estado é unknown_incomplete. within_reported só existe com todas as tentativas do escopo medidas. Mesmo cobertura total não autentica a origem nem a precisão dos valores.

O relatório usa dados locais do mesmo clone. Pode falhar se uma leitura concorrente estiver incompleta ou houver registros inválidos; repita a consulta depois de verificar o histórico. Não lê conversas, prompts brutos, diagnósticos textuais de qualidade, arquivos de aplicação ou valores de credenciais para produzir indicadores.

## Relatórios de consumo (opt-in)

O operador deve obter um relatório **real e específico da tentativa** do provedor ou outra fonte confiável e escolher explicitamente registrá-lo. Não estime consumo real a partir de mensagens, duração, quantidade de chamadas ou orçamento heurístico de contexto.

Exemplo fictício de arquivo usage.json:

```json
{
  "harnessId": "00000000-0000-4000-8000-000000000001",
  "attempt": 1,
  "source": "provider_report",
  "reference": "receipt-reference-1",
  "model": "provider/model-label",
  "inputTokens": 1200,
  "outputTokens": 300,
  "costMicrosUsd": 2500
}
```

Substitua pelo ID existente e valores realmente reportados. source pode ser provider_report (importado pelo operador) ou operator_report (contagem/custo reportado por operador). Nenhum método autentica o provedor. reference é rótulo opaco único por tentativa/fonte, nunca credencial ou URL assinada. Não use relatório agregado da sessão em múltiplas tentativas.

```bash
kyn usage record --input usage.json
kyn usage list
```

Tokens de entrada e saída entram juntos ou ambos null. Custo pode ser null. Pelo menos uma medição é obrigatória. Uma tentativa ainda ativa (inclusive prazo vencido sem registro de interrupção) não aceita recibo; finalize/registre pausa, falha, cancelamento ou retome explicitamente antes. Somente o worktree dono do Harness pode registrar uso. O slot imutável por tentativa evita dupla contagem; referências duplicadas na mesma fonte também são recusadas e a leitura rejeita inconsistências (inclusive concorrência entre slots diferentes). Não há edição/substituição de recibos; correções e arquivamento ainda exigem uma política de migração futura. Não grave dados pessoais, segredos ou transcrições.

## Propostas de melhoria (revisão autenticada via Ed25519)

```bash
kyn knowledge authority init --public-key autoridade.pub.pem --write-policy
kyn learning reviewer challenge --reviewer human:alice --public-key alice.pub.pem --json
kyn learning reviewer add --reviewer human:alice --public-key alice.pub.pem --authority-signature enroll.sig
kyn learning reviewer list
kyn learning proposals --workflow pix-monitor
kyn learning review-challenge DIGEST_DA_PROPOSTA --decision accept --reviewer human:alice --note "Investigar regressão com teste reproduzível" --json
kyn learning review DIGEST_DA_PROPOSTA --decision accept --reviewer human:alice --note "Investigar regressão com teste reproduzível" --recorded-at ISO_UTC --signature review.sig
kyn learning reviews
```

Duas ou mais falhas em runs válidos do mesmo gate/workflow/configuração produzem uma recomendação de investigar a regressão. Duas ou mais falhas de execução relatadas no Harness de um workflow produzem uma recomendação de investigar recuperação e escopo. Ordem determinística, IDs de evidência explícitos. A recomendação é um ponto de partida, não diagnóstico causal ou patch automático.

Os registros `LearningReviewerBinding` e `LearningReview` usam `schemaVersion: 2` e **reutilizam exatamente a mesma autoridade de confiança do projeto** criada pelo Knowledge Engine (`knowledge/v1/authority.json` e `.kyncode/knowledge-trust.json`). Nenhum revisor pode ser cadastrado diretamente sem assinatura Ed25519 destacada da autoridade sobre `kyncode:learning-reviewer-enrollment:v1`. As revisões reaproveitam `ed25519Verifier`, `reviewerPublicKey` e `readBounded` do Native Runtime; o desafio (`kyncode:learning-review-signature:v1`) vincula `projectId`, `worktreeId`, `proposalId`, `decision`, `reviewer`, `reviewerPublicKey`, `note` e `recordedAt`. Registros legados `schemaVersion: 1` sob `learning/v1/reviews/` permanecem preservados intactos em disco (somente leitura) e **nunca** são aceitos como válidos ou confiáveis automaticamente. A revisão continua não alterando a Bíblia Técnica, `AGENTS.md`, código ou configurações; as chaves privadas da autoridade e dos revisores devem permanecer fora do acesso dos agentes.

## Registry de skills e MCPs

Consulte [contrato Registry](registry.md). A aprovação governa apenas descoberta de metadados, sem execução ou instalação. Incluímos fontes de skills de governança e revisão de design para o próprio KynCode, inicialmente pendentes de revisão.

## Durabilidade e privacidade

Usa o mesmo Git common dir, com pastas privadas `kyncode/learning/v1/usage`, `kyncode/learning/v2/reviewers` e `kyncode/learning/v2/reviews` (preservando `kyncode/learning/v1/reviews` como legado somente leitura sem auto-confiança), arquivos versionados e publicação atômica (sem sobrescrita). Limites: 2000 registros por coleção, 16 KB por registro. Não há sincronização automática entre máquinas/clones, dashboard web, serviço periódico, coleta de billing ou provider API. Não é sandbox; a custódia das chaves privadas permanece externa ao KynCode. Consulte as limitações dos engines anteriores.

## Validação

Testes unitários de agregação, ausência versus zero, limites, propostas de evidência e validação de manifesto. E2E em dois worktrees Git com processos de teste reais falhos/aprovados, checkpoints, tentativas, recibos de uso declarados, revisão persistente, nova evidência e registry. O Orca real e as APIs de provedores não foram usados.
