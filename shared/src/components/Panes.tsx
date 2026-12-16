import { useLayoutEffect, useRef } from "react";
import { app, type Tab } from "../lib/app.ts";
import { useApp } from "../lib/useApp.ts";
import { splitClass, dividerClass, type Node, type Split } from "../lib/layout.ts";
import { baseName } from "../lib/text.ts";
import { SearchBar } from "./SearchBar.tsx";
import { BlockBar } from "./BlockBar.tsx";
import { AutocompleteOverlay } from "./AutocompleteOverlay.tsx";
import { CommandComposer } from "./CommandComposer.tsx";
import { Icon } from "./Icon.tsx";
import { t } from "../lib/i18n.ts";

/** Every tab's panes; only the active tab is shown, so the others keep their terminals. */
export function Workspace() {
  const s = useApp();
  const activeTab = app.tab;
  return (
    <div className="workspace">
      {activeTab?.broadcast && (
        <div className="broadcast-banner" role="status">
          <Icon name="radio" size={13} />
          <span>{t("broadcast.banner")}</span>
          <button className="link" onClick={() => app.toggleBroadcast()}>{t("broadcast.stop")}</button>
        </div>
      )}
      <div className="workspace-body">
        {s.tabs.map((tab) => (
          <div
            key={tab.id}
            className={"tab-panes" + (tab.broadcast ? " broadcasting" : "")}
            style={{ display: tab.id === s.activeTab ? "flex" : "none" }}
          >
            <PaneNode tab={tab} node={tab.zoomed ? { type: "leaf", id: tab.zoomed } : tab.root} visible={tab.id === s.activeTab} />
          </div>
        ))}
      </div>
      <CommandComposer />
    </div>
  );
}

function PaneNode({ tab, node, visible }: { tab: Tab; node: Node; visible: boolean }) {
  if (node.type === "leaf") return <Pane tab={tab} id={node.id} visible={visible} />;
  return <SplitView tab={tab} node={node} visible={visible} />;
}

function SplitView({ tab, node, visible }: { tab: Tab; node: Split; visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const row = node.direction === "row";

  const startDrag = (i: number, e: React.PointerEvent) => {
    e.preventDefault();
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const total = row ? box.width : box.height;
    const start = row ? e.clientX : e.clientY;
    const sizes = [...node.sizes];
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const delta = ((row ? ev.clientX : ev.clientY) - start) / total;
      const next = [...sizes];
      const d = Math.max(-(sizes[i] - 0.08), Math.min(delta, sizes[i + 1] - 0.08));
      next[i] += d;
      next[i + 1] -= d;
      app.setSizes(tab.id, node.id, next);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      app.focusSoon();
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  return (
    <div ref={ref} className={splitClass(node.direction)}>
      {node.children.map((child, i) => (
        <div key={child.id} className="split-cell" style={{ flexGrow: node.sizes[i], flexBasis: 0 }}>
          <PaneNode tab={tab} node={child} visible={visible} />
          {i < node.children.length - 1 && <div className={dividerClass(node.direction)} onPointerDown={(e) => startDrag(i, e)} />}
        </div>
      ))}
    </div>
  );
}

function Pane({ tab, id, visible }: { tab: Tab; id: string; visible: boolean }) {
  const s = useApp();
  void s.revision;
  const host = useRef<HTMLDivElement>(null);
  const session = app.sessions.get(id);
  const active = tab.active === id;
  const many = tab.root.type === "split" && !tab.zoomed;
  const showHeader = many && s.settings.paneMiniHeaders && session;

  useLayoutEffect(() => {
    const el = host.current;
    if (!el || !session) return;
    session.attach(el, visible);
    return () => session.detach(el);
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    session?.setVisible(visible);
  }, [session, visible]);

  return (
    <div
      className={"pane" + (active ? " active" : "") + (many ? " many" : "") + (tab.broadcast ? " broadcast" : "")}
      data-pane={id}
      onMouseDown={() => app.focusPane(id)}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("text/plain")) e.preventDefault();
      }}
      onDrop={(e) => {
        const text = e.dataTransfer.getData("text/plain");
        if (text) {
          e.preventDefault();
          app.focusPane(id);
          app.insertPathInActiveTerminal(text);
        }
      }}
    >
      {showHeader && (
        <div className="pane-header" onMouseDown={(e) => e.stopPropagation()}>
          <span className="pane-header-title mono" title={session.cwd || session.profile.name}>
            <Icon name={session.profile.icon} size={11} />
            <span>{session.cwd ? baseName(session.cwd) : session.profile.name}</span>
            {session.incognito && <span className="badge">{t("pane.incognitoBadge")}</span>}
          </span>
          <div className="pane-header-actions">
            <button className="icon-button xs" title={t("action.splitRight")} aria-label={t("action.splitRight")} onClick={() => { app.focusPane(id); void app.split("row"); }}>
              <Icon name="columns-2" size={11} />
            </button>
            <button className="icon-button xs" title={t("action.zoomPane")} aria-label={t("action.zoomPane")} onClick={() => { app.focusPane(id); void app.run("zoomPane"); }}>
              <Icon name="maximize-2" size={11} />
            </button>
            <button className="icon-button xs" title={t("action.closePane")} aria-label={t("action.closePane")} onClick={() => void app.closePane(id)}>
              <Icon name="x" size={11} />
            </button>
          </div>
        </div>
      )}
      <div className="pane-stage">
        <div ref={host} className="pane-host" />
        {session && !session.hasOutput && !session.exited && (
          <div className="pane-starting" aria-live="polite">
            {t("pane.starting", { name: session.profile.name })}
          </div>
        )}
        {active && tab.id === s.activeTab && session && <AutocompleteOverlay session={session} />}
        {active && tab.id === s.activeTab && session && s.settings.commandBlocksEnabled && !s.searching && (
          <BlockBar session={session} />
        )}
        {active && s.searching && tab.id === s.activeTab && session && <SearchBar session={session} />}
      </div>
    </div>
  );
}
