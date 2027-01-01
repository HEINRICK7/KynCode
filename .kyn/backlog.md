# KynCode — Backlog P2 (Pós-Auditoria v0.14.0)

Itens classificados como **P2** (fora do escopo da `v0.14.0` — registrados sem implementação conforme a regra anti-gold-plating do Protocolo de Auto-Aperfeiçoamento Pós-Feature).

1. **Transporte HTTP/SSE opcional para MCP (`kyn mcp serve --transport http`):** permitir clientes remotos/desktop que não usam stdio local (exige autenticação por token e bind estrito em loopback).
2. **Leitura/escrita nativa no Keyring do SO (`secret-tool` / `security`):** hoje `kyn signer` detecta esses CLIs e opera nativamente com `ssh-agent` / `ssh-keygen -Y` e fallback PEM; integração de armazenamento direto de metadados/passphrases fica para evolução dedicada.
3. **Pacote opcional companheiro `web-tree-sitter`:** adicionar plugin AST completo usando a interface `registerLanguageImportParser` já exposta em `src/domain/arch-guard/multilang-parser.ts`, sem forçar dependência nativa/WASM no pacote principal.
4. **Skill/comando permanente `kyncode-post-feature-audit`:** transformar o Protocolo de Auto-Aperfeiçoamento Pós-Feature (5 dimensões, P0/P1/P2, máx. 2 ciclos) em skill reutilizável oficial no catálogo `skills/`.
5. **Workflow automatizado de publicação no npm Registry (Trusted Publishing / OIDC):** após validar o uso cotidiano de `npm pack` e projetos reais (`NaConta`, `Plantoo`, `Visada Insights`), publicar releases tagueadas automaticamente no npm.
