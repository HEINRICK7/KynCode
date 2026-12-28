# Knowledge Engine (v0.10.0) — Conhecimento governado

[Documentação](../README.md) · [Context Engine](context.md) · [Arquitetura](../architecture.md) · [Guia de continuidade](../../GUIA_PARA_AGENTE.md)

O Knowledge Engine v0.10.0 gerencia leitura, indexação, busca lexical determinística, propostas, revisão humana vinculada a digest, exportação sanitizada e integração seletiva opt-in ao Context Engine sobre um vault Markdown local compatível com Obsidian — sem exigir o aplicativo Obsidian instalado, plugins, rede, LLM ou embeddings.

> [!IMPORTANT]
> **Toda nota continua sendo dado não confiável sem autoridade sobre políticas (`authority: "none"`, `untrustedData: true`).** Escrever `status: accepted` manualmente no frontmatter não equivale a aprovação. Apenas recibos humanos imutáveis vinculados ao SHA-256 exato atual marcam uma nota como `approved`. Notas do vault nunca alteram `.kyncode/governance.md` nem autorizam comandos ou ferramentas.

## Comandos

```bash
kyn knowledge init --vault /caminho/absoluto/do/vault [--namespace slug] [--update] [--project <raiz>]
kyn knowledge index [--include-private] [--project <raiz>]
kyn knowledge search "<consulta>" [--type <tipo>] [--include-proposals] [--include-private] [--limit 10] [--max-chars 12000] [--project <raiz>]
kyn knowledge propose --input <arquivo.json|-> [--project <raiz>]
kyn knowledge review <caminho> --decision approve|reject|revoke --digest <sha256> --reviewer <humano> --note "<texto>" [--project <raiz>]
kyn knowledge export [--paths a.md,b.md] [--type <tipo>] [--max-chars 24000] [--project <raiz>]
kyn prepare --task "<tarefa>" [--include-knowledge] [--max-knowledge-results 3] [--max-tokens 4000] [--json]
```

- **`init`:** valida a raiz explícita do vault (fora de `.git`), cria apenas os diretórios ausentes em `<vault>/projetos/<namespace>/` (`decisoes`, `arquitetura`, `padroes`, `licoes`, `runbooks`, `referencias`, `propostas`) e grava a configuração privada em `<git-common-dir>/kyncode/knowledge/v1/config.json` (ou `$XDG_STATE_HOME` fora de Git). Nunca sobrescreve notas existentes e recusa trocar de vault sem `--update`.
- **`index`:** lê o corpus autorizado em memória, valida segurança e frontmatter, e retorna **somente metadados** (caminho, ID, título, tipo, `declaredStatus`, `reviewStatus`, `reviewReceiptId`, proveniência, SHA-256, bytes, passagens e listas `rejected`/`skipped`).
- **`search`:** reaproveita o motor lexical BM25 do [Context Engine](context.md) (`buildIndex` + `rankPassages`), devolvendo trechos determinísticos com linhas 1-based, SHA-256, `reviewStatus`, `reviewReceiptId`, termos correspondentes, cobertura, omissões e aviso de dado não confiável. Propostas não aprovadas (`unreviewed`, `rejected`, `stale`, `revoked`) e notas `visibility: private` ficam excluídas por padrão; propostas já aprovadas por revisão humana atual aparecem normalmente.
- **`propose`:** valida rascunho estruturado com proveniência obrigatória e tripwire de credenciais, impede duplicatas e grava atomicamente `propostas/<id>.md` (sempre `status: proposed`, criação exclusiva via `link()`, nunca sobrescreve) e registro imutável em `knowledge/v1/proposals/`.
- **`review`:** grava recibo imutável com `sequence` monotônico por caminho em `knowledge/v1/reviews/`, vinculado ao SHA-256 exato atual. Bloqueia autoaprovação por agentes (`agent:*`, `bot:*`, `ai:*`, `llm:*`, `assistant`, `codex`, `claude`, `opencode`, `orca`, `antigravity`, `gemini`, `gpt`, `copilot`, `cursor`) e impede que o revisor coincida com o autor da proposta. Editar a nota no Obsidian altera seu SHA-256 e invalida imediatamente a revisão para `stale`; `revoke` registra revogação definitiva até nova revisão. Em empates no mesmo milissegundo, `sequence` garante ordenação determinística.
- **`export`:** exporta apenas notas `visibility: project` com `reviewStatus: "approved"` atual; recusa notas privadas, não revisadas, `stale` ou revogadas, deduplica `--paths` repetidos e aplica `--max-chars` à resposta JSON formatada inteira (`budgetScope: "full-json-response"`).
- **`kyn prepare --include-knowledge`:** opt-in explícito (desativado por padrão). Anexa somente trechos aprovados e de visibilidade `project` dentro do orçamento `--max-tokens` sem deslocar políticas obrigatórias, tarefa, anexos explícitos ou passagens relevantes do repositório.

## Segurança e limites

- **Propriedade exclusiva de namespace:** `init` grava atomicamente `.kyncode-owner.json` (`projectId`, `namespace`, `claimedAt`) em `<vault>/projetos/<namespace>/` e impede que outro projeto reuse o mesmo namespace. `index`, `search`, `propose`, `review` e `export` recusam operar se o marcador estiver ausente, adulterado ou pertencer a outro projeto.
- **Notas privadas protegidas também no `index`:** por padrão, `index` omite caminho, título, ID, tags, proveniência e SHA-256 de notas `visibility: private` (exibindo apenas `omitted.private`); use `--include-private` explicitamente quando autorizado.
- Validação canônica de raiz e recusa de symlinks em todos os segmentos (arquivos e diretórios), além de `O_NOFOLLOW` na leitura via `readSafeFile`.
- Ignora diretórios ocultos (`.obsidian`, `.git`, `.trash`, `.env`), arquivos não-`.md` e diretórios de build/dependências.
- Bloqueia traversal, nomes sensíveis, binários/UTF-8 inválido e padrões comuns de credenciais (em corpo, rascunhos e tags via `shortText`, sem expor valores suspeitos na saída).
- Parser próprio e restrito de frontmatter (`schemaVersion: 1`): rejeita tags YAML (`!`), âncoras/aliases (`&`/`*`), merge (`<<:`), tabulações, chaves duplicadas e blocos não suportados.
- Isolamento estrito entre projetos: `projectId` no frontmatter diferente do escopo/namespace configurado é rejeitado como `foreign_project_note`.
- Limites globais: 200 notas, 64 KB por nota, 4 MB de corpus, 8 KB / 120 linhas de frontmatter, profundidade máxima 8, até 200 diretórios e 2.000 entradas visitadas, até 100 ocorrências reportadas em `rejected`/`skipped` (com contadores `*Total`/`*Omitted` em `scan`), consulta até 400 caracteres, até 20 resultados e orçamento `--max-chars` (200–64.000) aplicado à **resposta JSON formatada inteira**, incluindo metadados (`coverage.budgetScope: "full-json-response"`).
- **Fronteira de confiança:** os rótulos de revisor humano são registros locais auditáveis, não identidade criptográfica externa; quem tem acesso local ao filesystem pode alterar arquivos. Não faz upload nem chama APIs externas.

## Próxima fatia (ainda não implementada)

Aprendizado revisável entre projetos/agentes com detecção de erros recorrentes e recomendações baseadas em evidências (`v0.11.0`).
