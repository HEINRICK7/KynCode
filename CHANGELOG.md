# KynCode — Changelog

## [0.2.0] - 2026-12-28

- Adiciona Memory Engine local e handoff explícito por workflow.
- Checkpoints imutáveis, escopo por clone/worktree, histórico e tratamento de divergências.
- Resume packet com orçamento, governança e evidências relatadas.
- E2E da CLI compilada entre dois Git worktrees.

## [0.1.0] - 2026-12-28

- Fundação KynCode: setup, context e doctor sem LLM; bridges não destrutivos.

---

Histórico upstream SophiaCode preservado abaixo (licença MIT).

# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-06-23

### Added
- Estrutura inicial do SophiaCode CLI com comandos flexíveis.
- Módulo de varredura rápida de diretórios (`scanner`) ignorando caminhos desnecessários.
- Módulo de análise estática local (`analyzer`) de tecnologias e imports de arquivos sem custo de API.
- Orquestrador de IA compatível com Google Gemini, OpenAI e provedores locais rodando no Ollama.
- Geração automatizada de pontes na raiz do projeto (`CLAUDE.md` e `AGENTS.md`) para redirecionamento.
- Suíte completa de testes automatizados com Vitest.
- Arquitetura de CI/CD rigorosa para testes e publicação automatizada via GitHub Actions.
