// Pure virtualized folder tree model: flattens lazily loaded directories into a flat row
// list and computes the visible viewport slice in O(1) render work, even when 50,000+ nodes
// are expanded across a large monorepo.

export const TREE_ROW_HEIGHT = 26;

export interface TreeEntry {
  name: string;
  path: string;
  kind: "dir" | "file" | "symlink";
  size: number;
  modifiedMs: number;
  hidden: boolean;
  heavy: boolean;
}

export interface DirCache {
  entries: TreeEntry[];
  total: number;
  hasMore: boolean;
  nextOffset: number;
  loading?: boolean;
}

export interface GitSummary {
  isRepo: boolean;
  root: string;
  branch: string;
  upstream: string;
  ahead: number;
  behind: number;
  files: Record<string, string>;
  dirs: Record<string, string>;
}

export type VisibleRow =
  | {
      type: "entry";
      key: string;
      entry: TreeEntry;
      depth: number;
      expanded: boolean;
      loading: boolean;
      gitBadge: string;
    }
  | {
      type: "more";
      key: string;
      parentPath: string;
      depth: number;
      remaining: number;
      nextOffset: number;
    };

/** Normalizes `fullPath` to a forward-slash relative path inside `repoRoot`, or "" if outside. */
export function relPathFor(repoRoot: string, fullPath: string): string {
  if (!repoRoot) return "";
  const root = repoRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const full = fullPath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (full === root) return "";
  const prefix = root + "/";
  // Case-insensitive match on Windows drive and UNC paths.
  if (full.startsWith(prefix)) return full.slice(prefix.length);
  if ((/^[A-Za-z]:\//.test(root) || root.startsWith("//")) && full.toLowerCase().startsWith(prefix.toLowerCase())) {
    return full.slice(prefix.length);
  }
  return "";
}

/** Flattens expanded folders starting from `rootPath` into renderable rows. */
export function flattenTree(
  rootPath: string,
  cache: ReadonlyMap<string, DirCache>,
  expanded: ReadonlySet<string>,
  git: GitSummary | null,
): VisibleRow[] {
  const rows: VisibleRow[] = [];
  const walk = (dirPath: string, depth: number) => {
    if (depth > 32) return;
    const page = cache.get(dirPath);
    if (!page) return;
    for (const entry of page.entries) {
      const isDir = entry.kind === "dir";
      const isExp = isDir && expanded.has(entry.path);
      const childPage = isExp ? cache.get(entry.path) : undefined;
      let gitBadge = "";
      if (git?.isRepo) {
        const rel = relPathFor(git.root, entry.path);
        if (rel) gitBadge = isDir ? (git.dirs[rel] ?? "") : (git.files[rel] ?? "");
      }
      rows.push({
        type: "entry",
        key: entry.path,
        entry,
        depth,
        expanded: isExp,
        loading: isExp && (!childPage || !!childPage.loading),
        gitBadge,
      });
      if (isExp && childPage) walk(entry.path, depth + 1);
    }
    if (page.hasMore) {
      rows.push({
        type: "more",
        key: `more:${dirPath}:${page.nextOffset}`,
        parentPath: dirPath,
        depth,
        remaining: Math.max(0, page.total - page.entries.length),
        nextOffset: page.nextOffset,
      });
    }
  };
  walk(rootPath, 0);
  return rows;
}

export interface ViewportSlice {
  start: number;
  end: number;
  topPad: number;
  totalHeight: number;
}

/** Computes the [start, end) slice of rows to mount for a fixed-height scrollable list. */
export function sliceViewport(total: number, scrollTop: number, viewportHeight: number, rowHeight = TREE_ROW_HEIGHT, overscan = 10): ViewportSlice {
  const totalHeight = total * rowHeight;
  if (total === 0 || viewportHeight <= 0) return { start: 0, end: 0, topPad: 0, totalHeight };
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visible = Math.ceil(viewportHeight / rowHeight);
  const start = Math.max(0, first - overscan);
  const end = Math.min(total, first + visible + overscan);
  return { start, end, topPad: start * rowHeight, totalHeight };
}
