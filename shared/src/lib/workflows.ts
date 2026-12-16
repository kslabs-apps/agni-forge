// Automated Workflows & Workspaces (local-first, zero cloud):
// saved parameterized command templates (`{{param}}`), cross-platform variants,
// multi-step split pane launch workflows, starter pack, and History-to-Workflow
// auto-parameterization.

import type { Platform } from "./keys.ts";
import { splitArgs } from "./text.ts";

export type ParamDynamicSource = "gitBranches" | "gitTags" | "files" | "dirs" | "changedFiles";
export type WorkflowCategory = "git" | "files" | "network" | "process" | "containers" | "dev" | "custom";
export type WorkflowSource = "user" | "builtin" | "project";

export interface WorkflowParam {
  name: string;
  label?: string;
  defaultValue?: string;
  description?: string;
  options?: string[];
  dynamicSource?: ParamDynamicSource;
  required?: boolean;
}

export interface WorkflowStep {
  command: string;
  cwd?: string;
  split?: "none" | "row" | "column" | "newTab";
}

export interface Workflow {
  id: string;
  name: string;
  description: string;
  category: WorkflowCategory;
  tags: string[];
  command: string;
  /** Optional OS/shell overrides: keys can be "macos", "windows", "pwsh", "cmd", "zsh", "bash", "fish". */
  variants?: Record<string, string>;
  params: WorkflowParam[];
  runMode: "insert" | "run";
  confirmBeforeRun?: boolean;
  steps?: WorkflowStep[];
  pinned?: boolean;
  source?: WorkflowSource;
}

export interface SavedWorkspace {
  id: string;
  name: string;
  rootDir: string;
  layout: unknown;
  savedAt: number;
}

const PARAM_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_-]{0,40})\s*\}\}/g;
const DANGEROUS_RE = /(^|[;&|]\s*)(sudo\s|rm\s+-rf\b|git\s+reset\s+--hard\b|git\s+push\s+.*--force\b|drop\s+table\b|mkfs\b|dd\s+if=|format\s+[a-z]:)/i;

/** Returns whether a command should ask for confirmation before running immediately. */
export function isDestructiveCommand(command: string): boolean {
  return DANGEROUS_RE.test(command);
}

/** Selects the most specific command variant for the active platform and shell. */
export function resolveCommandForPlatform(wf: Workflow, platform: Platform, shellName = ""): string {
  const v = wf.variants;
  if (!v) return wf.command;
  const s = shellName.toLowerCase().replace(/\.exe$/, "");
  if (s && v[s]) return v[s];
  if (v[platform]) return v[platform];
  return wf.command;
}

/** Extracts ordered unique `{{param}}` names referenced in `template`. */
export function extractParamNames(template: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  let m: RegExpExecArray | null;
  const re = new RegExp(PARAM_RE.source, "g");
  while ((m = re.exec(template)) !== null) {
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      out.push(m[1]);
    }
  }
  return out;
}

/** Merges explicit `wf.params` with any `{{param}}` tokens discovered in the resolved template. */
export function effectiveParams(wf: Workflow, platform: Platform, shellName = ""): WorkflowParam[] {
  const cmd = resolveCommandForPlatform(wf, platform, shellName);
  const allText = [cmd, ...(wf.steps?.map((s) => s.command) ?? [])].join("\n");
  const names = extractParamNames(allText);
  const byName = new Map(wf.params.map((p) => [p.name, p]));
  return names.map((name) => byName.get(name) ?? { name, required: true });
}

/** Renders `template` by replacing every `{{name}}` with `values[name] ?? default`. */
export function renderTemplate(template: string, values: Record<string, string>, params: WorkflowParam[] = []): string {
  const defaults = new Map(params.map((p) => [p.name, p.defaultValue ?? ""]));
  return template.replace(PARAM_RE, (_, name: string) => values[name] ?? defaults.get(name) ?? "");
}

/**
 * History-to-Workflow smart auto-parameterizer: scans a concrete shell command and proposes
 * parameterized placeholders (`{{port}}`, `{{url}}`, `{{file}}`, `{{value}}`) with their
 * observed values preserved as defaults.
 */
export function autoParameterizeCommand(command: string): { template: string; params: WorkflowParam[] } {
  const tokens = splitArgs(command.trim());
  if (tokens.length === 0) return { template: command.trim(), params: [] };

  const params: WorkflowParam[] = [];
  const usedNames = new Set<string>();
  const nextName = (base: string) => {
    let n = base;
    let k = 2;
    while (usedNames.has(n)) n = `${base}_${k++}`;
    usedNames.add(n);
    return n;
  };

  const outTokens = tokens.map((tok, i) => {
    if (i === 0) return tok;
    // Flag token like `--port=3000`
    const eq = /^(--?[A-Za-z0-9_-]+)=(.+)$/.exec(tok);
    if (eq) {
      const flag = eq[1];
      const val = eq[2];
      const name = nextName(flag.replace(/^-+/, "").replace(/-/g, "_"));
      params.push({ name, defaultValue: val, required: true });
      return `${flag}={{${name}}}`;
    }
    if (tok.startsWith("-")) return tok;
    // Port like `:3000` or standalone port after `-p` / `--port`
    const colonPort = /^:(\d{2,5})$/.exec(tok);
    if (colonPort) {
      const name = nextName("port");
      params.push({ name, defaultValue: colonPort[1], required: true });
      return `:{{${name}}}`;
    }
    // URL
    if (/^https?:\/\//i.test(tok)) {
      const name = nextName("url");
      params.push({ name, defaultValue: tok, required: true });
      return `{{${name}}}`;
    }
    // `HEAD~N` git commit counts
    const headN = /^HEAD~(\d+)$/.exec(tok);
    if (headN) {
      const name = nextName("commits");
      params.push({ name, defaultValue: headN[1], required: true });
      return `HEAD~{{${name}}}`;
    }
    // Standalone integer after a flag or subcommand (ports, counts, PIDs)
    if (/^\d{2,6}$/.test(tok)) {
      const prev = tokens[i - 1]?.toLowerCase() ?? "";
      const base = prev.includes("port") || prev === "-p" ? "port" : prev === "-n" ? "count" : "number";
      const name = nextName(base);
      params.push({ name, defaultValue: tok, required: true });
      return `{{${name}}}`;
    }
    // Value containing spaces (quoted in original) or a path with extension
    if (/\s/.test(tok)) {
      const name = nextName("text");
      params.push({ name, defaultValue: tok, required: true });
      return `"{{${name}}}"`;
    }
    if (/[\\/]/.test(tok) && !tok.startsWith("-")) {
      const name = nextName("path");
      params.push({ name, defaultValue: tok, dynamicSource: "files", required: true });
      return `{{${name}}}`;
    }
    return tok;
  });

  return { template: outTokens.join(" "), params };
}

/** Validates and parses user or project `workflows.json`. Invalid entries are skipped safely. */
export function parseWorkflowsFile(text: string | null, source: WorkflowSource = "user"): Workflow[] {
  if (!text || !text.trim()) return [];
  try {
    const raw = JSON.parse(text);
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.workflows) ? raw.workflows : [];
    const out: Workflow[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      if (typeof item !== "object" || item === null) continue;
      const w = item as Record<string, unknown>;
      const id = typeof w.id === "string" && w.id.trim() ? w.id.trim().slice(0, 80) : "";
      const name = typeof w.name === "string" && w.name.trim() ? w.name.trim().slice(0, 80) : "";
      const command = typeof w.command === "string" ? w.command.trim() : "";
      if (!id || !name || !command || seen.has(id)) continue;
      seen.add(id);
      const params: WorkflowParam[] = Array.isArray(w.params)
        ? w.params
            .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null && typeof (p as Record<string, unknown>).name === "string")
            .map((p) => ({
              name: String(p.name).trim(),
              label: typeof p.label === "string" ? p.label : undefined,
              defaultValue: typeof p.defaultValue === "string" ? p.defaultValue : typeof p.default === "string" ? p.default : undefined,
              description: typeof p.description === "string" ? p.description : undefined,
              options: Array.isArray(p.options) ? p.options.filter((x): x is string => typeof x === "string") : undefined,
              dynamicSource: (["gitBranches", "gitTags", "files", "dirs", "changedFiles"] as const).includes(p.dynamicSource as ParamDynamicSource)
                ? (p.dynamicSource as ParamDynamicSource)
                : undefined,
              required: p.required !== false,
            }))
        : [];
      const variants: Record<string, string> | undefined =
        typeof w.variants === "object" && w.variants !== null
          ? Object.fromEntries(Object.entries(w.variants as Record<string, unknown>).filter(([, v]) => typeof v === "string") as [string, string][])
          : undefined;
      const steps: WorkflowStep[] | undefined = Array.isArray(w.steps)
        ? w.steps
            .filter((s): s is Record<string, unknown> => typeof s === "object" && s !== null && typeof (s as Record<string, unknown>).command === "string")
            .map((s) => ({
              command: String(s.command),
              cwd: typeof s.cwd === "string" ? s.cwd : undefined,
              split: typeof s.split === "string" && (["none", "row", "column", "newTab"] as readonly string[]).includes(s.split) ? (s.split as WorkflowStep["split"]) : "none",
            }))
        : undefined;
      out.push({
        id,
        name,
        description: typeof w.description === "string" ? w.description.slice(0, 200) : "",
        category: (["git", "files", "network", "process", "containers", "dev", "custom"] as const).includes(w.category as WorkflowCategory)
          ? (w.category as WorkflowCategory)
          : "custom",
        tags: Array.isArray(w.tags) ? w.tags.filter((x): x is string => typeof x === "string").slice(0, 12) : [],
        command,
        variants,
        params,
        runMode: w.runMode === "run" ? "run" : "insert",
        confirmBeforeRun: w.confirmBeforeRun === true,
        steps,
        pinned: w.pinned === true,
        source,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function serializeWorkflows(workflows: Workflow[]): string {
  const clean = workflows.filter((w) => w.source !== "builtin" && w.source !== "project").map(({ source: _s, ...rest }) => rest);
  return JSON.stringify({ version: 1, workflows: clean }, null, 2) + "\n";
}

export function parseWorkspacesFile(text: string | null): SavedWorkspace[] {
  if (!text || !text.trim()) return [];
  try {
    const raw = JSON.parse(text);
    const list = Array.isArray(raw) ? raw : [];
    return list
      .filter((x): x is SavedWorkspace => typeof x === "object" && x !== null && typeof x.id === "string" && typeof x.name === "string")
      .slice(0, 50);
  } catch {
    return [];
  }
}

/** Curated, zero-cloud built-in starter workflows (cross-platform macOS + Windows). */
export const BUILT_IN_WORKFLOWS: Workflow[] = [
  {
    id: "builtin-git-switch",
    name: "Git: Switch branch",
    description: "Switch to an existing local or remote git branch",
    category: "git",
    tags: ["git", "checkout", "branch"],
    command: "git switch {{branch}}",
    params: [{ name: "branch", label: "Branch", dynamicSource: "gitBranches", required: true }],
    runMode: "run",
    source: "builtin",
  },
  {
    id: "builtin-git-new-branch",
    name: "Git: Create branch",
    description: "Create and switch to a new branch from HEAD",
    category: "git",
    tags: ["git", "branch", "feature"],
    command: "git switch -c {{branch_name}}",
    params: [{ name: "branch_name", label: "New branch name", defaultValue: "feat/", required: true }],
    runMode: "insert",
    source: "builtin",
  },
  {
    id: "builtin-git-rebase-i",
    name: "Git: Interactive rebase last N commits",
    description: "Squash, edit, or reorder the latest commits",
    category: "git",
    tags: ["git", "rebase", "squash"],
    command: "git rebase -i HEAD~{{commits}}",
    params: [{ name: "commits", label: "Commit count", defaultValue: "3", required: true }],
    runMode: "insert",
    source: "builtin",
  },
  {
    id: "builtin-git-log-graph",
    name: "Git: Compact branch graph",
    description: "Show the last N commits as an oneline decorated graph",
    category: "git",
    tags: ["git", "log", "history"],
    command: "git log --oneline --graph --decorate -n {{count}}",
    params: [{ name: "count", label: "Commits", defaultValue: "20", required: true }],
    runMode: "run",
    source: "builtin",
  },
  {
    id: "builtin-git-stash-push",
    name: "Git: Stash with message",
    description: "Save uncommitted changes with a searchable label",
    category: "git",
    tags: ["git", "stash"],
    command: 'git stash push -u -m "{{message}}"',
    params: [{ name: "message", label: "Message", defaultValue: "wip", required: true }],
    runMode: "insert",
    source: "builtin",
  },
  {
    id: "builtin-port-check",
    name: "Network: Inspect process on port",
    description: "Find which process is listening on a TCP port",
    category: "network",
    tags: ["port", "lsof", "netstat", "network"],
    command: "lsof -nP -iTCP:{{port}} -sTCP:LISTEN",
    variants: {
      windows: "Get-NetTCPConnection -LocalPort {{port}} | Format-Table LocalPort,State,OwningProcess",
      cmd: "netstat -ano | findstr :{{port}}",
    },
    params: [{ name: "port", label: "Port", defaultValue: "3000", required: true }],
    runMode: "run",
    source: "builtin",
  },
  {
    id: "builtin-kill-port",
    name: "Process: Kill process on port",
    description: "Terminate the process listening on a local port",
    category: "process",
    tags: ["kill", "port", "process"],
    command: "lsof -ti :{{port}} | xargs kill -9",
    variants: {
      windows: "Get-NetTCPConnection -LocalPort {{port}} -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }",
    },
    params: [{ name: "port", label: "Port", defaultValue: "3000", required: true }],
    runMode: "insert",
    confirmBeforeRun: true,
    source: "builtin",
  },
  {
    id: "builtin-search-text",
    name: "Files: Search text in folder",
    description: "Recursively search for text in the current directory",
    category: "files",
    tags: ["grep", "rg", "search", "find"],
    command: 'rg -n "{{pattern}}" {{path}}',
    variants: {
      windows: 'Select-String -Path "{{path}}\\*" -Pattern "{{pattern}}" -Recurse',
    },
    params: [
      { name: "pattern", label: "Search pattern", required: true },
      { name: "path", label: "Path", defaultValue: ".", dynamicSource: "dirs" },
    ],
    runMode: "run",
    source: "builtin",
  },
  {
    id: "builtin-tar-create",
    name: "Files: Create compressed archive",
    description: "Pack a folder into a .tar.gz archive",
    category: "files",
    tags: ["tar", "zip", "archive", "backup"],
    command: "tar -czf {{archive}}.tar.gz {{source}}",
    variants: {
      windows: "Compress-Archive -Path {{source}} -DestinationPath {{archive}}.zip",
    },
    params: [
      { name: "archive", label: "Archive name", defaultValue: "backup", required: true },
      { name: "source", label: "Source folder", defaultValue: ".", dynamicSource: "dirs", required: true },
    ],
    runMode: "insert",
    source: "builtin",
  },
  {
    id: "builtin-disk-usage",
    name: "Files: Largest folders here",
    description: "Show top directories sorted by disk usage",
    category: "files",
    tags: ["du", "disk", "size", "cleanup"],
    command: "du -sh * | sort -hr | head -n {{limit}}",
    variants: {
      windows: "Get-ChildItem -Directory | ForEach-Object { [PSCustomObject]@{ Name=$_.Name; MB=[math]::Round(((Get-ChildItem $_.FullName -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum / 1MB), 1) } } | Sort-Object MB -Descending | Select-Object -First {{limit}}",
    },
    params: [{ name: "limit", label: "Count", defaultValue: "15", required: true }],
    runMode: "run",
    source: "builtin",
  },
  {
    id: "builtin-docker-logs",
    name: "Docker: Follow container logs",
    description: "Stream recent logs from a running container",
    category: "containers",
    tags: ["docker", "logs", "tail"],
    command: "docker logs -f --tail {{lines}} {{container}}",
    params: [
      { name: "container", label: "Container", required: true },
      { name: "lines", label: "Tail lines", defaultValue: "100" },
    ],
    runMode: "insert",
    source: "builtin",
  },
  {
    id: "builtin-ssh-tunnel",
    name: "Network: Local SSH port forward",
    description: "Forward a remote service port to localhost over SSH",
    category: "network",
    tags: ["ssh", "tunnel", "forward"],
    command: "ssh -N -L {{local_port}}:127.0.0.1:{{remote_port}} {{host}}",
    params: [
      { name: "local_port", label: "Local port", defaultValue: "8080", required: true },
      { name: "remote_port", label: "Remote port", defaultValue: "8080", required: true },
      { name: "host", label: "SSH host", required: true },
    ],
    runMode: "insert",
    source: "builtin",
  },
  {
    id: "builtin-split-dev",
    name: "Dev: Split workspace (Watch + Shell)",
    description: "Open a side-by-side split and run a command in the right pane",
    category: "dev",
    tags: ["split", "dev", "workspace"],
    command: "{{watch_command}}",
    params: [{ name: "watch_command", label: "Right pane command", defaultValue: "git status", required: true }],
    steps: [{ command: "{{watch_command}}", split: "row" }],
    runMode: "run",
    source: "builtin",
  },
];
