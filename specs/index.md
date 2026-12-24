---
okf_version: "0.2"
---

# Plans

* [First version plan](plan.md) - The plan for the suite's modern terminal for macOS and Windows: name, stack with reasons, the first version's features, what waits for later, languages, updates, packaging and the release steps.
* [Per-platform optimization plan](plan-per-platform.md) - Plan for making each Agni Forge build (macOS, Windows) its own app with its own version, tuned to its OS for look, input, performance, packaging, OS integrations and accessibility.
* [Next major version plan](plan-next-major.md) - Approved architecture for Automated Workflows, Intelligent Autocomplete, Project Folder Tree View, Command Blocks, and performance optimizations.
* [Progress](progress.md) - The app's checkpoint: current cycle, verified automated checks, and open items.

# Policies

* [Dependencies](dependencies.md) - The suite's minimum-dependency rule for this Rust and TypeScript app, and why each direct dependency is needed.
* [Constraints](constraints.md) - Privacy, network, shell-integration, benchmark, and dependency constraints.

# Specifications

* [Built-in self-test](self-test.md) - How the DEV build tests itself in its real window, its steps, what keeps it away from the person's own files and focus, and how production builds are proven to hold none of it.

# Reference

* [Settings file](settings-file.md) - Where settings.json lives, every setting with its default, and how the app reads a file that has mistakes.
* [Issues](issues.md) - The repository's issue ledger (prefix `FG`).

# Playbooks

* [Mac signing (D52)](mac-signing.md) - How the Mac builds are signed with one free self-signed certificate so privacy grants survive updates, the secrets, and the build A to build B test.
* [Releasing](release.md) - This app's release files, checks and steps within the suite's release cycle.
* [Log](log.md) - Dated log of changes to Agni Forge specifications.
