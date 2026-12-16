// Compact zero-cloud CLI completion specs for the most common macOS & Windows developer tools.

export type ArgHint = "file" | "dir" | "branch" | "tag" | "remote" | "changedFile" | "npmScript" | "makeTarget" | "sshHost" | "none";

export interface FlagSpec {
  name: string;
  alias?: string;
  desc: string;
  arg?: ArgHint;
}

export interface SubcommandSpec {
  name: string;
  desc: string;
  flags?: FlagSpec[];
  arg?: ArgHint;
}

export interface CommandSpec {
  name: string;
  desc: string;
  subcommands?: SubcommandSpec[];
  flags?: FlagSpec[];
  arg?: ArgHint;
}

export const CLI_SPECS: Record<string, CommandSpec> = {
  git: {
    name: "git",
    desc: "Distributed version control",
    flags: [
      { name: "--version", desc: "Show git version" },
      { name: "-C", desc: "Run as if started in folder", arg: "dir" },
    ],
    subcommands: [
      { name: "status", desc: "Show working tree status", flags: [{ name: "--short", alias: "-s", desc: "Short format" }, { name: "--branch", alias: "-b", desc: "Show branch info" }] },
      { name: "switch", desc: "Switch branches", arg: "branch", flags: [{ name: "-c", desc: "Create and switch to branch" }, { name: "-C", desc: "Force create/reset branch" }] },
      { name: "checkout", desc: "Switch branches or restore files", arg: "branch", flags: [{ name: "-b", desc: "Create new branch" }, { name: "--", desc: "Restore file", arg: "changedFile" }] },
      { name: "branch", desc: "List, create, or delete branches", arg: "branch", flags: [{ name: "--all", alias: "-a", desc: "Local and remote branches" }, { name: "-d", desc: "Delete merged branch", arg: "branch" }, { name: "-D", desc: "Force delete branch", arg: "branch" }] },
      { name: "add", desc: "Stage file contents", arg: "changedFile", flags: [{ name: "--all", alias: "-A", desc: "Stage all changes" }, { name: "--patch", alias: "-p", desc: "Interactive hunk staging" }] },
      { name: "commit", desc: "Record changes to repository", flags: [{ name: "-m", desc: "Commit message" }, { name: "--amend", desc: "Amend previous commit" }, { name: "--no-edit", desc: "Keep commit message" }, { name: "-a", desc: "Stage modified/deleted files" }] },
      { name: "diff", desc: "Show changes", arg: "changedFile", flags: [{ name: "--staged", desc: "Show staged diff" }, { name: "--stat", desc: "Show diffstat summary" }, { name: "--name-only", desc: "Show only changed file names" }] },
      { name: "log", desc: "Show commit logs", flags: [{ name: "--oneline", desc: "One line per commit" }, { name: "--graph", desc: "Draw branch graph" }, { name: "--decorate", desc: "Show refs" }, { name: "-n", desc: "Limit commit count" }] },
      { name: "pull", desc: "Fetch and integrate remote changes", arg: "remote", flags: [{ name: "--rebase", desc: "Rebase instead of merge" }, { name: "--ff-only", desc: "Only fast-forward" }] },
      { name: "push", desc: "Update remote refs", arg: "remote", flags: [{ name: "-u", alias: "--set-upstream", desc: "Set upstream tracking" }, { name: "--force-with-lease", desc: "Safer force push" }, { name: "--tags", desc: "Push all tags" }] },
      { name: "fetch", desc: "Download remote objects and refs", arg: "remote", flags: [{ name: "--all", desc: "Fetch all remotes" }, { name: "--prune", alias: "-p", desc: "Prune deleted remote branches" }] },
      { name: "merge", desc: "Join two development histories", arg: "branch", flags: [{ name: "--no-ff", desc: "Always create merge commit" }, { name: "--squash", desc: "Squash commits" }, { name: "--abort", desc: "Abort conflicted merge" }] },
      { name: "rebase", desc: "Reapply commits on another base", arg: "branch", flags: [{ name: "-i", alias: "--interactive", desc: "Interactive rebase" }, { name: "--continue", desc: "Continue after resolving" }, { name: "--abort", desc: "Abort rebase" }] },
      { name: "restore", desc: "Restore working tree files", arg: "changedFile", flags: [{ name: "--staged", desc: "Unstage files" }] },
      { name: "stash", desc: "Stash uncommitted changes", flags: [{ name: "push", desc: "Save stash" }, { name: "pop", desc: "Apply and drop top stash" }, { name: "list", desc: "List stashes" }, { name: "drop", desc: "Remove a stash" }] },
      { name: "reset", desc: "Reset current HEAD", flags: [{ name: "--soft", desc: "Keep index and working tree" }, { name: "--mixed", desc: "Reset index only" }, { name: "--hard", desc: "Reset index and working tree" }] },
      { name: "tag", desc: "Create, list, or verify tags", arg: "tag", flags: [{ name: "-a", desc: "Annotated tag" }, { name: "-m", desc: "Tag message" }, { name: "-l", desc: "List tags" }] },
      { name: "worktree", desc: "Manage linked worktrees", flags: [{ name: "list", desc: "List worktrees" }, { name: "add", desc: "Add worktree" }, { name: "remove", desc: "Remove worktree" }] },
      { name: "clone", desc: "Clone a repository", flags: [{ name: "--depth", desc: "Shallow clone depth" }, { name: "--branch", alias: "-b", desc: "Checkout branch" }] },
    ],
  },
  cargo: {
    name: "cargo",
    desc: "Rust package manager",
    subcommands: [
      { name: "build", desc: "Compile the current package", flags: [{ name: "--release", desc: "Optimized release build" }, { name: "--all-targets", desc: "Build all targets" }, { name: "--offline", desc: "Run without network" }, { name: "-p", alias: "--package", desc: "Specific workspace package" }] },
      { name: "run", desc: "Run a binary or example", flags: [{ name: "--release", desc: "Run optimized build" }, { name: "--bin", desc: "Run named binary" }, { name: "--example", desc: "Run named example" }] },
      { name: "test", desc: "Execute unit and integration tests", flags: [{ name: "--release", desc: "Test release build" }, { name: "--offline", desc: "Run without network" }, { name: "--nocapture", desc: "Show stdout from tests" }, { name: "--workspace", desc: "Test all workspace members" }] },
      { name: "check", desc: "Analyze package for errors", flags: [{ name: "--all-targets", desc: "Check all targets" }, { name: "--workspace", desc: "Check whole workspace" }] },
      { name: "clippy", desc: "Run Clippy lints", flags: [{ name: "--all-targets", desc: "Lint all targets" }, { name: "--fix", desc: "Auto-apply suggestions" }] },
      { name: "fmt", desc: "Format Rust code", flags: [{ name: "--check", desc: "Check formatting only" }] },
      { name: "add", desc: "Add dependency to Cargo.toml", flags: [{ name: "--dev", desc: "Add as dev-dependency" }, { name: "--features", alias: "-F", desc: "Enable crate features" }] },
      { name: "update", desc: "Update dependencies in Cargo.lock", flags: [{ name: "--dry-run", desc: "Preview updates" }] },
      { name: "clean", desc: "Remove target directory" },
      { name: "tree", desc: "Display dependency graph", flags: [{ name: "--duplicates", alias: "-d", desc: "Show duplicate crates" }] },
    ],
  },
  npm: {
    name: "npm",
    desc: "Node package manager",
    subcommands: [
      { name: "run", desc: "Run a script from package.json", arg: "npmScript" },
      { name: "install", desc: "Install dependencies", flags: [{ name: "--save-dev", alias: "-D", desc: "Save as devDependency" }, { name: "--global", alias: "-g", desc: "Install globally" }] },
      { name: "test", desc: "Run package test script" },
      { name: "ci", desc: "Clean install from lockfile" },
      { name: "outdated", desc: "Check for outdated packages" },
      { name: "audit", desc: "Run security audit", flags: [{ name: "--fix", desc: "Auto-fix vulnerabilities" }] },
      { name: "uninstall", desc: "Remove a package" },
    ],
  },
  pnpm: {
    name: "pnpm",
    desc: "Fast Node package manager",
    subcommands: [
      { name: "run", desc: "Run a package.json script", arg: "npmScript" },
      { name: "install", desc: "Install dependencies", flags: [{ name: "--frozen-lockfile", desc: "Fail if lockfile outdated" }] },
      { name: "add", desc: "Add a package", flags: [{ name: "-D", desc: "Add devDependency" }] },
      { name: "test", desc: "Run tests" },
      { name: "dev", desc: "Run dev script" },
      { name: "build", desc: "Run build script" },
    ],
  },
  yarn: {
    name: "yarn",
    desc: "Yarn package manager",
    arg: "npmScript",
    subcommands: [
      { name: "add", desc: "Add package", flags: [{ name: "-D", desc: "Dev dependency" }] },
      { name: "install", desc: "Install dependencies" },
      { name: "test", desc: "Run tests" },
      { name: "build", desc: "Run build" },
    ],
  },
  docker: {
    name: "docker",
    desc: "Container runtime",
    subcommands: [
      { name: "ps", desc: "List containers", flags: [{ name: "-a", alias: "--all", desc: "Show all containers" }] },
      { name: "images", desc: "List images" },
      { name: "logs", desc: "Fetch container logs", flags: [{ name: "-f", alias: "--follow", desc: "Follow log output" }, { name: "--tail", desc: "Lines from end" }] },
      { name: "exec", desc: "Run command in container", flags: [{ name: "-it", desc: "Interactive TTY" }] },
      { name: "build", desc: "Build image from Dockerfile", arg: "dir", flags: [{ name: "-t", alias: "--tag", desc: "Image name:tag" }, { name: "--no-cache", desc: "Disable build cache" }] },
      { name: "compose", desc: "Docker Compose", flags: [{ name: "up", desc: "Start services" }, { name: "down", desc: "Stop and remove services" }, { name: "logs", desc: "View service logs" }, { name: "-d", desc: "Detached mode" }] },
      { name: "stop", desc: "Stop running container" },
      { name: "rm", desc: "Remove container", flags: [{ name: "-f", desc: "Force remove" }] },
      { name: "system", desc: "Manage Docker", flags: [{ name: "prune", desc: "Remove unused data" }] },
    ],
  },
  kubectl: {
    name: "kubectl",
    desc: "Kubernetes CLI",
    subcommands: [
      { name: "get", desc: "Display resources", flags: [{ name: "-n", alias: "--namespace", desc: "Namespace" }, { name: "-A", alias: "--all-namespaces", desc: "All namespaces" }, { name: "-o", desc: "Output format (yaml/json/wide)" }] },
      { name: "describe", desc: "Show resource details", flags: [{ name: "-n", desc: "Namespace" }] },
      { name: "logs", desc: "Print pod logs", flags: [{ name: "-f", desc: "Follow logs" }, { name: "--previous", desc: "Previous container logs" }] },
      { name: "apply", desc: "Apply manifest", flags: [{ name: "-f", desc: "Manifest file", arg: "file" }] },
      { name: "delete", desc: "Delete resources", flags: [{ name: "-f", desc: "Manifest file", arg: "file" }] },
      { name: "exec", desc: "Execute in container", flags: [{ name: "-it", desc: "Interactive TTY" }] },
      { name: "config", desc: "Modify kubeconfig", flags: [{ name: "get-contexts", desc: "List contexts" }, { name: "use-context", desc: "Switch context" }] },
    ],
  },
  gh: {
    name: "gh",
    desc: "GitHub CLI",
    subcommands: [
      { name: "pr", desc: "Manage pull requests", flags: [{ name: "list", desc: "List PRs" }, { name: "create", desc: "Create PR" }, { name: "view", desc: "View PR" }, { name: "checks", desc: "PR CI checks" }, { name: "merge", desc: "Merge PR" }] },
      { name: "issue", desc: "Manage issues", flags: [{ name: "list", desc: "List issues" }, { name: "create", desc: "Create issue" }, { name: "view", desc: "View issue" }] },
      { name: "run", desc: "Workflow runs", flags: [{ name: "list", desc: "List runs" }, { name: "watch", desc: "Watch run live" }, { name: "view", desc: "View run log" }] },
      { name: "release", desc: "Manage releases", flags: [{ name: "list", desc: "List releases" }, { name: "view", desc: "View release" }] },
    ],
  },
  cd: { name: "cd", desc: "Change working directory", arg: "dir" },
  ls: { name: "ls", desc: "List directory contents", arg: "dir", flags: [{ name: "-la", desc: "Long list including hidden" }, { name: "-lh", desc: "Human-readable sizes" }, { name: "-lt", desc: "Sort by modified time" }] },
  cat: { name: "cat", desc: "Print file contents", arg: "file" },
  rg: { name: "rg", desc: "Ripgrep text search", arg: "file", flags: [{ name: "-i", alias: "--ignore-case", desc: "Case-insensitive" }, { name: "-n", desc: "Show line numbers" }, { name: "-l", desc: "Files with matches only" }, { name: "-g", alias: "--glob", desc: "Include/exclude glob" }, { name: "--hidden", desc: "Search hidden files" }] },
  ssh: { name: "ssh", desc: "OpenSSH remote login", arg: "sshHost", flags: [{ name: "-i", desc: "Identity key file", arg: "file" }, { name: "-L", desc: "Local port forward" }, { name: "-N", desc: "No remote command" }, { name: "-p", desc: "Port number" }] },
  curl: { name: "curl", desc: "Transfer URL data", flags: [{ name: "-s", alias: "--silent", desc: "Silent mode" }, { name: "-i", desc: "Include headers" }, { name: "-I", desc: "HEAD request only" }, { name: "-L", desc: "Follow redirects" }, { name: "-X", desc: "HTTP method" }, { name: "-H", desc: "Header" }, { name: "-d", desc: "Request body" }, { name: "-o", desc: "Write output to file", arg: "file" }] },
  make: { name: "make", desc: "GNU Make build tool", arg: "makeTarget", flags: [{ name: "-j", desc: "Parallel jobs" }, { name: "-n", desc: "Dry run" }] },
  just: { name: "just", desc: "Command runner", arg: "makeTarget", flags: [{ name: "--list", alias: "-l", desc: "List targets" }] },
  python: { name: "python", desc: "Python interpreter", arg: "file", flags: [{ name: "-m", desc: "Run library module" }, { name: "-c", desc: "Execute inline code" }, { name: "--version", desc: "Show version" }] },
  python3: { name: "python3", desc: "Python 3 interpreter", arg: "file", flags: [{ name: "-m", desc: "Run library module" }, { name: "-c", desc: "Execute inline code" }] },
  uv: { name: "uv", desc: "Fast Python package & project manager", subcommands: [{ name: "run", desc: "Run command in env" }, { name: "sync", desc: "Sync project environment" }, { name: "add", desc: "Add dependency" }, { name: "venv", desc: "Create virtualenv" }] },
  go: { name: "go", desc: "Go toolchain", subcommands: [{ name: "run", desc: "Compile and run Go program", arg: "file" }, { name: "build", desc: "Compile packages" }, { name: "test", desc: "Run Go tests", flags: [{ name: "-v", desc: "Verbose" }, { name: "-run", desc: "Filter test regex" }] }, { name: "mod", desc: "Module maintenance" }] },
  brew: { name: "brew", desc: "Homebrew package manager", subcommands: [{ name: "install", desc: "Install formula/cask" }, { name: "upgrade", desc: "Upgrade installed packages" }, { name: "search", desc: "Search formulae" }, { name: "list", desc: "List installed packages" }, { name: "info", desc: "Show package info" }] },
  winget: { name: "winget", desc: "Windows Package Manager", subcommands: [{ name: "install", desc: "Install package" }, { name: "search", desc: "Search packages" }, { name: "upgrade", desc: "Upgrade packages", flags: [{ name: "--all", desc: "Upgrade all" }] }, { name: "list", desc: "List installed" }] },
  wsl: { name: "wsl", desc: "Windows Subsystem for Linux", flags: [{ name: "-l", alias: "--list", desc: "List distributions" }, { name: "-d", desc: "Run specific distribution" }, { name: "--shutdown", desc: "Shut down WSL" }] },
  tar: { name: "tar", desc: "Archive utility", arg: "file", flags: [{ name: "-czf", desc: "Create gzip archive" }, { name: "-xzf", desc: "Extract gzip archive" }, { name: "-tf", desc: "List archive contents" }] },
  cp: { name: "cp", desc: "Copy files", arg: "file", flags: [{ name: "-r", desc: "Copy recursively" }, { name: "-v", desc: "Verbose" }] },
  mv: { name: "mv", desc: "Move or rename files", arg: "file", flags: [{ name: "-i", desc: "Prompt before overwrite" }] },
  rm: { name: "rm", desc: "Remove files", arg: "file", flags: [{ name: "-r", desc: "Recursive" }, { name: "-f", desc: "Force without prompt" }, { name: "-i", desc: "Confirm each file" }] },
  mkdir: { name: "mkdir", desc: "Create directories", arg: "dir", flags: [{ name: "-p", desc: "Create parent directories" }] },
};
