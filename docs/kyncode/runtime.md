# Native Runtime — Orca, Claude Code, Codex (0.8)

[Agent Control](control.md) · [Orca](orca.md) · [Arquitetura](../architecture.md)

A camada Runtime associa um contrato KynCode a uma tentativa, um worktree Git, uma sessão nativa de Claude Code ou Codex e uma chave pública Ed25519. Os hooks existentes desses agentes chamam a CLI antes/depois de operações cobertas. O Orca continua gerenciando as sessões; não foi criado um driver proprietário do Orca.

## Capacidades e limites

| Evento | Tratamento |
| --- | --- |
| SessionStart / Stop / SessionEnd | Observação local, jamais conclusão automática do harness. |
| PreToolUse (Claude) | Read, Write, Edit e Bash literal; escopo, credenciais comuns, orçamento e review. |
| PreToolUse (Codex) | Bash literal e apply_patch com cwd explícito, todos os caminhos do patch e destinos de rename checados. |
| PostToolUse / PostToolUseFailure (Claude) | Correlação com o ID e a ação normalizada de um preflight allow. Post divergente é registrado como unmatched. |
| PostToolUse (Codex) | Mesma correlação quando o host fornece os campos necessários. |

Ferramentas desconhecidas, subagentes sem binding próprio, contexto remoto, shell composto, expansão, redirecionamentos, comando interativo conhecido e opções ambíguas são recusados quando chegam ao gateway. O preflight emite exit 2 com mensagem sanitizada para deny/review/erro de validação; em allow retorna 0 sem conceder permissões especiais no agente. Pós-operação e eventos de ciclo de vida são observações, não tentativas de bloquear algo já ocorrido.

**Isto não é um sandbox.** Não há garantia de que cada ferramenta passe por hooks, que a versão instalada tenha o mesmo schema, que um processo ausente ou timeout seja bloqueado pelo host, nem que comandos aprovados não iniciem processos/acessem arquivos fora do escopo. Codex tem superfícies que podem não emitir PreToolUse (por exemplo, certas entradas em sessões de terminal), e outros hooks podem mudar uma chamada. A correlação de post detecta divergências observáveis; não prova cobertura total. Não execute um agente não confiável sob a mesma identidade que administra as políticas e os recibos.

Use Orca em **Settings → Agents → Agent Permissions → Manual**. Nunca habilite bypass de permissões ou trust de hooks para fazer funcionar. Preserve os hooks de status do Orca. Na validação real com Orca `1.4.324`, constatou-se que `~/.codex/hooks.json` já contém hooks gerenciados pelo Orca (`PreToolUse`, `PostToolUse`, `SessionStart`, `Stop`, `UserPromptSubmit`, `PermissionRequest`, `SubagentStart`, `SubagentStop`, `Interrupt`) que precisam ser preservados em qualquer mesclagem opt-in. A integração ao vivo com binários reais de Codex e Claude Code ainda permanece pendente de validação.

## Preparar uma sessão controlada

1. Instale KynCode em uma localização confiável, preferencialmente fora do worktree do agente. Abra o worktree no Orca e mantenha o agente ocioso. Configure a política e a spec normalmente. Antes de iniciar o contrato, revise e versione a configuração do projeto. Opcionalmente, para **exigir Runtime na entrega de todo harness**, crie e commite .kyncode/runtime.json:

```json
{"schemaVersion":1,"requireRuntime":true}
```

Combine com .kyncode/control.json exigindo contrato. O template está em [config/runtime-policy.example.json](../../config/runtime-policy.example.json). Sem a opção, harness sem vínculo Runtime continua compatível com a versão anterior. Depois de vincular qualquer tentativa, o Runtime exige novo vínculo em tentativa retomada e aprovação assinada na entrega.

2. Em um dispositivo/conta do revisor independente, gere um par Ed25519. O material privado não deve ser acessível pelo agente, nem entrar no Git, no worktree ou no armazenamento de KynCode.

```bash
openssl genpkey -algorithm ED25519 -aes-256-cbc -out reviewer-private.pem
openssl pkey -in reviewer-private.pem -pubout -out reviewer-public.pem
```

Transfira **somente a chave pública** ao computador que executa KynCode. A assinatura garante posse da chave, não prova identidade jurídica/humana; o registro local da chave e o storage precisam ser protegidos pela separação de contas/permissões do host. O próprio CLI não guarda nem usa a chave privada.

3. Registre o harness com contrato conforme [Agent Control](control.md), antes de editar. Obtenha o session_id nativo do provedor (não confunda com o Orca session ID). O operador pode usar o recurso de diagnóstico/log de hooks do provedor ou capturar apenas o campo de uma ocorrência real SessionStart, sem persistir a carga completa. KynCode também oferece um extrator local de metadados para entrada JSON explícita:

```bash
kyn runtime identify --provider claude --input EVENTO_CONTROLADO.json
```

Esse comando é diagnóstico; não cria recibo nem comprova que o evento veio do host. Não fabrique eventos para substituir validação real.

```bash
kyn runtime bind CONTRACT_ID --provider claude --session SESSION_ID_NATIVO --public-key /caminho/reviewer-public.pem
kyn runtime config BINDING_ID > /tmp/kyn-hooks.json
```

Para Codex use --provider codex. O binding é imutável por tentativa, e armazena somente hash do session ID. Config gera JSON com comandos absolutos específicos do worktree e da tentativa.

4. **Instalação explícita, não automática:** revise e mescle as entradas de hooks geradas com sua configuração local, mantendo todas as existentes. Para Claude, use a configuração local do projeto (.claude/settings.local.json). Para Codex, examine os arquivos de hooks/configuração do projeto suportados pela versão instalada e o navegador /hooks; revise e confie no hook por seu mecanismo normal. Não substitua os hooks gerenciados pelo Orca nem use configuração de bypass. O arquivo de configuração local não deve ser rastreado por Git nem aparecer como alteração fora do contrato; configure o ignore local previamente, verificando que não existe um arquivo tracked que seria sobrescrito. Nunca instale esse binding específico globalmente em outros projetos.

Se precisar retomar/reabrir, confirme que a sessão nativa continua com o mesmo ID. Se não, abra uma nova tentativa pelo fluxo de recuperação, vincule a nova sessão e gere outra configuração. No host, valide primeiro uma leitura permitida e outra negada sem conteúdo sensível. Confira os recibos em kyn runtime history BINDING_ID. Não considere a integração ativa apenas porque o JSON foi gerado.

## Aprovação de comando

Um comando listado na política recebe decisão review. O hook bloqueia a operação e informa um REQUEST_ID. O usuário revisa a chamada proposta no próprio agente, confirma o script/dependências e reproduz exatamente seu descritor:

```json
{"kind":"command","target":"npm","args":["run","test:run"]}
```

```bash
kyn runtime challenge REQUEST_ID --input /caminho/action.json > /tmp/challenge.txt
```

O CLI verifica o descritor, a tentativa e o snapshot atual; a saída é uma sequência de 64 caracteres sem newline. Transfira apenas o desafio ao dispositivo de revisão. Assine os bytes exatos, sem adicionar uma quebra de linha:

```bash
openssl pkeyutl -sign -rawin -inkey reviewer-private.pem -in challenge.txt -out signature.bin
```

Importe a assinatura de 64 bytes no computador do KynCode:

```bash
kyn runtime approve REQUEST_ID --signature /caminho/signature.bin
```

O agente pode propor novamente o mesmo comando. O gateway revalida a política e o snapshot e confere a assinatura com a chave pública vinculada. Aprovação local antiga por contract approve-action não substitui a assinatura Runtime. Não autorize scripts não revisados; a autorização pode ser reutilizada para a mesma ação, tentativa e snapshot, não é um token one-shot. Uma mudança de snapshot exige novo desafio (restaurar bytes e demais componentes exatos do snapshot pode revalidar a autorização; use limites e permissões nativas).

## Entrega assinada

Finalize a spec, rode os gates e registre a revisão humana de entrega/design pelo fluxo anterior. Runtime requer pelo menos uma observação PostToolUse correlacionada e nenhuma observação pós-operação divergente na tentativa atual. Stop, idle ou done no Orca nunca significam aceitação.

```bash
kyn contract audit CONTRACT_ID
kyn runtime delivery-request BINDING_ID --digest REVIEW_DIGEST > /tmp/delivery-request.json
jq -j '.challenge' /tmp/delivery-request.json > /tmp/challenge.txt
```

Revise o diff e os gates, assine challenge.txt no ambiente independente exatamente como no exemplo anterior. Use o id da delivery-request.json (diferente do id de comando):

```bash
kyn runtime approve DELIVERY_REQUEST_ID --signature /caminho/signature.bin
kyn contract finish CONTRACT_ID --run QUALITY_RUN_ID
```

O gateway valida a assinatura de entrega vinculada ao digest atual da auditoria e aos recibos pre/post da tentativa (novas operações invalidam a assinatura), além de todos os guardrails da versão anterior. O comando harness finish também passa por essa guarda. Uma assinatura de comando não autoriza entrega: os domínios de assinatura são separados. Eventos pós-operação não pareados bloqueiam conclusão; investigue a causa e retome em tentativa nova apenas após revisão humana e confirmação da parada da anterior.

## Observabilidade e privacidade

```bash
kyn runtime report
kyn runtime history BINDING_ID
kyn control report
kyn control dashboard > /tmp/kyncode-dashboard.html
```

Os recibos contêm estado, timestamps, razão categórica, nome da ferramenta, hashes do ID da chamada, da ação e do snapshot quando disponível. Não persistem patch, comando bruto, conteúdo lido/escrito, resultados da ferramenta, transcrições ou native session ID. As assinaturas e chaves públicas são registros locais. O relatório mostra contagens históricas, não uma prova de cobertura nem telemetria em tempo real. Armazene e archive o histórico local com cuidado: os repositórios de registros têm limite de 2.000 arquivos por categoria nesta versão.

## Referências oficiais consultadas

- [Orca — hooks e memória](https://orca.dev/docs/agents/hooks-memory)
- [Orca — agentes e permissões](https://orca.dev/docs/agents/supported)
- [Claude Code — referência de hooks](https://code.claude.com/docs/en/hooks)
- [OpenAI Codex — source do runtime de hooks](https://github.com/openai/codex/blob/main/codex-rs/core/src/hook_runtime.rs)
- [OpenAI Codex — handler PreToolUse](https://github.com/openai/codex/blob/main/codex-rs/hooks/src/events/pre_tool_use.rs)
- [Codex — cobertura de write_stdin, issue de acompanhamento](https://github.com/openai/codex/issues/69010)

As interfaces podem mudar entre versões. Antes de transformar os hooks em política de produção, rode o cenário de validação no host real, com permissões manuais, e confirme cobertura, comportamento de erro e isolamento.
