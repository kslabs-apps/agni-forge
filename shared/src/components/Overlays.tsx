import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { app, type PaletteMode } from "../lib/app.ts";
import { useApp } from "../lib/useApp.ts";
import { api, type GitRefs, type RankedHistory, type SearchHit } from "../lib/tauri.ts";
import { t, tk } from "../lib/i18n.ts";
import { ACTIONS, display, effectiveBindings, type ActionId } from "../lib/keys.ts";
import { baseName, fuzzyScore } from "../lib/text.ts";
import {
  effectiveParams,
  renderTemplate,
  resolveCommandForPlatform,
  type Workflow,
  type WorkflowParam,
} from "../lib/workflows.ts";
import { Icon } from "./Icon.tsx";

interface PaletteItem {
  id: string;
  label: string;
  sub?: string;
  badge?: string;
  hint: string;
  icon: string;
  run: () => void;
  secondaryAction?: { icon: string; title: string; run: () => void };
}

export function Palette() {
  const s = useApp();
  const [mode, setMode] = useState<PaletteMode>(s.paletteMode);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [activeWf, setActiveWf] = useState<Workflow | null>(null);
  const [wfValues, setWfValues] = useState<Record<string, string>>({});
  const [wfRefs, setWfRefs] = useState<GitRefs | null>(null);
  const [historyHits, setHistoryHits] = useState<RankedHistory[]>([]);
  const [fileHits, setFileHits] = useState<SearchHit[]>([]);
  const [workspaceName, setWorkspaceName] = useState("");
  const [savingWorkspace, setSavingWorkspace] = useState(false);

  const list = useRef<HTMLDivElement>(null);
  const bindings = effectiveBindings(s.settings.keybindings, s.platform);
  const activeCwd = app.session?.cwd || s.info?.home || "";

  // Prefix shortcuts in the search box (`!` workflows, `@` history, `#` files).
  const effectiveMode: PaletteMode = query.startsWith("!")
    ? "workflows"
    : query.startsWith("@")
      ? "history"
      : query.startsWith("#")
        ? "files"
        : mode;
  const cleanQuery = /^[!@#>]/.test(query) ? query.slice(1).trim() : query.trim();

  // Fetch ranked command history when in History or All mode.
  useEffect(() => {
    if (effectiveMode !== "history" && effectiveMode !== "all") return;
    let alive = true;
    void api
      .historyQuery(cleanQuery, activeCwd, effectiveMode === "history" ? 60 : 8, false)
      .then((res) => {
        if (alive) setHistoryHits(res);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [effectiveMode, cleanQuery, activeCwd]);

  // Fetch workspace files when in Files mode.
  useEffect(() => {
    if (effectiveMode !== "files") return;
    const root = s.sidebarPinnedRoot || s.projectRecipesRoot || activeCwd;
    if (!root || !cleanQuery) {
      setFileHits([]);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      void api
        .treeSearchFiles(root, cleanQuery, s.settings.treeShowHidden, s.settings.treeRespectGitignore, 60)
        .then((res) => {
          if (alive) setFileHits(res);
        })
        .catch(() => {});
    }, 80);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [effectiveMode, cleanQuery, s.sidebarPinnedRoot, s.projectRecipesRoot, activeCwd, s.settings.treeShowHidden, s.settings.treeRespectGitignore]);

  const openWorkflowRunner = (wf: Workflow) => {
    const params = effectiveParams(wf, s.platform, app.session?.profile.id);
    if (params.length === 0) {
      app.closeOverlay();
      void app.runWorkflow(wf, {});
      return;
    }
    const init: Record<string, string> = {};
    for (const p of params) init[p.name] = p.defaultValue ?? "";
    setWfValues(init);
    setActiveWf(wf);
    if (params.some((p) => p.dynamicSource === "gitBranches" || p.dynamicSource === "gitTags" || p.dynamicSource === "changedFiles") && activeCwd) {
      void api.gitRefs(activeCwd).then(setWfRefs).catch(() => {});
    }
  };

  const items = useMemo(() => {
    const all: PaletteItem[] = [];

    if (effectiveMode === "workflows" || effectiveMode === "all") {
      all.push({
        id: "wf:create",
        label: t("workflow.new"),
        hint: "",
        icon: "plus",
        badge: t("workflow.badge"),
        run: () => app.openWorkflowEditor(),
      });
      for (const r of s.projectRecipes) {
        all.push({
          id: `recipe:${r.id}`,
          label: r.name,
          sub: r.command,
          badge: r.source,
          hint: "",
          icon: "play",
          run: () => app.session?.typeText(r.command + "\r"),
        });
      }
      for (const wf of app.allWorkflows()) {
        const badge = wf.source === "project" ? t("workflow.sourceProject") : wf.source === "builtin" ? t("workflow.sourceBuiltin") : t("workflow.sourcePersonal");
        all.push({
          id: `wf:${wf.id}`,
          label: wf.name,
          sub: wf.description || resolveCommandForPlatform(wf, s.platform, app.session?.profile.id),
          badge,
          hint: wf.runMode === "run" ? "↵" : "",
          icon: "sparkles",
          run: () => openWorkflowRunner(wf),
          secondaryAction:
            wf.source === "user"
              ? { icon: "pencil", title: t("workflow.edit"), run: () => app.openWorkflowEditor(wf) }
              : undefined,
        });
      }
    }

    if (effectiveMode === "history" || (effectiveMode === "all" && cleanQuery.length > 0)) {
      for (const h of historyHits) {
        all.push({
          id: `hist:${h.command}`,
          label: h.command,
          sub: h.cwd ? baseName(h.cwd) : undefined,
          badge: `${h.count}×`,
          hint: "",
          icon: "history",
          run: () => app.session?.typeText(h.command),
          secondaryAction: {
            icon: "sparkles",
            title: t("block.saveWorkflow"),
            run: () => app.saveCommandAsWorkflow(h.command),
          },
        });
      }
    }

    if (effectiveMode === "files") {
      for (const f of fileHits) {
        all.push({
          id: `file:${f.path}`,
          label: f.name,
          sub: f.relPath,
          badge: f.kind,
          hint: "",
          icon: f.kind === "dir" ? "folder" : "file-text",
          run: () => (f.kind === "dir" ? app.cdInActiveTerminal(f.path) : app.openPreview(f.path)),
        });
      }
    }

    if (effectiveMode === "all") {
      all.push({
        id: "ws:save",
        label: t("workspace.saveCurrent"),
        hint: "",
        icon: "layers",
        run: () => setSavingWorkspace(true),
      });
      for (const ws of s.workspaces) {
        all.push({
          id: `ws:${ws.id}`,
          label: t("workspace.open", { name: ws.name }),
          sub: ws.rootDir || undefined,
          badge: t("workspace.badge"),
          hint: "",
          icon: "layers",
          run: () => app.loadNamedWorkspace(ws),
        });
      }
      for (const a of ACTIONS) {
        if (/^goToTab[2-8]$/.test(a)) continue;
        all.push({
          id: a,
          label: tk(`action.${a}`),
          hint: display(bindings[a as ActionId], s.platform),
          icon: "command",
          run: () => void app.run(a),
        });
      }
      for (const p of s.settings.profiles) {
        all.push({
          id: `profile:${p.id}`,
          label: t("palette.newTabWith", { name: p.name }),
          hint: "",
          icon: p.icon,
          run: () => app.newTab(p.id),
        });
      }
      for (const host of s.sshHosts) {
        all.push({
          id: `ssh:${host}`,
          label: `SSH: ${host}`,
          badge: "ssh",
          hint: "",
          icon: "server",
          run: () => app.openSshTab(host),
        });
      }
      for (const th of app.allThemes()) {
        all.push({
          id: `theme:${th.id}`,
          label: t("palette.theme", { name: th.name }),
          hint: "",
          icon: "palette",
          run: () => app.updateSettings({ followSystem: false, theme: th.id }),
        });
      }
    }

    if (!cleanQuery) {
      return effectiveMode === "all" ? all.filter((x) => !x.id.startsWith("theme:") && !x.id.startsWith("ssh:")) : all;
    }
    return all
      .map((x) => ({
        x,
        score: Math.max(fuzzyScore(cleanQuery, x.label), x.sub ? fuzzyScore(cleanQuery, x.sub) - 1 : -1),
      }))
      .filter((r) => r.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((r) => r.x);
  }, [cleanQuery, effectiveMode, s.settings, s.platform, s.projectRecipes, s.userWorkflows, s.projectWorkflows, s.workspaces, s.sshHosts, historyHits, fileHits]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => setIndex(0), [cleanQuery, effectiveMode]);
  useLayoutEffect(() => {
    list.current?.querySelector(".palette-item.selected")?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const choose = (i: number) => {
    const item = items[i];
    if (!item) return;
    if (item.id === "ws:save" || item.id.startsWith("wf:")) {
      item.run();
      return;
    }
    app.closeOverlay();
    item.run();
  };

  // Inline Save Workspace prompt inside palette.
  if (savingWorkspace) {
    return (
      <div className="scrim" onMouseDown={() => app.closeOverlay()}>
        <div className="palette" role="dialog" aria-label={t("workspace.saveCurrent")} onMouseDown={(e) => e.stopPropagation()}>
          <div className="wf-runner">
            <div className="wf-runner-head">
              <strong>{t("workspace.saveCurrent")}</strong>
              <button className="icon-button sm" onClick={() => setSavingWorkspace(false)} aria-label={t("common.back")}>
                <Icon name="x" size={14} />
              </button>
            </div>
            <input
              autoFocus
              className="text full"
              value={workspaceName}
              placeholder={t("workspace.namePlaceholder")}
              onChange={(e) => setWorkspaceName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && workspaceName.trim()) {
                  app.saveNamedWorkspace(workspaceName);
                  app.closeOverlay();
                }
                if (e.key === "Escape") setSavingWorkspace(false);
              }}
            />
            <div className="dialog-buttons">
              <button className="button" onClick={() => setSavingWorkspace(false)}>{t("common.cancel")}</button>
              <button
                className="button primary"
                disabled={!workspaceName.trim()}
                onClick={() => {
                  app.saveNamedWorkspace(workspaceName);
                  app.closeOverlay();
                }}
              >
                {t("common.save")}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Inline Parameterized Workflow runner inside the Palette card.
  if (activeWf) {
    const params = effectiveParams(activeWf, s.platform, app.session?.profile.id);
    const tpl = resolveCommandForPlatform(activeWf, s.platform, app.session?.profile.id);
    const preview = renderTemplate(tpl, wfValues, params);
    const dynamicOptions = (p: WorkflowParam): string[] => {
      if (p.options?.length) return p.options;
      if (p.dynamicSource === "gitBranches") return wfRefs?.branches ?? [];
      if (p.dynamicSource === "gitTags") return wfRefs?.tags ?? [];
      if (p.dynamicSource === "changedFiles") return wfRefs?.changedFiles ?? [];
      return [];
    };
    const execute = (immediate?: boolean) => {
      const wf = activeWf;
      app.closeOverlay();
      void app.runWorkflow(wf, wfValues, immediate);
    };

    return (
      <div className="scrim" onMouseDown={() => app.closeOverlay()}>
        <div
          className="palette"
          role="dialog"
          aria-label={activeWf.name}
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Escape") setActiveWf(null);
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              execute(true);
            }
          }}
        >
          <div className="wf-runner">
            <div className="wf-runner-head">
              <div>
                <strong>{activeWf.name}</strong>
                {activeWf.description && <div className="hint">{activeWf.description}</div>}
              </div>
              <button className="icon-button sm" onClick={() => setActiveWf(null)} aria-label={t("common.back")}>
                <Icon name="x" size={14} />
              </button>
            </div>
            <pre className="dialog-detail wf-preview">{preview}</pre>
            <div className="wf-runner-fields">
              {params.map((p, idx) => {
                const opts = dynamicOptions(p);
                const listId = opts.length ? `wf-opt-${p.name}` : undefined;
                return (
                  <div key={p.name} className="wf-param-row">
                    <label htmlFor={`wfp-${p.name}`}>{p.label || p.name}</label>
                    <input
                      id={`wfp-${p.name}`}
                      autoFocus={idx === 0}
                      className="text mono"
                      list={listId}
                      value={wfValues[p.name] ?? ""}
                      placeholder={p.defaultValue || p.name}
                      onChange={(e) => setWfValues((v) => ({ ...v, [p.name]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) {
                          e.preventDefault();
                          execute();
                        }
                      }}
                    />
                    {listId && (
                      <datalist id={listId}>
                        {opts.map((o) => <option key={o} value={o} />)}
                      </datalist>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="dialog-buttons">
              <button className="button" onClick={() => setActiveWf(null)}>{t("common.back")}</button>
              <button className="button" onClick={() => execute(false)}>{t("workflow.insert")}</button>
              <button className="button primary" onClick={() => execute(true)}>
                <Icon name="play" size={12} /> {t("workflow.runNow")}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const tabs: { id: PaletteMode; label: string }[] = [
    { id: "all", label: t("palette.tabAll") },
    { id: "workflows", label: t("palette.tabWorkflows") },
    { id: "history", label: t("palette.tabHistory") },
    { id: "files", label: t("palette.tabFiles") },
  ];

  return (
    <div className="scrim" onMouseDown={() => app.closeOverlay()}>
      <div className="palette" role="dialog" aria-label={t("action.palette")} onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-tabs" role="tablist">
          {tabs.map((tb) => (
            <button
              key={tb.id}
              role="tab"
              aria-selected={effectiveMode === tb.id}
              className={"palette-tab" + (effectiveMode === tb.id ? " active" : "")}
              onClick={() => setMode(tb.id)}
            >
              {tb.label}
            </button>
          ))}
        </div>
        <input
          autoFocus
          className="palette-input"
          placeholder={t("palette.placeholder")}
          aria-label={t("palette.placeholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") setIndex((i) => Math.min(i + 1, Math.max(0, items.length - 1)));
            else if (e.key === "ArrowUp") setIndex((i) => Math.max(i - 1, 0));
            else if (e.key === "Enter") choose(index);
            else if (e.key === "Escape") app.closeOverlay();
            else return;
            e.preventDefault();
          }}
        />
        <div className="palette-list" ref={list} role="listbox">
          {items.length === 0 && (
            <div className="palette-empty">
              {effectiveMode === "files" && !cleanQuery ? t("palette.typeFile") : t("palette.none")}
            </div>
          )}
          {items.map((item, i) => (
            <div
              key={item.id}
              role="option"
              aria-selected={i === index}
              className={"palette-item" + (i === index ? " selected" : "")}
              onMouseMove={() => setIndex(i)}
              onClick={() => choose(i)}
            >
              <div className="palette-item-main">
                <Icon name={item.icon} size={14} className="muted" />
                <div className="palette-item-text">
                  <span>{item.label}</span>
                  {item.sub && <span className="palette-sub mono muted">{item.sub}</span>}
                </div>
              </div>
              <div className="palette-item-right">
                {item.badge && <span className="badge">{item.badge}</span>}
                {item.secondaryAction && (
                  <button
                    className="icon-button xs"
                    title={item.secondaryAction.title}
                    aria-label={item.secondaryAction.title}
                    onClick={(e) => {
                      e.stopPropagation();
                      item.secondaryAction!.run();
                    }}
                  >
                    <Icon name={item.secondaryAction.icon} size={12} />
                  </button>
                )}
                {item.hint && <kbd>{item.hint}</kbd>}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function DialogView() {
  const { dialog } = useApp();
  const ok = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => (dialog?.cancelFirst ? cancel : ok).current?.focus(), [dialog]);
  if (!dialog) return null;
  return (
    <div className="scrim" onMouseDown={() => dialog.resolve(false)}>
      <div
        className="dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") dialog.resolve(false);
        }}
      >
        <h2 id="dialog-title">{dialog.title}</h2>
        <p>{dialog.body}</p>
        {dialog.detail && <pre className="dialog-detail">{dialog.detail}</pre>}
        <div className="dialog-buttons">
          <button ref={cancel} className="button" onClick={() => dialog.resolve(false)}>
            {dialog.cancel ?? t("common.cancel")}
          </button>
          <button ref={ok} className={"button primary" + (dialog.danger ? " danger" : "")} onClick={() => dialog.resolve(true)}>
            {dialog.ok}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The confirmation before a delete (D51): Cancel has the focus, so a stray Enter never deletes. */
export function DeleteConfirmView() {
  const { deleteConfirm: c, platform } = useApp();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), [c]);
  if (!c) return null;
  const plan = c.plan;
  const windows = platform === "windows";
  const title = c.mode === "unresolved" ? t("delete.titleUnresolved") : t("delete.title", { name: plan?.name ?? "" });
  const counts = (): string => {
    if (!plan) return "";
    if (plan.kind === "file") return t("delete.isFile");
    if (plan.kind === "symlink") return t("delete.isLink");
    const files = t("delete.files", { count: plan.files });
    const folders = t("delete.folders", { count: plan.folders });
    return t(plan.truncated ? "delete.containsAtLeast" : "delete.contains", { files, folders });
  };
  return (
    <div className="scrim" onMouseDown={() => app.cancelDelete()}>
      <div
        className="dialog delete-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-title"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") app.cancelDelete();
        }}
      >
        <h2 id="delete-title">{title}</h2>
        {c.mode === "resolved" && plan && (
          <>
            <p>{counts()}</p>
            <pre className="dialog-detail">
              {t("delete.folderLabel", { path: plan.path })}
              {plan.firstFiles.length > 0 && "\n" + t("delete.firstFiles") + "\n" + plan.firstFiles.map((f) => "  " + f).join("\n")}
            </pre>
            <p className="delete-warning">{t(windows ? "delete.warningWindows" : "delete.warning")}</p>
          </>
        )}
        {c.mode === "unresolved" && (
          <>
            <p>{t("delete.unresolvedBody", { reason: tk(`delete.reason.${c.reason}`) })}</p>
            <pre className="dialog-detail">{t("delete.commandLabel", { line: c.shown })}</pre>
          </>
        )}
        <div className="dialog-buttons">
          <button ref={cancel} className="button" onClick={() => app.cancelDelete()}>
            {t("common.cancel")}
          </button>
          {c.mode === "resolved" && plan?.canTrash && (
            <button className="button" disabled={c.busy} onClick={() => void app.confirmTrash()}>
              {t(windows ? "delete.recycle" : "delete.trash")}
            </button>
          )}
          <button className="button primary danger" disabled={c.busy} onClick={() => app.confirmRun()}>
            {t("delete.permanent")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ContextMenu() {
  const { menu } = useApp();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!menu || !ref.current) return setPos(null);
    const r = ref.current.getBoundingClientRect();
    setPos({ left: Math.max(4, Math.min(menu.x, innerWidth - r.width - 4)), top: Math.max(4, Math.min(menu.y, innerHeight - r.height - 4)) });
  }, [menu]);
  if (!menu) return null;
  const grid = menu.items.every((i) => i !== "separator" && (i.label.startsWith("icon:") || i.label.startsWith("color:")));
  return (
    <div className="menu-catcher" onMouseDown={() => app.showMenu(null)} onContextMenu={(e) => { e.preventDefault(); app.showMenu(null); }}>
      <div
        ref={ref}
        className={"menu" + (grid ? " grid" : "")}
        role="menu"
        style={{ left: pos?.left ?? menu.x, top: pos?.top ?? menu.y, visibility: pos ? "visible" : "hidden" }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {menu.items.map((item, i) => {
          if (item === "separator") return <div key={i} className="menu-separator" role="separator" />;
          const choose = () => {
            app.showMenu(null);
            item.run();
            app.focusSoon();
          };
          if (item.label.startsWith("icon:")) {
            const name = item.label.slice(5);
            return (
              <button key={i} className="menu-cell" role="menuitem" aria-label={name} onClick={choose}>
                <Icon name={name} size={16} />
              </button>
            );
          }
          if (item.label.startsWith("color:")) {
            const c = item.label.slice(6);
            return (
              <button key={i} className="menu-cell" role="menuitem" aria-label={c || t("tab.noColor")} onClick={choose}>
                <span className="swatch" style={{ background: c || "transparent" }} />
              </button>
            );
          }
          return (
            <button key={i} className={"menu-item" + (item.danger ? " danger" : "")} role="menuitem" onClick={choose}>
              <span>{item.label}</span>
              {item.shortcut && <kbd>{item.shortcut}</kbd>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function Notices() {
  const s = useApp();
  const u = useUpdates();
  return (
    <div className="notices">
      {s.fileBroken && (
        <div className="notice warn" role="status">
          <Icon name="triangle-alert" size={14} />
          <span>{t("notice.fileBroken")}</span>
          <button className="link" onClick={() => void app.run("openSettingsFile")}>{t("action.openSettingsFile")}</button>
        </div>
      )}
      {!s.fileBroken && s.problems.length > 0 && (
        <div className="notice warn" role="status">
          <Icon name="triangle-alert" size={14} />
          <span>{t("notice.problems", { names: s.problems.join(", ") })}</span>
          <button className="link" onClick={() => app.updateSettings({})}>{t("notice.fix")}</button>
        </div>
      )}
      {app.updates.showBanner() && u.available && (
        <div className="notice" role="status">
          <Icon name="download" size={14} />
          <span>{t("common.appUpdate.available", { version: u.available.version })}</span>
          <button className="link" onClick={() => app.openOverlay("settings", "updates")}>{t("notice.seeUpdate")}</button>
          <button className="link" onClick={() => app.updates.dismiss()}>{t("common.appUpdate.later")}</button>
        </div>
      )}
      {s.toast && (
        <div className="toast" role="status">
          {s.toast}
        </div>
      )}
    </div>
  );
}

export function useUpdates() {
  return useSyncExternalStore(app.updates.subscribe, app.updates.getState);
}
