// Session restore: the saved shape of a window (tabs, panes, folders, sidebar & bounds).
// Pure, so it is unit-tested; app.ts saves and rebuilds windows with it.
// Backwards-compatible with v1 layouts while storing v2 sidebar & window metadata.

import * as L from "./layout.ts";

export interface SavedPane {
  profile: string;
  cwd: string;
}

export interface SavedTab {
  root: L.Node;
  active: string;
  title: string;
  icon: string;
  color: string;
}

export interface SavedSidebar {
  open: boolean;
  pinnedRoot: string;
  width: number;
}

export interface SavedWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
  fullscreen: boolean;
}

export interface MonitorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SavedLayout {
  version: 1 | 2;
  activeTab: number;
  tabs: SavedTab[];
  panes: Record<string, SavedPane>;
  sidebar?: SavedSidebar;
  bounds?: SavedWindowBounds;
}

function parseBounds(raw: unknown): SavedWindowBounds | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const b = raw as Record<string, unknown>;
  const { x, y, width, height } = b;
  if (
    typeof x !== "number" || !Number.isFinite(x) ||
    typeof y !== "number" || !Number.isFinite(y) ||
    typeof width !== "number" || !Number.isFinite(width) ||
    typeof height !== "number" || !Number.isFinite(height)
  ) {
    return undefined;
  }
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(480, Math.round(width)),
    height: Math.max(300, Math.round(height)),
    maximized: b.maximized === true,
    fullscreen: b.fullscreen === true,
  };
}

/** Clamps saved window bounds safely onto an active monitor work area (falls back to monitors[0]). */
export function clampWindowBounds(
  bounds: SavedWindowBounds,
  monitors: readonly MonitorRect[],
  minW = 480,
  minH = 300,
): SavedWindowBounds {
  let width = Math.max(minW, Math.round(bounds.width));
  let height = Math.max(minH, Math.round(bounds.height));
  let x = Math.round(bounds.x);
  let y = Math.round(bounds.y);

  if (monitors.length > 0) {
    let best = monitors[0];
    let bestArea = 0;
    for (const m of monitors) {
      const ix = Math.max(0, Math.min(x + width, m.x + m.width) - Math.max(x, m.x));
      const iy = Math.max(0, Math.min(y + height, m.y + m.height) - Math.max(y, m.y));
      const area = ix * iy;
      if (area > bestArea) {
        bestArea = area;
        best = m;
      }
    }
    width = Math.min(width, Math.max(minW, Math.round(best.width)));
    height = Math.min(height, Math.max(minH, Math.round(best.height)));
    if (best.width < width) width = Math.max(100, Math.round(best.width));
    if (best.height < height) height = Math.max(100, Math.round(best.height));
    const maxX = Math.max(best.x, best.x + best.width - width);
    const maxY = Math.max(best.y, best.y + best.height - height);
    x = Math.max(best.x, Math.min(x, maxX));
    y = Math.max(best.y, Math.min(y, maxY));
  }

  return {
    x,
    y,
    width,
    height,
    maximized: bounds.maximized,
    fullscreen: bounds.fullscreen,
  };
}

/** Reads a saved layout (v1 or v2), or null when it is not one. */
export function parseLayout(raw: unknown): SavedLayout | null {
  if (typeof raw !== "object" || raw === null) return null;
  const v = raw as Record<string, unknown>;
  if (!Array.isArray(v.tabs) || typeof v.panes !== "object" || v.panes === null) return null;
  const tabs: SavedTab[] = [];
  for (const t of v.tabs.slice(0, 50)) {
    if (typeof t !== "object" || t === null) continue;
    const x = t as Record<string, unknown>;
    const root = L.parseNode(x.root);
    if (!root) continue;
    tabs.push({
      root,
      active: typeof x.active === "string" ? x.active : "",
      title: typeof x.title === "string" ? x.title.slice(0, 80) : "",
      icon: typeof x.icon === "string" ? x.icon : "terminal",
      color: typeof x.color === "string" ? x.color : "",
    });
  }
  const panes: Record<string, SavedPane> = {};
  for (const [k, p] of Object.entries(v.panes as Record<string, unknown>)) {
    if (typeof p !== "object" || p === null) continue;
    const x = p as Record<string, unknown>;
    panes[k] = { profile: typeof x.profile === "string" ? x.profile : "", cwd: typeof x.cwd === "string" ? x.cwd : "" };
  }
  if (tabs.length === 0) return null;
  let sidebar: SavedSidebar | undefined;
  if (typeof v.sidebar === "object" && v.sidebar !== null) {
    const sb = v.sidebar as Record<string, unknown>;
    sidebar = {
      open: sb.open === true,
      pinnedRoot: typeof sb.pinnedRoot === "string" ? sb.pinnedRoot : "",
      width: typeof sb.width === "number" && Number.isFinite(sb.width) ? Math.max(180, Math.min(520, Math.round(sb.width))) : 260,
    };
  }
  const bounds = parseBounds(v.bounds);
  return {
    version: v.version === 2 || sidebar || bounds ? 2 : 1,
    activeTab: typeof v.activeTab === "number" ? Math.max(0, Math.floor(v.activeTab)) : 0,
    tabs,
    panes,
    sidebar,
    bounds,
  };
}

/** The tree with each leaf renamed through `ids`; leaves without a new id are dropped. */
export function renameLeaves(node: L.Node, ids: Map<string, string>, splitId: () => string): L.Node | null {
  if (node.type === "leaf") {
    const id = ids.get(node.id);
    return id ? L.leaf(id) : null;
  }
  const children: L.Node[] = [];
  const sizes: number[] = [];
  node.children.forEach((c, i) => {
    const r = renameLeaves(c, ids, splitId);
    if (r) {
      children.push(r);
      sizes.push(node.sizes[i]);
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  const total = sizes.reduce((a, b) => a + b, 0);
  return { ...node, id: splitId(), children, sizes: sizes.map((x) => x / total) };
}
