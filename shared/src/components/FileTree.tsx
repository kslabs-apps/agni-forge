// Virtualized Project Folder Tree list: mounts only visible rows + overscan at fixed 26 px
// height so repositories with 50,000+ expanded nodes stay O(viewport) in DOM cost, with
// keyboard navigation, Git status badges, pagination sentinels, hover quick actions, and
// drag-to-terminal path insertion.

import type { KeyboardEvent, MouseEvent, RefObject } from "react";
import { TREE_ROW_HEIGHT, type TreeEntry, type ViewportSlice, type VisibleRow } from "../lib/virtualTree.ts";
import { t } from "../lib/i18n.ts";
import { Icon } from "./Icon.tsx";

export interface FileTreeProps {
  listRef: RefObject<HTMLDivElement | null>;
  root: string;
  rows: VisibleRow[];
  slice: ViewportSlice;
  selectedPath: string;
  previewOnClick: boolean;
  onScroll: (scrollTop: number) => void;
  onSelect: (path: string) => void;
  onToggleDir: (dirPath: string) => void;
  onLoadMore: (parentPath: string, nextOffset: number) => void;
  onOpenPreview: (filePath: string) => void;
  onCd: (dirPath: string) => void;
  onInsertPath: (path: string) => void;
  onContextMenu: (entry: TreeEntry, x: number, y: number) => void;
}

export function FileTree({
  listRef,
  root,
  rows,
  slice,
  selectedPath,
  previewOnClick,
  onScroll,
  onSelect,
  onToggleDir,
  onLoadMore,
  onOpenPreview,
  onCd,
  onInsertPath,
  onContextMenu,
}: FileTreeProps) {
  const scrollRowIntoView = (index: number) => {
    const el = listRef.current;
    if (!el) return;
    const top = index * TREE_ROW_HEIGHT;
    const bottom = top + TREE_ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (rows.length === 0) return;
    const curIndex = rows.findIndex((r) => r.type === "entry" && r.entry.path === selectedPath);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const dir = e.key === "ArrowDown" ? 1 : -1;
      let next = curIndex < 0 ? (dir > 0 ? 0 : rows.length - 1) : curIndex + dir;
      while (next >= 0 && next < rows.length && rows[next].type !== "entry") next += dir;
      if (next >= 0 && next < rows.length) {
        const row = rows[next];
        if (row.type === "entry") {
          onSelect(row.entry.path);
          scrollRowIntoView(next);
        }
      }
      return;
    }
    const row = curIndex >= 0 ? rows[curIndex] : undefined;
    if (!row || row.type !== "entry") return;
    const isDir = row.entry.kind === "dir";
    if (e.key === "ArrowRight" && isDir) {
      e.preventDefault();
      if (!row.expanded) onToggleDir(row.entry.path);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (isDir && row.expanded) {
        onToggleDir(row.entry.path);
      } else if (row.depth > 0) {
        for (let i = curIndex - 1; i >= 0; i--) {
          const prev = rows[i];
          if (prev.type === "entry" && prev.depth < row.depth) {
            onSelect(prev.entry.path);
            scrollRowIntoView(i);
            break;
          }
        }
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (isDir) onCd(row.entry.path);
      else onOpenPreview(row.entry.path);
    } else if (e.key === " " && !isDir) {
      e.preventDefault();
      onOpenPreview(row.entry.path);
    }
  };

  return (
    <div
      ref={listRef}
      className="sidebar-list"
      role="tree"
      tabIndex={0}
      aria-label={t("tree.title")}
      onScroll={(e) => onScroll(e.currentTarget.scrollTop)}
      onKeyDown={onKeyDown}
    >
      <div style={{ height: `${slice.totalHeight}px`, position: "relative" }}>
        <div style={{ transform: `translateY(${slice.topPad}px)` }}>
          {rows.slice(slice.start, slice.end).map((row) => {
            if (row.type === "more") {
              return (
                <button
                  key={row.key}
                  className="tree-row tree-more"
                  style={{ paddingLeft: `${10 + row.depth * 14}px`, height: `${TREE_ROW_HEIGHT}px` }}
                  onClick={() => onLoadMore(row.parentPath, row.nextOffset)}
                >
                  {t("tree.loadMore", { count: row.remaining })}
                </button>
              );
            }
            const { entry, depth, expanded: isExp, loading, gitBadge } = row;
            const isDir = entry.kind === "dir";
            return (
              <div
                key={row.key}
                role="treeitem"
                aria-expanded={isDir ? isExp : undefined}
                aria-selected={selectedPath === entry.path}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/plain", entry.path);
                }}
                className={
                  "tree-row" +
                  (selectedPath === entry.path ? " selected" : "") +
                  (entry.heavy || entry.hidden ? " dim" : "")
                }
                style={{ paddingLeft: `${8 + depth * 14}px`, height: `${TREE_ROW_HEIGHT}px` }}
                title={entry.path}
                onClick={() => {
                  onSelect(entry.path);
                  if (isDir) onToggleDir(entry.path);
                  else if (previewOnClick) onOpenPreview(entry.path);
                }}
                onDoubleClick={() => {
                  if (isDir) onCd(entry.path);
                  else onOpenPreview(entry.path);
                }}
                onContextMenu={(e: MouseEvent) => {
                  e.preventDefault();
                  onSelect(entry.path);
                  onContextMenu(entry, e.clientX, e.clientY);
                }}
              >
                <span className="tree-chev">
                  {isDir && <Icon name={isExp ? "chevron-down" : "chevron-right"} size={12} />}
                </span>
                <Icon name={isDir ? (isExp ? "folder-open" : "folder") : "file-text"} size={14} className="tree-icon" />
                <span className={"tree-name" + (gitBadge ? ` git-${gitBadge.toLowerCase()}` : "")}>{entry.name}</span>
                {loading && <span className="muted tree-spin">…</span>}
                {gitBadge && (
                  <span className={`git-badge git-${gitBadge === "!" ? "conflict" : gitBadge.toLowerCase()}`}>
                    {isDir ? "•" : gitBadge}
                  </span>
                )}
                <span className="tree-row-actions" onClick={(e) => e.stopPropagation()}>
                  {isDir ? (
                    <button
                      className="tree-act"
                      title={t("tree.cdHere")}
                      aria-label={t("tree.cdHere")}
                      onClick={() => onCd(entry.path)}
                    >
                      <Icon name="corner-down-right" size={12} />
                    </button>
                  ) : (
                    <button
                      className="tree-act"
                      title={t("tree.insertPath")}
                      aria-label={t("tree.insertPath")}
                      onClick={() => onInsertPath(entry.path)}
                    >
                      <Icon name="corner-down-right" size={12} />
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </div>
      {rows.length === 0 && root && <div className="sidebar-empty">{t("tree.empty")}</div>}
    </div>
  );
}
