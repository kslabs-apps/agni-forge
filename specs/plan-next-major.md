---
type: Plan
title: Next major version plan (Workflows, Autocomplete, Folder Tree, Command Blocks)
description: Approved plan and architecture for KS Forge's major productivity upgrade across macOS and Windows with zero cloud, zero new npm packages, and owner-approved Rust crates (notify, ignore).
tags: [plan, workflows, autocomplete, folder-tree, command-blocks, performance]
status: approved by the owner on 2026-12-13 (D41; D1-D6)
---

# Next major version plan

KS Forge adds four local-first productivity pillars while keeping its minimal Rust + Tauri 2 + React + xterm.js footprint (zero new npm packages, two owner-approved Rust crates `notify` and `ignore` per D2, zero cloud or analytics):

1. **Automated Workflows:** Saved parameterized command templates (`{{param}}`) in `workflows.json` with cross-platform OS/shell variants, multi-step split-pane workflows, starter workflows, auto-discovered project workflows (`package.json`, `Cargo.toml`, `Makefile`, `Justfile`, `.ksforge/workflows.json` with per-repo trust confirmation), unified Command Palette with inline parameter runner, and 1-click History-to-Workflow auto-parameterization.
2. **Intelligent Autocomplete:** Shell Integration v2 (`OSC 133;B` input anchor + `OSC 633;E` command capture, still never editing user startup files), cursor-aligned translucent inline ghost suggestions, floating completion popup, Unix `ECHO` password-prompt safety guard, local frecency `history.jsonl` with secret redaction & optional Day-1 shell history import, curated CLI specs, dynamic git/script/SSH context, fast Rust path completion, and an optional multi-line Command Composer.
3. **Project Folder Tree View & Quick Preview:** Collapsible, resizable, responsive sidebar (`FileSidebar.tsx`, `FileTree.tsx`) with lazy single-level directory loading (`fs_tree.rs`), `O(viewport)` flat-row virtualization (`virtualTree.ts`), debounced OS watching (`fs_watch.rs` via `notify`), Git status badges & parent-folder propagation (`git_status.rs`), cancellable streaming `ignore`-based fuzzy file search (`fs_search.rs`), quick `cd`/New Tab/Split/CRUD/drag-to-terminal, and lazy-loaded Quick File Preview (`FilePreview.tsx`) with lightweight syntax tinting, line jump, and 1 MB text cap.
4. **Power-User Differentiators & Performance Core:** Interactive Command Block bar (exit code, duration, Copy Output, Re-run, Save as Workflow), clickable `file:line:col` diagnostics & Next/Prev Error Jump, multi-pane search, named workspaces, Broadcast Input, Undo Close Tab, `OSC 9;4` progress bars, LRU **WebGL Context Pooling** (`webglPool.ts`), PTY burst micro-batching (`pty.rs`), focus-aware file watching (`watched_file.rs`), and lazy code-split overlays.
