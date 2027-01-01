import { useEffect, useMemo, useRef, useState } from "react";
import { app } from "../lib/app.ts";
import { useApp } from "../lib/useApp.ts";
import { api } from "../lib/tauri.ts";
import { t, tk } from "../lib/i18n.ts";
import { display, effectiveBindings } from "../lib/keys.ts";
import { commandFor, filterCheats, moveSelection } from "../lib/cheatSheet.ts";
import enText from "../locales/en.json";
import { Icon } from "./Icon.tsx";

const EN = enText as unknown as Record<string, string>;

/** Offline command cheat-sheet: a live filter, arrows to choose, Enter to copy, Esc to close. */
export default function CheatSheet() {
  const s = useApp();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const items = useMemo(
    () => filterCheats(query, s.platform, (id, lang) => (lang === "en" ? EN[`cheat.${id}`] ?? "" : tk(`cheat.${id}`))),
    [query, s.platform],
  );
  const bound = effectiveBindings(s.settings.keybindings, s.platform).cheatSheet;

  useEffect(() => setIndex(0), [query]);
  useEffect(() => {
    list.current?.querySelector(".cheat-item.selected")?.scrollIntoView({ block: "nearest" });
  }, [index, items]);

  const choose = (i: number) => {
    const e = items[i];
    if (!e) return;
    const command = commandFor(e, s.platform);
    void api.clipboardWrite(command);
    app.showToast(t("cheat.copied", { command }));
    app.closeOverlay();
  };

  return (
    <div className="scrim" onMouseDown={() => app.closeOverlay()}>
      <div className="palette cheat" role="dialog" aria-label={t("cheat.title")} onMouseDown={(e) => e.stopPropagation()}>
        <div className="cheat-head">
          <Icon name="keyboard" size={14} />
          <span>{t("cheat.title")}</span>
          {bound && <kbd className="cheat-key">{display(bound, s.platform)}</kbd>}
        </div>
        <input
          autoFocus
          className="palette-input"
          placeholder={t("cheat.placeholder")}
          aria-label={t("cheat.placeholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") setIndex((i) => moveSelection(i, 1, items.length));
            else if (e.key === "ArrowUp") setIndex((i) => moveSelection(i, -1, items.length));
            else if (e.key === "Enter") choose(index);
            else if (e.key === "Escape") app.closeOverlay();
            else return;
            e.preventDefault();
          }}
        />
        <div className="palette-list" ref={list} role="listbox" aria-label={t("cheat.title")}>
          {items.length === 0 && <div className="palette-empty">{t("cheat.none")}</div>}
          {items.map((e, i) => (
            <div
              key={e.id}
              role="option"
              aria-selected={i === index}
              className={"cheat-item" + (i === index ? " selected" : "")}
              onMouseMove={() => setIndex(i)}
              onClick={() => choose(i)}
            >
              <code className="cheat-cmd">{commandFor(e, s.platform)}</code>
              <span className="cheat-desc">{tk(`cheat.${e.id}`)}</span>
            </div>
          ))}
        </div>
        <div className="cheat-foot">{t("cheat.hint")}</div>
      </div>
    </div>
  );
}
