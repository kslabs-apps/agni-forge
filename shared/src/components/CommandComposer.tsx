// Optional Rich Multi-line Command Composer drawer (Cmd+I / Ctrl+Shift+I):
// compose and edit multi-line commands or pipelines with full mouse/cursor editing,
// then Insert, Run, or Save as Workflow.

import { useEffect, useRef, useState } from "react";
import { app } from "../lib/app.ts";
import { useApp } from "../lib/useApp.ts";
import { t } from "../lib/i18n.ts";
import { Icon } from "./Icon.tsx";

export function CommandComposer() {
  const s = useApp();
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (s.composerOpen) ref.current?.focus();
  }, [s.composerOpen]);

  if (!s.composerOpen) return null;

  const send = (runNow: boolean) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const single = trimmed.replace(/\r?\n/g, " \\\n");
    app.session?.typeText(runNow ? single + "\r" : single);
    setText("");
    app.toggleComposer(false);
  };

  return (
    <div className="composer" onMouseDown={(e) => e.stopPropagation()}>
      <div className="composer-head">
        <span className="composer-title">
          <Icon name="terminal" size={13} /> {t("composer.title")}
        </span>
        <div className="composer-actions">
          <button
            className="button sm"
            disabled={!text.trim()}
            onClick={() => {
              app.toggleComposer(false);
              app.saveCommandAsWorkflow(text.trim());
            }}
          >
            <Icon name="sparkles" size={12} /> {t("block.saveWorkflow")}
          </button>
          <button className="button sm" disabled={!text.trim()} onClick={() => send(false)}>
            {t("workflow.insert")}
          </button>
          <button className="button sm primary" disabled={!text.trim()} onClick={() => send(true)}>
            <Icon name="play" size={12} /> {t("workflow.runNow")}
          </button>
          <button className="icon-button sm" aria-label={t("common.close")} onClick={() => app.toggleComposer(false)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      </div>
      <textarea
        ref={ref}
        className="composer-input mono"
        rows={3}
        value={text}
        placeholder={t("composer.placeholder")}
        aria-label={t("composer.placeholder")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            app.toggleComposer(false);
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            send(true);
          }
        }}
      />
    </div>
  );
}
