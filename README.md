# Agni Forge

[हिन्दी गाइड (Hindi Guide)](README.hi.md)

Agni Forge is a fast, private, local-first terminal for macOS and Windows, part of [KS Labs](https://github.com/kslabs-apps). It combines GPU-rendered tabs and split panes with a virtualized Project Folder Tree, Quick File Preview, automated parameterized workflows, intelligent local autocomplete, and interactive command blocks. Completely free: no ads, no analytics, no crash reporting, no account, and no cloud.

## Platforms

- **macOS (Apple silicon, arm64):** macOS 13 or later.
- **Windows (x64) — Beta:** Windows 10 (1809) or later, and Windows 11 (labelled Beta until the owner completes hands-on verification on a Windows machine).

## Download and install

Download the latest release from [GitHub Releases](https://github.com/kslabs-apps/agni-forge/releases/latest).

### Verify the download (`SHA256SUMS`)

Before installing, check your downloaded file against `SHA256SUMS` from the same release:

- **macOS:**
  ```sh
  shasum -a 256 -c SHA256SUMS --ignore-missing
  ```
- **Windows (PowerShell):**
  ```powershell
  Get-FileHash .\ks-forge-*-windows-x64-setup.exe -Algorithm SHA256
  ```
  Compare the hash with the matching line in `SHA256SUMS`.

### macOS

1. Open `ks-forge-v…-macos-arm64.dmg` and drag **Agni Forge** into **Applications**.
2. Because macOS builds are currently unsigned, macOS Gatekeeper may warn on first launch ("Apple could not verify…"):
   - Open **System Settings › Privacy & Security**, scroll down, click **Open Anyway** next to Agni Forge, and confirm **Open**.
   - Alternatively, right-click **Agni Forge** in Applications, choose **Open**, and click **Open** in the dialog.

### Windows

1. Run `ks-forge-v…-windows-x64-setup.exe` (per-user installer; no administrator rights needed).
2. Because Windows builds are currently unsigned, Windows SmartScreen may show "Windows protected your PC":
   - Click **More info**, verify the file matches `SHA256SUMS`, and click **Run anyway**.
3. The installer adds **Open in Agni Forge** to File Explorer's right-click menu for folders and drives.

## First-time setup

- **Automatic shell profiles:** Agni Forge detects installed shells automatically (`zsh`, `bash`, `fish` on macOS; PowerShell 7, Windows PowerShell, Command Prompt, Git Bash, and WSL on Windows) and picks your default shell.
- **Non-invasive shell integration:** Shell integration is enabled by default so new tabs open in the current folder, prompt markers power command blocks, and autocomplete stays synced with your prompt. Agni Forge never edits your `~/.zshrc`, `~/.bashrc`, `config.fish`, or PowerShell profile.
- **Open a project folder:** Press `⌘B` (macOS) or `Ctrl+Shift+B` (Windows) to open the Project Folder Tree. By default it follows the active terminal's repository root; click the pin icon or the folder name to lock or switch projects.

## Using it

- **Tabs and split panes:** Open tabs (`⌘T` / `Ctrl+Shift+T`), split right or down (`⌘D` / `Alt+Shift+Plus`), zoom a pane, drag tabs to reorder, and broadcast typing to all panes in a tab (`⌥⌘B` / `Ctrl+Alt+B`). Reopen a closed tab with `⇧⌘T` / `Ctrl+Alt+T`.
- **Project Folder Tree & Quick Preview:** Toggle the sidebar (`⌘B` / `Ctrl+Shift+B`), filter files across huge repositories with `.gitignore`-aware fuzzy search (`⇧⌘O` / `Ctrl+Shift+O`), click a file (or press `Space`) for syntax-tinted Quick Preview (text up to 1 MB, images, and binary metadata + SHA-256), drag any file or folder into a terminal pane to insert its quoted path, or click the hover `cd` action on a folder.
- **Automated & Project Workflows:** Open the Workflows palette (`⇧⌘R` / `Ctrl+Shift+R`) to run saved and starter `{{param}}` templates with inline parameter inputs, live previews, and dynamic git branch suggestions. Agni Forge also auto-discovers project workflows from `package.json`, `Cargo.toml`, `Makefile`, `Justfile`, and `.ksforge/workflows.json` (repo-local workflows require your explicit trust confirmation before running).
- **Intelligent Autocomplete & Command Composer:** Type at your normal shell prompt to see translucent inline ghost suggestions (`→` accepts) and a cursor-anchored popup (`Ctrl+Space`; `Tab` stays native shell completion by default). Press `⌘I` / `Ctrl+Shift+I` for the multi-line Command Composer.
- **Command Blocks, Diagnostics & Multi-Pane Search:** Each command shows its exit status and duration with one-click Copy Output, Re-run, and Save as Workflow. `Cmd+Click` / `Ctrl+Click` compiler `file:line:col` paths to jump straight into Quick Preview at that line, jump between failed commands (`⇧⌘↑` / `⇧⌘↓`), or search across all open panes (`⇧⌘F` / `Ctrl+Alt+F`).
- **Command Palette & Workspaces:** Press `⇧⌘P` / `Ctrl+Shift+P` for every action, workflow, history entry, theme, profile, and saved workspace.

## Settings

Open **Settings** (`⌘,` / `Ctrl+,`) or edit `settings.json` directly (external edits reload automatically):

- **Language:** System default, English, or Hindi (applied immediately and remembered).
- **Appearance & Theme:** Follow system light/dark automatically or pick from 10 built-in themes, custom JSON themes, accent colour, font family/size/ligatures, cursor style, and optional background blur.
- **Updates:** Press **Check for updates** in Settings or in the macOS app menu, or let the app check by itself when you open it, at most once every 3 days (off until you turn it on). You see what is new and choose **Install** or **Not now**.
- **Productivity & Tree:** Sidebar side/width, follow active terminal, dotfiles visibility, `.gitignore` filtering, click-to-preview, autocomplete ghost/popup/`Tab` behaviour, command blocks, and starter/project workflows.
- **Keyboard:** Customize or clear any shortcut in the Keyboard section.

## Privacy

Agni Forge is 100% local-first:

- **Zero tracking:** No analytics, no telemetry, no crash reporting, and no ads.
- **Network:** The only network connection Agni Forge makes is for its own updates: it looks up the newest version on the KS Labs site when you press **Check for updates** (by itself only after you turn that on), and downloads an update from GitHub only when you click **Install**. Terminal output, command history, workflows, and files never leave your computer.
- **Local data locations:**
  - **macOS:** `~/Library/Application Support/com.ks.forge/` (`settings.json`, `workflows.json`, `workspaces.json`, `session.json`, `history.jsonl`).
  - **Windows:** `%APPDATA%\com.ks.forge\` (config) and `%LOCALAPPDATA%\com.ks.forge\` (session, history, shell integration scripts).
- **History guardrails:** Commands containing secret patterns (`TOKEN=`, `PASSWORD=`, `API_KEY=`, `Authorization:`, basic-auth URLs) and commands starting with a space are excluded from history. Any pane can be switched to Private mode, and history can be cleared in one click from Settings.

## Troubleshooting

- **macOS says the app cannot be opened / verified:** Open **System Settings › Privacy & Security** and click **Open Anyway** (see Download and install above).
- **Windows SmartScreen warning:** Click **More info › Run anyway** after verifying `SHA256SUMS`.
- **Ligatures or font not showing:** Ensure the font is installed on your system, check the font name in **Settings › Appearance**, and make sure **Font ligatures** is turned on.
- **Settings file syntax error:** Agni Forge keeps your last valid settings and shows a banner; click **Open settings file** to fix the JSON or **Save the fixed file** when prompted.
- **Shell integration conflicts with a custom prompt:** You can turn off shell integration per profile in **Settings › Profiles**.

## Uninstall

### macOS

1. Quit Agni Forge and drag **Agni Forge.app** from **Applications** to the Trash.
2. To remove saved settings, workflows, and history as well, delete:
   `~/Library/Application Support/com.ks.forge/`

### Windows

1. Open **Windows Settings › Apps › Installed apps**, select **Agni Forge**, and click **Uninstall** (this also removes File Explorer's "Open in Agni Forge" menu entry).
2. To remove saved settings, workflows, and history as well, delete:
   `%APPDATA%\com.ks.forge\` and `%LOCALAPPDATA%\com.ks.forge\`

---

## Developer details

See [CLAUDE.md](CLAUDE.md) for build and test commands, [specs/index.md](specs/index.md) for architecture and specifications, and [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md) for third-party licences.

MIT licence.
