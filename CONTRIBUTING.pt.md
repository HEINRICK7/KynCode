# Contribuindo com o KynCode

[English](CONTRIBUTING.md) · [Arquitetura](docs/architecture.md) · [Roadmap](docs/kyncode/roadmap.md)

Contribuições que melhorem a continuidade, o comportamento observável, a verificação reproduzível e a simplicidade são bem-vindas. Comece por um problema reproduzível ou critério de aceitação concreto.

## Ambiente de desenvolvimento

Faça fork ou clone do projeto, instale Git e Node.js 24 e execute:

```bash
npm ci
npm run build
npm run verify
```

Use `npm run test` para testes em modo watch. `npm run verify` verifica formatação, lint, tipos, testes unitários, build e cinco cenários de integração da CLI.

## Arquitetura e testes

- Modele comportamento e invariantes no domínio, sem framework, persistência ou interface.
- Mantenha casos de uso focados; use contratos pequenos quando protegem uma fronteira real.
- Filesystem, Git, processos e SDKs ficam na infraestrutura; a apresentação deve ser fina.
- Use RED → GREEN → REFACTOR para mudanças de comportamento. Teste estados, regras, transições e resultados observáveis.
- Preserve contratos legados do SophiaCode até uma migração explícita e testada.
- Adicione testes de integração ao modificar identidade de worktree, persistência, execução de processos ou adapters externos.
- Não coloque credenciais, conversas de agentes ou dados privados em código, testes e fixtures.

A [política do projeto](.kyncode/governance.md) e o [AGENTS.md](AGENTS.md) aplicam-se a humanos e agentes. Prefira mudanças pequenas e verificáveis.

## Pull requests

1. Crie uma branch focada, por exemplo `fix/context-budget`.
2. Escreva o teste que falha quando aplicável, implemente o mínimo e refatore.
3. Execute `npm run verify`; registre checks que não puderam ser executados.
4. Atualize a documentação e o changelog quando o comportamento público mudar.
5. Envie um PR descrevendo motivação, comportamento, evidência e limitações.

Use commits claros, como `fix(memory): reject ambiguous workflow heads` ou `docs: clarify Orca integration limits`.

Reporte vulnerabilidades seguindo [SECURITY.md](SECURITY.md), sem publicar detalhes sensíveis em issues. Leia também [as diretrizes da comunidade](CODE_OF_CONDUCT.md).
