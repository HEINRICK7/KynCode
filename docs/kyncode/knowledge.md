# Knowledge Engine (v0.9.0) — MVP somente leitura

[Documentação](../README.md) · [Context Engine](context.md) · [Arquitetura](../architecture.md) · [Guia de continuidade](../../GUIA_PARA_AGENTE.md)

O Knowledge Engine v0.9.0 oferece configuração, validação, indexação e busca lexical **somente leitura** sobre um vault Markdown local compatível com Obsidian — sem exigir o aplicativo Obsidian instalado, plugins, rede, LLM ou embeddings.

> [!IMPORTANT]
> Nesta versão (MVP somente leitura), **toda nota é tratada como dado não revisado (`reviewStatus: "unreviewed"`) e sem autoridade (`authority: "none"`)**. Escrever `status: accepted` manualmente no frontmatter não equivale a recibo de aprovação. Notas do vault nunca alteram `.kyncode/governance.md` nem autorizam ações.

## Comandos

```bash
kyn knowledge init --vault /caminho/absoluto/do/vault [--namespace slug] [--update] [--project <raiz>]
kyn knowledge index [--include-private] [--project <raiz>]
kyn knowledge search "<consulta>" [--type <tipo>] [--include-proposals] [--include-private] [--limit 10] [--max-chars 12000] [--project <raiz>]
```

- **`init`:** valida a raiz explícita do vault (fora de `.git`), cria apenas os diretórios ausentes em `<vault>/projetos/<namespace>/` (`decisoes`, `arquitetura`, `padroes`, `licoes`, `runbooks`, `referencias`, `propostas`) e grava a configuração privada em `<git-common-dir>/kyncode/knowledge/v1/config.json` (ou `$XDG_STATE_HOME` fora de Git). Nunca sobrescreve notas existentes e recusa trocar de vault sem `--update`.
- **`index`:** lê o corpus autorizado em memória, valida segurança e frontmatter, e retorna **somente metadados** (caminho, ID, título, tipo, `declaredStatus`, `reviewStatus`, proveniência, SHA-256, bytes, passagens e listas `rejected`/`skipped`).
- **`search`:** reaproveita o motor lexical BM25 do [Context Engine](context.md) (`buildIndex` + `rankPassages`), devolvendo trechos determinísticos com linhas 1-based, SHA-256, termos correspondentes, cobertura, omissões e aviso de dado não confiável. Propostas (`propostas/`, `type: proposal`, `status: proposed`) e notas `visibility: private` ficam excluídas por padrão.

## Segurança e limites

- **Propriedade exclusiva de namespace:** `init` grava atomicamente `.kyncode-owner.json` (`projectId`, `namespace`, `claimedAt`) em `<vault>/projetos/<namespace>/` e impede que outro projeto reuse o mesmo namespace. `index` e `search` recusam operar se o marcador estiver ausente, adulterado ou pertencer a outro projeto.
- **Notas privadas protegidas também no `index`:** por padrão, `index` omite caminho, título, ID, tags, proveniência e SHA-256 de notas `visibility: private` (exibindo apenas `omitted.private`); use `--include-private` explicitamente quando autorizado.
- Validação canônica de raiz e recusa de symlinks em todos os segmentos (arquivos e diretórios), além de `O_NOFOLLOW` na leitura via `readSafeFile`.
- Ignora diretórios ocultos (`.obsidian`, `.git`, `.trash`, `.env`), arquivos não-`.md` e diretórios de build/dependências.
- Bloqueia traversal, nomes sensíveis, binários/UTF-8 inválido e padrões comuns de credenciais (sem expor valores suspeitos na saída).
- Parser próprio e restrito de frontmatter (`schemaVersion: 1`): rejeita tags YAML (`!`), âncoras/aliases (`&`/`*`), merge (`<<:`), tabulações, chaves duplicadas e blocos não suportados.
- Isolamento estrito entre projetos: `projectId` no frontmatter diferente do escopo/namespace configurado é rejeitado como `foreign_project_note`.
- Limites globais: 200 notas, 64 KB por nota, 4 MB de corpus, 8 KB / 120 linhas de frontmatter, profundidade máxima 8, até 200 diretórios e 2.000 entradas visitadas, até 100 ocorrências reportadas em `rejected`/`skipped` (com contadores `*Total`/`*Omitted` em `scan`), consulta até 400 caracteres, até 20 resultados e orçamento `--max-chars` (200–64.000) aplicado à **resposta JSON formatada inteira**, incluindo metadados (`coverage.budgetScope: "full-json-response"`).
- Não altera notas, não faz upload, não chama APIs externas e não injeta conteúdo automaticamente no `kyn prepare`.

## Próxima fatia (ainda não implementada)

Propostas (`kyn knowledge propose`), revisão imutável vinculada a digest (`kyn knowledge review`), exportação sanitizada (`kyn knowledge export`) e integração seletiva opt-in ao Context Engine.
