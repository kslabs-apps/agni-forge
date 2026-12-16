// Project Folder Tree Sidebar: lazy single-level loading, O(viewport) row virtualization,
// git status badges, ignore-aware fuzzy file filter, quick cd/open/preview/CRUD, and
// drag-to-terminal path insertion.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { app } from "../lib/app.ts";
import { useApp } from "../lib/useApp.ts";
import { api, onTreeFsChanged, type SearchHit } from "../lib/tauri.ts";
import { flattenTree, sliceViewport, TREE_ROW_HEIGHT, type DirCache, type GitSummary, type TreeEntry } from "../lib/virtualTree.ts";
import { baseName } from "../lib/text.ts";
import { errorText, t } from "../lib/i18n.ts";
import { FileTree } from "./FileTree.tsx";
import { Icon } from "./Icon.tsx";

export function FileSidebar() {
  const s = useApp();
  const activeSession = app.session;
  const activeCwd = activeSession?.cwd || s.info?.home || "";

  const [root, setRoot] = useState<string>("");
  const [cache, setCache] = useState<Map<string, DirCache>>(() => new Map());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [git, setGit] = useState<GitSummary | null>(null);
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [filter, setFilter] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [openFolderMode, setOpenFolderMode] = useState(false);
  const [folderInput, setFolderInput] = useState("");
  const [inlineEdit, setInlineEdit] = useState<{ mode: "newFile" | "newDir" | "rename"; parent: string; target?: string; value: string } | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(500);
  const searchGen = useRef(0);

  // Resolve the active tree root: pinned folder OR project root of active terminal CWD.
  useEffect(() => {
    if (!s.sidebarOpen) return;
    if (s.sidebarPinnedRoot) {
      setRoot(s.sidebarPinnedRoot);
      return;
    }
    if (!s.settings.treeFollowTerminal && root) return;
    if (!activeCwd) return;
    let alive = true;
    void api.treeFindRoot(activeCwd).then((found) => {
      if (alive && found) setRoot(found);
    });
    return () => {
      alive = false;
    };
  }, [s.sidebarOpen, s.sidebarPinnedRoot, s.settings.treeFollowTerminal, activeCwd]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadDir = useCallback(
    async (dirPath: string, offset = 0, append = false) => {
      try {
        const page = await api.treeListDir(dirPath, s.settings.treeShowHidden, offset, 500);
        setCache((prev) => {
          const next = new Map(prev);
          const existing = append ? prev.get(dirPath) : undefined;
          const entries = existing ? [...existing.entries, ...page.entries] : page.entries;
          next.set(dirPath, {
            entries,
            total: page.total,
            hasMore: page.hasMore,
            nextOffset: page.nextOffset,
            loading: false,
          });
          return next;
        });
      } catch (e) {
        app.showToast(errorText(e));
      }
    },
    [s.settings.treeShowHidden],
  );

  const refreshGit = useCallback(async (dirPath: string) => {
    if (!dirPath) return;
    const summary = await api.gitStatus(dirPath).catch(() => null);
    setGit(summary);
  }, []);

  // Load root & git status whenever root or showHidden changes.
  useEffect(() => {
    if (!s.sidebarOpen || !root) return;
    setCache(new Map());
    setExpanded(new Set());
    void loadDir(root, 0, false);
    void refreshGit(root);
  }, [s.sidebarOpen, root, s.settings.treeShowHidden, loadDir, refreshGit]);

  // Refresh git status when a command completes (revision bump) in the terminal.
  useEffect(() => {
    if (!s.sidebarOpen || !root) return;
    const timer = window.setTimeout(() => void refreshGit(root), 350);
    return () => clearTimeout(timer);
  }, [s.revision, s.sidebarOpen, root, refreshGit]);

  // Event-driven OS watching via `notify` (`fs_watch.rs`) for root + expanded dirs.
  // Automatically unregisters all watches when the sidebar is closed or unmounted (0% idle CPU).
  useEffect(() => {
    if (!s.sidebarOpen || !root) {
      void api.treeWatchSet(null, []).catch(() => {});
      return;
    }
    const dirs = [root, ...expanded];
    void api.treeWatchSet(root, dirs).catch(() => {});
    let unlisten: (() => void) | null = null;
    let alive = true;
    void onTreeFsChanged((ev) => {
      if (!alive) return;
      for (const dir of ev.dirs) {
        void loadDir(dir, 0, false);
      }
      if (ev.gitChanged) {
        void refreshGit(root);
      }
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [s.sidebarOpen, root, expanded, loadDir, refreshGit]);

  // Focus filter input when triggered via shortcut (Cmd+Shift+O / Ctrl+Shift+O).
  useEffect(() => {
    if (s.sidebarFilterFocusRev > 0) {
      filterRef.current?.focus();
      filterRef.current?.select();
    }
  }, [s.sidebarFilterFocusRev]);

  // Cancellable streaming Rust `ignore`-based fuzzy file search over Tauri Channel (max 500 hits).
  useEffect(() => {
    const q = filter.trim();
    if (!q || !root) {
      void api.treeSearchCancel().catch(() => {});
      setSearchHits([]);
      setSearching(false);
      return;
    }
    const gen = ++searchGen.current;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void api
        .treeSearchStream(root, q, s.settings.treeShowHidden, s.settings.treeRespectGitignore, 500, (batch) => {
          if (gen !== searchGen.current) return;
          setSearchHits(batch.hits);
          if (batch.done) setSearching(false);
        })
        .catch(() => {
          if (gen === searchGen.current) setSearching(false);
        });
    }, 60);
    return () => {
      clearTimeout(timer);
      void api.treeSearchCancel().catch(() => {});
    };
  }, [filter, root, s.settings.treeShowHidden, s.settings.treeRespectGitignore]);

  // Track virtual list viewport height.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewportH(el.clientHeight || 500));
    ro.observe(el);
    setViewportH(el.clientHeight || 500);
    return () => ro.disconnect();
  }, [s.sidebarOpen]);

  const rows = useMemo(() => (root ? flattenTree(root, cache, expanded, git) : []), [root, cache, expanded, git]);
  const slice = useMemo(() => sliceViewport(rows.length, scrollTop, viewportH, TREE_ROW_HEIGHT, 10), [rows.length, scrollTop, viewportH]);

  if (!s.sidebarOpen) return null;

  const toggleDir = (dirPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
        if (!cache.has(dirPath)) {
          setCache((c) => new Map(c).set(dirPath, { entries: [], total: 0, hasMore: false, nextOffset: 0, loading: true }));
          void loadDir(dirPath, 0, false);
        }
      }
      return next;
    });
  };

  const refreshAll = () => {
    if (!root) return;
    void loadDir(root, 0, false);
    for (const d of expanded) void loadDir(d, 0, false);
    void refreshGit(root);
  };

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = s.sidebarWidth;
    const side = s.settings.sidebarSide;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const delta = side === "left" ? ev.clientX - startX : startX - ev.clientX;
      app.setSidebarWidth(startW + delta);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      app.updateSettings({ sidebarWidth: app.state.sidebarWidth });
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  const entryMenu = (entry: TreeEntry, x: number, y: number) => {
    const isDir = entry.kind === "dir";
    const parent = isDir ? entry.path : entry.path.replace(/[\\/][^\\/]+$/, "");
    app.showMenu({
      x,
      y,
      items: [
        ...(isDir
          ? [
              { label: t("tree.cdHere"), run: () => app.cdInActiveTerminal(entry.path) },
              { label: t("tree.newTabHere"), run: () => app.newTab(undefined, entry.path) },
              { label: t("tree.splitHere"), run: () => void app.split("row", entry.path) },
              "separator" as const,
              { label: t("tree.newFile"), run: () => setInlineEdit({ mode: "newFile", parent: entry.path, value: "" }) },
              { label: t("tree.newFolder"), run: () => setInlineEdit({ mode: "newDir", parent: entry.path, value: "" }) },
            ]
          : [
              { label: t("tree.preview"), run: () => app.openPreview(entry.path) },
              { label: t("tree.openDefault"), run: () => void api.openPath(entry.path).catch((e) => app.showToast(errorText(e))) },
            ]),
        "separator",
        { label: t("tree.insertPath"), run: () => app.insertPathInActiveTerminal(entry.path) },
        { label: t("tree.copyPath"), run: () => void api.clipboardWrite(entry.path).then(() => app.showToast(t("toast.pathCopied"))) },
        { label: t("tree.reveal"), run: () => void api.revealInFileManager(entry.path).catch((e) => app.showToast(errorText(e))) },
        "separator",
        { label: t("common.rename"), run: () => setInlineEdit({ mode: "rename", parent, target: entry.path, value: entry.name }) },
        {
          label: t("common.delete"),
          danger: true,
          run: () => {
            void app
              .confirm({
                title: t("tree.deleteTitle"),
                body: t("tree.deleteBody", { name: entry.name }),
                ok: t("common.delete"),
                danger: true,
              })
              .then((ok) => {
                if (!ok) return;
                void api
                  .treeDeleteEntry(entry.path)
                  .then(() => refreshAll())
                  .catch((e) => app.showToast(errorText(e)));
              });
          },
        },
      ],
    });
  };

  const commitInlineEdit = async () => {
    if (!inlineEdit) return;
    const name = inlineEdit.value.trim();
    const cur = inlineEdit;
    setInlineEdit(null);
    if (!name) return;
    try {
      if (cur.mode === "rename" && cur.target) {
        await api.treeRenameEntry(cur.target, name);
      } else {
        await api.treeCreateEntry(cur.parent, name, cur.mode === "newDir");
      }
      refreshAll();
    } catch (e) {
      app.showToast(errorText(e));
    }
  };

  const showSearch = filter.trim().length > 0;
  const pinned = !!s.sidebarPinnedRoot;

  return (
    <aside
      className={"sidebar " + s.settings.sidebarSide}
      style={{ width: `${s.sidebarWidth}px` }}
      aria-label={t("tree.title")}
    >
      <div className="sidebar-head">
        <button
          className="sidebar-root-btn"
          title={root || t("tree.openFolder")}
          onClick={() => {
            setFolderInput(root || activeCwd);
            setOpenFolderMode((v) => !v);
          }}
        >
          <Icon name="folder-open" size={14} />
          <span className="sidebar-root-name">{root ? baseName(root) : t("tree.title")}</span>
        </button>
        <div className="sidebar-tools">
          <button
            className={"icon-button sm" + (pinned ? " active" : "")}
            title={pinned ? t("tree.unpinRoot") : t("tree.pinRoot")}
            aria-label={pinned ? t("tree.unpinRoot") : t("tree.pinRoot")}
            onClick={() => app.pinSidebarRoot(pinned ? "" : root)}
          >
            <Icon name={pinned ? "pin" : "pin-off"} size={13} />
          </button>
          <button
            className="icon-button sm"
            title={t("tree.newFile")}
            aria-label={t("tree.newFile")}
            onClick={() => root && setInlineEdit({ mode: "newFile", parent: root, value: "" })}
          >
            <Icon name="file-plus" size={13} />
          </button>
          <button
            className="icon-button sm"
            title={t("tree.newFolder")}
            aria-label={t("tree.newFolder")}
            onClick={() => root && setInlineEdit({ mode: "newDir", parent: root, value: "" })}
          >
            <Icon name="folder-plus" size={13} />
          </button>
          <button
            className={"icon-button sm" + (s.settings.treeShowHidden ? " active" : "")}
            title={t("tree.toggleHidden")}
            aria-label={t("tree.toggleHidden")}
            onClick={() => app.updateSettings({ treeShowHidden: !s.settings.treeShowHidden })}
          >
            <Icon name={s.settings.treeShowHidden ? "eye" : "eye-off"} size={13} />
          </button>
          <button className="icon-button sm" title={t("tree.refresh")} aria-label={t("tree.refresh")} onClick={refreshAll}>
            <Icon name="refresh-cw" size={13} />
          </button>
        </div>
      </div>

      {git?.isRepo && (
        <div className="sidebar-git" title={git.upstream || git.branch}>
          <Icon name="git-branch" size={12} />
          <span className="sidebar-git-branch">{git.branch || "HEAD"}</span>
          {(git.ahead > 0 || git.behind > 0) && (
            <span className="sidebar-git-ab">
              {git.ahead > 0 ? `↑${git.ahead}` : ""}
              {git.behind > 0 ? ` ↓${git.behind}` : ""}
            </span>
          )}
        </div>
      )}

      {openFolderMode && (
        <div className="sidebar-open-box">
          <input
            autoFocus
            className="sidebar-input mono"
            value={folderInput}
            placeholder={t("tree.openFolderPlaceholder")}
            onChange={(e) => setFolderInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && folderInput.trim()) {
                app.openFolderInSidebar(folderInput.trim());
                setOpenFolderMode(false);
              }
              if (e.key === "Escape") setOpenFolderMode(false);
            }}
          />
          {s.recentProjects.length > 0 && (
            <div className="sidebar-recents">
              {s.recentProjects.map((p) => (
                <button
                  key={p}
                  className="sidebar-recent-item"
                  title={p}
                  onClick={() => {
                    app.openFolderInSidebar(p);
                    setOpenFolderMode(false);
                  }}
                >
                  <Icon name="folder" size={12} />
                  <span>{baseName(p)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {inlineEdit && (
        <div className="sidebar-open-box">
          <input
            autoFocus
            className="sidebar-input"
            value={inlineEdit.value}
            placeholder={inlineEdit.mode === "newDir" ? t("tree.folderName") : t("tree.fileName")}
            onChange={(e) => setInlineEdit({ ...inlineEdit, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commitInlineEdit();
              if (e.key === "Escape") setInlineEdit(null);
            }}
            onBlur={() => setInlineEdit(null)}
          />
        </div>
      )}

      <div className="sidebar-filter">
        <Icon name="search" size={13} className="muted" />
        <input
          ref={filterRef}
          className="sidebar-filter-input"
          value={filter}
          placeholder={t("tree.filterPlaceholder")}
          aria-label={t("tree.filterPlaceholder")}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setFilter("");
              app.focusSoon();
            }
          }}
        />
        {filter && (
          <button className="icon-button sm" aria-label={t("common.close")} onClick={() => setFilter("")}>
            <Icon name="x" size={12} />
          </button>
        )}
      </div>

      {showSearch ? (
        <div className="sidebar-list" role="listbox" aria-label={t("tree.filterPlaceholder")}>
          {searching && searchHits.length === 0 && <div className="sidebar-empty">{t("common.loading")}</div>}
          {!searching && searchHits.length === 0 && <div className="sidebar-empty">{t("palette.none")}</div>}
          {searchHits.map((h) => (
            <div
              key={h.path}
              className="tree-row search-hit"
              title={h.relPath}
              onClick={() => (h.kind === "dir" ? app.cdInActiveTerminal(h.path) : app.openPreview(h.path))}
            >
              <Icon name={h.kind === "dir" ? "folder" : "file"} size={14} className="tree-icon" />
              <div className="tree-hit-text">
                <span className="tree-name">{h.name}</span>
                <span className="tree-rel muted">{h.relPath}</span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <FileTree
          listRef={listRef}
          root={root}
          rows={rows}
          slice={slice}
          selectedPath={selectedPath}
          previewOnClick={s.settings.treePreviewOnClick}
          onScroll={setScrollTop}
          onSelect={setSelectedPath}
          onToggleDir={toggleDir}
          onLoadMore={(parentPath, nextOffset) => void loadDir(parentPath, nextOffset, true)}
          onOpenPreview={(p) => app.openPreview(p)}
          onCd={(p) => app.cdInActiveTerminal(p)}
          onInsertPath={(p) => app.insertPathInActiveTerminal(p)}
          onContextMenu={entryMenu}
        />
      )}

      <div className={"sidebar-resizer " + s.settings.sidebarSide} onPointerDown={startResize} />
    </aside>
  );
}
