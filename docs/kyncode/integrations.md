# Integrações oficiais de agentes — Codex, Claude Code, Kiro e Antigravity

O KynCode mantém uma **fonte central única de skills reutilizáveis** em `skills/` (`kyncode`, `kyncode-governance`, `kyncode-explorer`, `kyncode-design-review`) e distribui versões adaptadas de forma não destrutiva para os diretórios nativos de cada agente oficial.

## Matriz de agentes oficiais

| Agente | Perfil (`--agent`) | Bridges de projeto | Skills no projeto | Skills do usuário | Hooks preservados (somente leitura) | Runtime gateway |
| --- | --- | --- | --- | --- | --- | --- |
| Codex | `codex` | `AGENTS.md` | `.codex/skills/` | `~/.codex/skills/` e `~/.agents/skills/` | `~/.codex/hooks.json` | Suportado (opt-in) |
| Claude Code | `claude` | `CLAUDE.md` | `.claude/skills/` | `~/.claude/skills/` | `~/.claude/settings.json` | Suportado (opt-in) |
| Kiro | `kiro` | `.kiro/steering/kyncode.md` (`inclusion: always`) e `AGENTS.md` | `.kiro/skills/` | `~/.kiro/skills/` | `~/.kiro/hooks/orca-agent-status.json` | Não suportado (contratos cooperativos) |
| Antigravity | `antigravity` | `GEMINI.md` e `AGENTS.md` | `.agents/skills/` | `~/.gemini/config/skills/` e `~/.agents/skills/` | `~/.gemini/config/hooks.json` | Não suportado (contratos cooperativos) |

Perfis adicionais preservados por compatibilidade: `generic`, `opencode`, `orca`.

## Comandos

```bash
# Configura política, bridges e skills adaptadas do projeto (padrão: todos os 4 agentes, --scope project)
kyn setup [--agents all|codex,claude,kiro,antigravity] [--scope project|user|all] [--no-skills] [--adopt-skills]

# Valida política, bridges, skills sincronizadas, presença de CLI e preservação de hooks
kyn doctor [--agents all|codex,claude,kiro,antigravity] [--scope project|user|all] [--skip-cli]
```

## Garantias de segurança e preservação

1. **Preservação de instruções e frontmatter:** em `AGENTS.md`, `CLAUDE.md` e `GEMINI.md`, apenas o bloco `<!-- kyncode:begin --> ... <!-- kyncode:end -->` é sincronizado. Em `.kiro/steering/kyncode.md`, um arquivo novo recebe `inclusion: always`; se já existir, todo texto e frontmatter fora dos marcadores é preservado.
2. **Manifesto gerenciado (`.kyncode-skill.json`):** cada skill instalada carrega hashes SHA-256 e versão do KynCode. Se uma skill já existir sem manifesto (`unmanaged_conflict`), ela não é sobrescrita sem `--adopt-skills`. Se um arquivo gerenciado foi editado localmente (`modified_locally`), ele é preservado com aviso.
3. **Sem alteração de hooks ou permissões:** `kyn setup` nunca modifica `~/.codex/hooks.json`, `~/.claude/settings.json`, `~/.kiro/hooks/orca-agent-status.json` ou `~/.gemini/config/hooks.json`, e nunca habilita flags de bypass/permissão irrestrita. `kyn doctor` usa apenas `lstat` nesses arquivos (`modifiedByKyncode: false`).
4. **Proteção contra symlinks:** bridges e diretórios/arquivos de skills verificam cada segmento via `lstat` e contenção via `realpath`; symlinks são recusados antes de qualquer gravação.
5. **Escopo de escrita em contratos:** `decide()` bloqueia escrita em `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.kyncode/**`, `.claude/**`, `.codex/**`, `.kiro/**`, `.agents/**`, `.agent/**`, `.gemini/**` e `.github/workflows/**`.
6. **Anti-autoaprovação:** `kiro` e `antigravity` são bloqueados como nomes de revisor humano em Knowledge Engine e Learning Engine.

## Limites honestos

- `kyn setup` e `kyn doctor` verificam arquivos, skills e presença de binários no `PATH`; **não garantem** autenticação nem execução de sessão real do agente.
- A compatibilidade real de sessão precisa ser validada em cada CLI instalada no host. Quando um binário está ausente ou não autenticado (ex.: `claude` ausente ou `kiro-cli` sem login), `kyn doctor` reporta a limitação explicitamente.
- Hooks de `Native Runtime` continuam opt-in apenas para `claude` e `codex`; Kiro e Antigravity operam com contratos cooperativos, gates de qualidade e permissões nativas manuais do host.
