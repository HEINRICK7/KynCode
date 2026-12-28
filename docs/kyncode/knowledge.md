# Knowledge Engine (v0.10.1–v0.11.0) — Conhecimento governado e endurecido

[Documentação](../README.md) · [Context Engine](context.md) · [Arquitetura](../architecture.md) · [Segurança](../../SECURITY.md) · [Guia de continuidade](../../GUIA_PARA_AGENTE.md)

O Knowledge Engine v0.10.1 gerencia leitura, indexação, busca lexical determinística, propostas, autoridade de confiança para cadastro de revisores, revisão humana autenticada por Ed25519 com assinatura integral de metadados, proteção contra rollback/truncamento de cauda, exportação sanitizada e integração seletiva opt-in ao Context Engine sobre um vault Markdown local compatível com Obsidian — sem exigir o aplicativo Obsidian instalado, plugins, rede, LLM ou embeddings.

> [!IMPORTANT]
> **Toda nota continua sendo dado não confiável sem autoridade sobre políticas (`authority: "none"`, `untrustedData: true`).** Escrever `status: accepted` manualmente no frontmatter ou informar apenas um nome por CLI **não** comprova identidade nem aprovação. Apenas recibos humanos imutáveis autenticados por assinatura **Ed25519 destacada** de um revisor credenciado pela **autoridade de confiança**, cobrindo **todos os metadados** (`note`, `recordedAt`, `worktreeId`, `projectId`, `vaultId`, `path`, `noteId`, `contentDigest`, `decision`, `reviewer`, `reviewerPublicKey`, `sequence`, `previousReceiptId`), marcam uma nota como `approved`. Notas do vault nunca alteram `.kyncode/governance.md` nem autorizam comandos ou ferramentas.

## Comandos

```bash
kyn knowledge init --vault /caminho/absoluto/do/vault [--namespace slug] [--head-anchor <arquivo>] [--update] [--project <raiz>]
kyn knowledge authority init --public-key <autoridade-publica.pem> [--write-policy] [--project <raiz>]
kyn knowledge authority show [--project <raiz>]
kyn knowledge reviewer challenge --reviewer <humano> --public-key <chave-publica.pem> [--json] [--project <raiz>]
kyn knowledge reviewer add --reviewer <humano> --public-key <chave-publica.pem> --authority-signature <assinatura.bin> [--project <raiz>]
kyn knowledge reviewer list [--project <raiz>]
kyn knowledge index [--include-private] [--head-anchor <arquivo>] [--project <raiz>]
kyn knowledge search "<consulta>" [--type <tipo>] [--include-proposals] [--include-private] [--limit 10] [--max-chars 12000] [--head-anchor <arquivo>] [--project <raiz>]
kyn knowledge propose --input <arquivo.json|-> [--project <raiz>]
kyn knowledge recover-proposals [--dry-run] [--project <raiz>]
kyn knowledge review-challenge <caminho> --decision approve|reject|revoke --digest <sha256> --reviewer <humano> --note "<texto>" [--recorded-at <iso>] [--head-anchor <arquivo>] [--json] [--project <raiz>]
kyn knowledge review <caminho> --decision approve|reject|revoke --digest <sha256> --reviewer <humano> --note "<texto>" --recorded-at <iso> --signature <assinatura.bin> [--head-anchor <arquivo>] [--project <raiz>]
kyn knowledge head show [--head-anchor <arquivo>] [--project <raiz>]
kyn knowledge head challenge [--anchored-at <iso>] [--head-anchor <arquivo>] [--json] [--project <raiz>]
kyn knowledge head anchor --signature <assinatura.bin> --anchored-at <iso> --out <arquivo> [--pin] [--project <raiz>]
kyn knowledge head verify --anchor <arquivo> [--project <raiz>]
kyn knowledge export [--paths a.md,b.md] [--type <tipo>] [--max-chars 24000] [--head-anchor <arquivo>] [--project <raiz>]
kyn prepare --task "<tarefa>" [--include-knowledge] [--max-knowledge-results 3] [--max-tokens 4000] [--json]
```

- **`authority init | show`:** configura uma autoridade de confiança Ed25519 imutável em `knowledge/v1/authority.json` (opcionalmente fixada no Git em `.kyncode/knowledge-trust.json` via `--write-policy`). Se ambos existirem e divergirem, todas as verificações falham fechadas.
- **`reviewer challenge | add | list`:** nenhum revisor pode ser cadastrado apenas com a própria chave. O cadastro exige assinatura Ed25519 destacada da autoridade sobre `kyncode:knowledge-reviewer-enrollment:v1` (`projectId`, `authorityPublicKey`, `reviewer`, `publicKey`). Chaves privadas são recusadas e devem ficar fora do ambiente dos agentes.
- **`review-challenge` e `review`:** usam domínio `kyncode:knowledge-review-signature:v2`, cobrindo integralmente **justificativa (`note`), `recordedAt` (monotônico), `worktreeId`**, `projectId`, `vaultId`, `path`, `noteId`, `contentDigest`, `decision`, `reviewer`, `reviewerPublicKey`, `sequence` e `previousReceiptId`. Adulterar qualquer campo invalida a assinatura e falha fechado.
- **`head show | challenge | anchor | verify` (proteção contra rollback e truncamento de cauda):** além da verificação da cadeia contígua `1..k`, cada revisão atualiza `knowledge/v2/heads/` (high-water local) e `.kyncode-chain-head.json` (espelho no vault). Para resistir à limpeza simultânea de ambos, a autoridade pode assinar uma âncora externa (`kyncode:knowledge-head-anchor:v1`) armazenada fora do clone/vault e fixada via `--pin` ou verificada via `--head-anchor`.
- **Migração `v0.10.0` → `v0.10.1`:** revisores, recibos e high-waters `v0.10.1` usam `schemaVersion: 2` sob `knowledge/v2/{reviewers,reviews,heads}`. Os registros legados `knowledge/v1/{reviewers,reviews}` permanecem preservados intactos em disco (somente leitura) e **nunca** são considerados válidos ou confiáveis automaticamente (`showAuthority().legacyV1.autoTrusted === false`). É necessário inicializar a autoridade de confiança, recadastrar revisores com assinatura da autoridade e reaprovar notas em `v2`.
- **`init`, `index`, `search`, `propose`, `recover-proposals`, `export`, `kyn prepare --include-knowledge`:** mantêm todos os guardrails de propriedade exclusiva de namespace (`.kyncode-owner.json` com `vaultId`), privacidade no `index`, limites globais de varredura, orçamento JSON integral (`budgetScope: "full-json-response"`), rollback/recuperação segura de órfãs e não-deslocamento de políticas/passagens do repositório.
- **Digests numéricos no frontmatter (`v0.11.0`):** strings formadas apenas por dígitos em campos de metadados e `provenance` (ex.: digest SHA-256 composto só de `0-9`, `id: 00123`, `ref` numérico) são preservadas literalmente como strings via `parseStringScalar`, enquanto `schemaVersion` continua validado como inteiro.
- **Consistência de snapshot único (`v0.11.0`):** o Intelligence Engine lê o corpus e valida os recibos em um único snapshot (`KnowledgeService.snapshotForIntelligence()`), garantindo `sha256Text(content) === note.sha256 === receipt.contentDigest`.

## Limites de segurança do ambiente local

- **Custódia das chaves privadas:** KynCode nunca recebe nem armazena chaves privadas Ed25519; a chave da autoridade e as chaves dos revisores devem permanecer em ambiente externo inacessível aos agentes.
- **Atacante local com escrita irrestrita:** o high-water local (`knowledge/v2/heads/`) detecta truncamento acidental ou remoção apenas em `reviews/`, e o espelho `.kyncode-chain-head.json` detecta limpeza de `heads/`. Porém, um atacante com escrita simultânea no clone, no vault e no arquivo de âncora poderia reescrever todos os artefatos locais; por isso a proteção forte contra rollback exige manter a âncora externa em mídia/repositório read-only ou fora do host (`--head-anchor`).
- **Não é sandbox de SO:** KynCode não isola processos do agente, não substitui permissões do sistema operacional, não sincroniza entre máquinas nem chama APIs externas.

## Auditoria e inteligência acumulativa (`v0.11.0`)

A auditoria não mutativa (`kyn knowledge audit`) e a integração acumulativa com Quality, Harness, Agent Control e Learning estão documentadas em [Intelligence Engine](intelligence.md).
