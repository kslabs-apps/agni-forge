import { useEffect, useMemo, useRef, useState } from "react";
import { app } from "../lib/app.ts";
import { useApp } from "../lib/useApp.ts";
import * as L from "../lib/layout.ts";
import type { Session } from "../lib/session.ts";
import { t } from "../lib/i18n.ts";
import { Icon } from "./Icon.tsx";

export function SearchBar({ session }: { session: Session }) {
  const s = useApp();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(() => session.term.getSelection().split("\n")[0] ?? "");
  const [opts, setOpts] = useState({ caseSensitive: false, wholeWord: false, regex: false });
  const [result, setResult] = useState({ index: -1, count: 0 });

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
    session.watchSearch((index, count) => setResult({ index, count }));
    return () => session.watchSearch(null);
  }, [session]);

  useEffect(() => {
    session.find(query, opts);
  }, [query, opts, session]);

  const multiPaneHits = useMemo(() => {
    if (!s.searchAllPanes || !query) return [];
    const out: { tabId: string; tabTitle: string; paneId: string; line: number; text: string }[] = [];
    for (const tab of s.tabs) {
      const title = app.tabTitle(tab);
      for (const pid of L.leaves(tab.root)) {
        const sess = app.sessions.get(pid);
        if (!sess) continue;
        for (const hit of sess.searchBufferLines(query, opts, 10)) {
          out.push({ tabId: tab.id, tabTitle: title, paneId: pid, line: hit.line, text: hit.text });
        }
      }
    }
    return out.slice(0, 60);
  }, [s.searchAllPanes, s.tabs, s.revision, query, opts]);

  const toggle = (k: keyof typeof opts) => setOpts((o) => ({ ...o, [k]: !o[k] }));
  const status = !query
    ? ""
    : s.searchAllPanes
      ? t("search.many", { count: multiPaneHits.length })
      : result.count === 0
        ? t("search.none")
        : result.index >= 0
          ? t("search.count", { index: result.index + 1, count: result.count })
          : t("search.many", { count: result.count });

  return (
    <div className="search-wrap" onMouseDown={(e) => e.stopPropagation()}>
      <div className="searchbar" role="search">
        <Icon name="search" size={14} className="muted" />
        <input
          ref={input}
          value={query}
          placeholder={t("search.placeholder")}
          aria-label={t("search.placeholder")}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") session.find(query, opts, e.shiftKey);
            if (e.key === "Escape") app.setSearching(false);
          }}
        />
        <span className="search-status" aria-live="polite">{status}</span>
        <button
          className={"toggle" + (s.searchAllPanes ? " on" : "")}
          title={t("search.allPanes")}
          aria-label={t("search.allPanes")}
          aria-pressed={s.searchAllPanes}
          onClick={() => app.setSearching(true, !s.searchAllPanes)}
        >
          <Icon name="layers" size={14} />
        </button>
        <button className={"toggle" + (opts.caseSensitive ? " on" : "")} title={t("search.case")} aria-label={t("search.case")} aria-pressed={opts.caseSensitive} onClick={() => toggle("caseSensitive")}>
          <Icon name="case-sensitive" size={15} />
        </button>
        <button className={"toggle" + (opts.wholeWord ? " on" : "")} title={t("search.word")} aria-label={t("search.word")} aria-pressed={opts.wholeWord} onClick={() => toggle("wholeWord")}>
          <Icon name="whole-word" size={15} />
        </button>
        <button className={"toggle" + (opts.regex ? " on" : "")} title={t("search.regex")} aria-label={t("search.regex")} aria-pressed={opts.regex} onClick={() => toggle("regex")}>
          <Icon name="regex" size={15} />
        </button>
        <button className="icon-button" title={t("search.prev")} aria-label={t("search.prev")} onClick={() => session.find(query, opts, true)}>
          <Icon name="arrow-up" size={14} />
        </button>
        <button className="icon-button" title={t("search.next")} aria-label={t("search.next")} onClick={() => session.find(query, opts)}>
          <Icon name="arrow-down" size={14} />
        </button>
        <button className="icon-button" title={t("common.close")} aria-label={t("common.close")} onClick={() => app.setSearching(false)}>
          <Icon name="x" size={14} />
        </button>
      </div>
      {s.searchAllPanes && query && (
        <div className="search-results" role="listbox">
          {multiPaneHits.length === 0 && <div className="palette-empty">{t("search.none")}</div>}
          {multiPaneHits.map((h, i) => (
            <button
              key={`${h.paneId}:${h.line}:${i}`}
              className="search-hit-row"
              onClick={() => {
                app.focusPane(h.paneId);
                app.sessions.get(h.paneId)?.term.scrollToLine(Math.max(0, h.line - 2));
              }}
            >
              <span className="badge">{h.tabTitle}</span>
              <span className="mono search-hit-line">{h.text}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
