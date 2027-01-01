---
name: kyncode-design-review
description: Review an existing implementation against its project design system, user flows, accessibility and layer boundaries without inventing visual evidence.
---

# Design review

Use when the task is to audit a UI or implement a reviewed interaction. Inspect the actual product, its relevant screens, current design tokens, components and task flow before recommending changes.

- Establish the primary action and the information needed to act. Remove redundant explanatory copy and decorative components that do not help the user.
- Compare shared navigation, spacing, typography, colors, borders, cards, states, and interaction patterns across screens. Prefer the existing approved system to a new unrelated visual language.
- Verify loading, empty, error, success, disabled and responsive states; check keyboard navigation, focus visibility, labels and contrast using actual rendered evidence.
- Avoid duplicating business rules in components or binding UI directly to concrete storage or API SDKs. Keep state and cases of use independently testable.
- Validate the happy path and critical failure paths with real behavior tests or screenshots where available.
- Record each finding with source location or screenshot, user impact, expected behavior and verification method. Distinguish observed defects from hypotheses.
- Changes to design-system rules require explicit review; never treat a generated proposal, generic style preference or score as verified design compliance.

If rendering or an interactive environment is unavailable, state that limitation instead of claiming to have checked the live UI.

<!-- kyncode:adapter skill=kyncode-design-review target=kiro -->
## Native Agent Integration (Kiro)

- **Profile:** pass `--agent kiro` to `kyn prepare` and `kyn harness start`.
- **Native paths:** .kiro/steering/kyncode.md (inclusion: always) + AGENTS.md + .kiro/skills.
- **Discovery:** run `kyn --version`, `kyn --help`, and `kyn doctor --agents kiro` before editing.
- **Project Explorer:** treat `kyn arch scan` as a read-only proposal, register structural changes with `kyn arch propose`, update `.kyncode/arch.{graph,workflows}.json` from real code evidence via `kyn arch apply` / `kyn workflow apply`, and verify with `kyn arch verify && kyn workflow verify`.
- **Hooks & permissions:** Native Runtime hook gateway is not currently implemented for `kiro`; rely on cooperative contracts, quality gates, and host permissions while preserving `~/.kiro/hooks/orca-agent-status.json`. Never enable unrestricted/bypass permission flags or overwrite existing host hooks.
