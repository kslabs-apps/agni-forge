---
type: Policy
title: Constraints
description: Privacy, network, shell-integration, benchmark, and dependency constraints for Agni Forge.
tags: [constraints, privacy, policy]
---

# Constraints

Moved verbatim from `CLAUDE.md` (Spec 10 Part A) so zero rules are lost while keeping `AGENTS.md` under 4 KB.

- **Free:** no ads, no analytics, no crash reporting.
- **Network:** only app updates: when the user presses Check for updates, or at most once every 3 days after they turned the automatic check on (off by default; `specs/plan.md`, section 6). Nothing about terminal content ever leaves the computer.
- **Shell integration:** never edits the user's own startup files (`shared/src-tauri/src/integration.rs`).
- **Speed claims:** only from measurements in `docs/benchmarks.md`.
- **Dependencies:** `specs/dependencies.md` before adding any crate or package; every one listed with its licence in `docs/THIRD_PARTY.md`.
- **Original design:** The design, themes and icon are our own. Never copy code, icons, themes, layouts or assets from other terminals.
- **UI & Hindi terms:** Interface text is English and Hindi: every string is a key in `shared/src/locales/{en,hi}.json` or ks-utility's `common.*` catalogue, used with `t()` from `shared/src/lib/i18n.ts`; Rust sends message codes (`msg!`), never sentences. Hindi follows ks-utility's `specs/hindi-style.md` and its term list (`हिस्सा` for Pane, `बांटें` for Split).
