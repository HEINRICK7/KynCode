# Registry local de skills e MCPs — v0.6.0

O manifesto opcional `.kyncode/registry.json` é uma lista revisável de **metadados** de recursos. Não é configuração do runtime MCP de Claude, Codex, OpenCode ou Orca, não instala nada, não conecta servidores, não executa instruções ou ferramentas, não concede permissões. Não use as aprovações como autorização de um agente para ações externas.

```json
{
  "schemaVersion": 1,
  "entries": [
    {
      "id": "review",
      "kind": "skill",
      "description": "Revisão de regras de negócio",
      "enabled": true,
      "capabilities": ["review"],
      "source": {"kind": "local", "path": "skills/review/SKILL.md"}
    },
    {
      "id": "example-mcp",
      "kind": "mcp",
      "description": "Exemplo de referência a substituir",
      "enabled": false,
      "capabilities": ["read metadata"],
      "source": {"kind": "remote", "url": "https://example.invalid/mcp", "revision": "v1"}
    }
  ]
}
```

Exemplo sem servidor real. No manifesto do próprio KynCode, as duas skills de governança e design são inicialmente pending. Em projetos sem manifesto, a lista retorna vazia; setup não cria ou instala recursos.

- Local skill: caminho relativo para uma fonte SKILL.md sob skills/, .kyncode/skills/, .agents/skills/, .claude/skills/ ou .codex/skills/. Local MCP: apenas arquivo de metadados Markdown/JSON sob .kyncode/mcp/. Não coloque o arquivo real de configuração do servidor, comandos, argumentos, variáveis de ambiente, headers ou credenciais. O hash refere-se **somente** ao arquivo indicado, não a dependências, inclusões ou diretório inteiro.
- Remoto: referência HTTPS sem usuário, senha, query ou fragmento, e revisão explícita (pode ser hash de commit ou versão). A origem é declarada, não baixada/verificada e não deve conter tokens na URL. Nenhum request é feito para o endereço. Aprovação remota é apenas revisão dessa referência, não de seu conteúdo.
- Até 50 entradas, até 12 capacidades declaradas por entrada, manifesto e arquivos de metadados limitados a 64 KB. Recusa caminhos externos, sensíveis, links simbólicos e arquivos não rastreados e ignorados no Git. Tripwire de credenciais é parcial; faça revisão humana. Recursos desabilitados não têm o arquivo local lido.
- Os dados de manifesto e SHA-256 local compõem o reviewDigest. Mudanças invalidam aprovação do novo conteúdo; disabled oculta aprovação ativa, e reabilitar exatamente os mesmos metadados recupera decisão anterior se não revogada. Para retirar autorização de descoberta duravelmente, revogue o digest anterior.

## Fluxo de revisão

```bash
kyn registry list
kyn registry show review
kyn registry approve review --digest DIGEST_DA_REVISAO --note "Metadados revisados"
kyn registry history
kyn registry revoke review --digest DIGEST_DA_REVISAO --note "Retirar da descoberta"
```

Estados pending, approved, disabled, revoked. O digest aprovado precisa ser o atual, e a aprovação só vale para descoberta de metadados. A revogação pode ocorrer mesmo se o manifesto mudou ou removeu a entrada; use histórico para identificar o digest. Um digest revogado não pode ser re-aprovado: revise uma nova versão do recurso/descritor primeiro. Decisões são imutáveis, publicadas por slot exclusivo e compartilhadas no clone; evidência de identidade/worktree é local, não prova de autenticação do operador. Não há assinatura digital de fornecedor ou verificação do executável.

Agentes podem consultar registry list para conhecer as fontes revisadas. Antes de ler/instalar/ligar um recurso, o humano deve verificar a origem, permissões, dependências e versão reais no ambiente alvo. KynCode não injeta os recursos no contexto por padrão nem sincroniza aprovações entre clones remotos.

## Skills incluídas

- `skills/kyncode/SKILL.md`: skill universal de descoberta da CLI (`kyn --version`, `kyn --help`), inicialização de sessão, fluxos antes/durante/depois, exemplos JSON (`examples.md`), catálogo de comandos (`reference.md`), permissões/aprovações humanas e detecção opcional do Project Explorer (`v0.12.0+`).
- `skills/kyncode-governance/SKILL.md`: política, contexto, checkpoint e qualidade.
- `skills/kyncode-design-review/SKILL.md`: consistência visual, acessibilidade, fluxos e separação de camadas com evidência real.

São documentos portáteis para revisão, **não** skills instaladas automaticamente. Para descoberta automática entre projetos locais em clientes compatíveis com `~/.agents/skills/`, o operador pode copiar explicitamente `skills/kyncode/` para `~/.agents/skills/kyncode/`. A aprovação ou cópia não concede permissões automáticas de execução nem torna regras de design obrigatórias: a política existente permanece a autoridade revisada.
