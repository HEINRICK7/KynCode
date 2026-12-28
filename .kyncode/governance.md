# KynCode — Bíblia Técnica de Projetos

## Princípios obrigatórios
- Separe comportamento de negócio de UI, frameworks e infraestrutura.
- As dependências apontam para dentro: presentation/ e infrastructure/ → application/ → domain/.
- domain/: entidades, invariantes, value objects, políticas e erros de negócio; sem SDKs, UI, banco ou APIs.
- application/: casos de uso, orquestração, contratos (ports), entrada e saída.
- infrastructure/: repositories concretos, banco, integrações, cache e storage; APIs externas atrás de adapters.
- presentation/: controllers finos, páginas, ViewModels, hooks e componentes. A UI apresenta estado e recebe interação.

## SOLID com simplicidade
- SRP: uma responsabilidade clara; regra, persistência e renderização não ficam juntas.
- OCP: estenda comportamentos estáveis sem alterações constantes quando houver variação real.
- LSP: implementações de um contrato respeitam o comportamento esperado.
- ISP: mantenha contratos pequenos e específicos.
- DIP: casos de uso dependem de contratos, nunca de infraestrutura concreta.
- Crie abstrações somente quando protegem o domínio, desacoplam dependências, facilitam testes, representam conceitos reais ou reduzem custo de mudança. Não crie abstrações por aparência.

## Fluxo de implementação
1. Defina o comportamento, a regra e os critérios de aceitação.
2. RED: escreva o teste de comportamento.
3. GREEN: implemente somente o necessário.
4. REFACTOR: simplifique sem alterar o comportamento.
5. Integre infraestrutura, conecte a interface e valide o fluxo.
6. Priorize testes de regras, casos de uso, transições, cálculos, permissões, integrações críticas e E2E essenciais.
7. Antes de concluir, revise separação de camadas, dependências, responsabilidades e a utilidade de cada abstração. Registre evidências de testes e bloqueios.

A regra final: primeiro modele o comportamento; proteja o domínio; conecte os detalhes externos. Prefira soluções fáceis de entender, testar e evoluir.
