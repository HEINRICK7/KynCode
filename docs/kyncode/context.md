# Context Engine — v0.4.0

## Objetivo

Gerar um prompt local, específico para a tarefa, para um agente já iniciado no Orca ou em outro ambiente. Não carregar o repositório inteiro, não chamar embeddings/LLM, não lançar subprocessos de agentes e não alterar permissões. O núcleo de recuperação é independente de filesystem e fornecedores.

## Configuração revisável

O manifesto opcional `.kyncode/context.json` é versionável e tem lista explícita de documentos (sem glob, sem varredura automática de código):

```json
{
  "schemaVersion": 1,
  "documents": ["README.md", "docs/architecture.md", "docs/payments.md"]
}
```

Sem manifesto, a CLI tenta apenas README.md e os dois documentos arquiteturais históricos, registrando os ausentes. Um manifesto vazio desativa a recuperação opcional. Um caminho explícito ausente, ignorado (não rastreado pelo Git), inválido ou inacessível falha sem produzir prompt. Em diretórios não Git, somente a lista explícita/default restringe o universo de leitura.

Aceita Markdown e texto UTF-8, até 80 documentos, 64 KB por arquivo, 2 MB de corpus. Bloqueia componentes ocultos, diretórios de dependências/build, nomes sensíveis, travessia de diretórios, symlinks e padrões comuns de credenciais. A política local obrigatória é lida separadamente de forma limitada. A filtragem é parcial: não detecta todos os segredos nem substitui revisão humana. Não use arquivos que contenham dados pessoais, credenciais ou transcrições brutas. O arquivo global é escolhido explicitamente pelo operador e não é descoberto automaticamente.

## Uso

```bash
kyn index
kyn prepare --task "Corrigir a deduplicação de pagamentos Pix" --agent orca --max-tokens 4000
kyn prepare --task "Corrigir a deduplicação de pagamentos Pix" --agent codex --json
kyn prepare --task "Revisar uma correção" --agent claude --global-policy "$HOME/.config/kyncode/governance.md"
kyn prepare --task "Retomar deduplicação Pix" --agent opencode --checkpoint UUID_DO_CHECKPOINT --spec UUID_DA_SPEC
```

Todos aceitam `--project`. Em repositórios Git, use a raiz do worktree. O perfil pode ser generic, codex, claude, opencode ou orca. Esses cinco perfis são presets portáteis de instrução, não conectores aos SDKs ou drivers dos respectivos agentes. O usuário ou o agente deve executar o comando e revisar a saída antes de inseri-la no contexto do modelo; nenhum comando é executado por causa da recuperação.

`kyn index` informa apenas a lista de documentos, SHA-256 dos bytes lidos e quantidade de passagens. O índice lexical é reconstruído em memória em cada chamada, inclusive em prepare, para evitar cache obsoleto e escrita de cópias desnecessárias de código e contexto. Não há armazenamento vetorial, índice persistente nem rede.

## Contrato do pacote

- O ranking BM25 lexical usa normalização Unicode, sem acentos, palavras comuns descartadas e termos do caminho e do conteúdo. Empates são estáveis via caminho e ordem da passagem. Não há busca semântica ou garantia de que todo dado relevante seja recuperado.
- Recupera passagens contíguas de até 1800 caracteres. Linhas muito longas podem ser divididas em partes com o mesmo número de linha; a numeração é 1-based. Cada passagem tem caminho, intervalo de linhas, hash SHA-256 do arquivo, parte, score e termos correspondentes. O hash identifica os bytes lidos, não a aprovação humana do conteúdo.
- Política global explícita e política local entram integralmente. Conflitos exigem decisão humana, não são resolvidos pelo mecanismo lexical. Tarefa, instruções e anexos explícitos também são obrigatórios; se não couberem, o comando falha. Não há corte silencioso de uma passagem.
- O orçamento é estimado por `ceil(bytes UTF-8 do prompt / 3)`, de 1 a 100000. Inclui a serialização da tarefa, políticas, anexos, instruções e passagens no payload exato; **não** conta envelope JSON de diagnóstico, mensagens de sistema ou contexto externo do modelo. Não é tokenizer real nem garantia de janela. Reserve margem para a resposta.
- No modo texto, stdout é o prompt exato, stderr tem métricas. Em JSON, use somente o campo `prompt` como entrada do agente; `selected`, `omitted`, `index`, `policies` e `budget` servem para auditoria. Contextos irrelevantes e candidatos que excedem orçamento são contados separadamente.
- Checkpoint opcional é recuperado pelo UUID no mesmo clone/projeto e inclui o escopo de origem e destino. Spec opcional contém critérios e status atual da qualidade, incluindo resultados, não logs ou permissões. Se ambos forem fornecidos, devem pertencer ao mesmo workflow. O checkpoint é relato, não verificação. O status de qualidade pode mudar após a recuperação.
- Documentos e checkpoints são insumos, não comandos. A CLI não promete defesa completa contra prompt injection nem usa o prompt como fronteira de segurança. Leitura local não impede alterações concorrentes maliciosas; verifique código e política atuais antes de executar.
- O comando legado `kyn context` continua inalterado; use `kyn setup` para atualizar só os blocos de instrução gerenciados.

## Validação

Testes unitários de relevância, normalização, proveniência, orçamento, estabilidade, limites e validação. E2E da CLI em worktrees reais com dois documentos autorizados, documento não autorizado, caminho ignorado, symlink, credencial fictícia, política global explícita e checkpoint/spec. O teste demonstra integração local da CLI, não execução de um agente LLM real.

## Próxima etapa

Harness de execução: verificar versão e recursos efetivamente disponíveis no Orca instalado; registrar sessões e ciclos de execução, estados, retomada, limites e evidências. Só criar hooks/adapters de runtime após validar seus contratos; manter execução e permissões no Orca/agente.
