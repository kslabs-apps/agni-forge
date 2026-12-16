// Quick File Preview panel (lazy-loaded): lightweight syntax-tinted text preview with
// line-number jump (for both Project Folder Tree and clickable file:line:col diagnostics),
// inline image preview, and binary metadata + SHA-256 display.

import { useEffect, useMemo, useRef, useState } from "react";
import { formatBytes } from "ks-utility";
import { app } from "../lib/app.ts";
import { useApp } from "../lib/useApp.ts";
import { api, type FilePreviewData } from "../lib/tauri.ts";
import { tokenizeLine } from "../lib/syntaxTint.ts";
import { baseName } from "../lib/text.ts";
import { errorText, t } from "../lib/i18n.ts";
import { Icon } from "./Icon.tsx";

export default function FilePreview() {
  const { preview } = useApp();
  const [data, setData] = useState<FilePreviewData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const targetLineRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!preview) return;
    if (data && data.path === preview.path) return;
    setData(null);
    setErr(null);
    let alive = true;
    void api
      .treeReadPreview(preview.path)
      .then((res) => {
        if (alive) setData(res);
      })
      .catch((e) => {
        if (alive) setErr(errorText(e));
      });
    return () => {
      alive = false;
    };
  }, [preview]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (data?.kind === "text" && preview?.line) {
      const id = requestAnimationFrame(() => {
        targetLineRef.current?.scrollIntoView({ block: "center" });
      });
      return () => cancelAnimationFrame(id);
    }
  }, [data, preview?.line]);

  const lines = useMemo(() => (data?.kind === "text" ? data.content.split(/\r?\n/) : []), [data]);

  if (!preview) return null;

  return (
    <div className="scrim" onMouseDown={() => app.closePreview()}>
      <div className="preview-modal" role="dialog" aria-modal="true" aria-label={baseName(preview.path)} onMouseDown={(e) => e.stopPropagation()}>
        <div className="preview-head">
          <div className="preview-title">
            <Icon name="file-text" size={15} />
            <strong>{baseName(preview.path)}</strong>
            <span className="muted mono preview-path" title={preview.path}>{preview.path}</span>
          </div>
          <div className="preview-actions">
            {data && <span className="badge">{formatBytes(data.size)}</span>}
            {data?.kind === "text" && (
              <button
                className="button"
                onClick={() => {
                  const sel = window.getSelection()?.toString();
                  const text = sel && sel.length > 0 ? sel : data.content;
                  void api.clipboardWrite(text).then(() => app.showToast(t("toast.snippetCopied")));
                }}
              >
                <Icon name="copy" size={13} /> {t("preview.copySnippet")}
              </button>
            )}
            <button
              className="button"
              onClick={() => void api.clipboardWrite(preview.path).then(() => app.showToast(t("toast.pathCopied")))}
            >
              <Icon name="copy" size={13} /> {t("tree.copyPath")}
            </button>
            <button
              className="button"
              onClick={() => void api.openPath(preview.path).catch((e) => app.showToast(errorText(e)))}
            >
              <Icon name="external-link" size={13} /> {t("tree.openDefault")}
            </button>
            <button
              className="icon-button"
              aria-label={t("common.close")}
              onClick={() => app.closePreview()}
            >
              <Icon name="x" />
            </button>
          </div>
        </div>

        <div className="preview-body">
          {err && <div className="preview-empty">{err}</div>}
          {!err && !data && <div className="preview-empty">{t("common.loading")}</div>}
          {data?.kind === "image" && (
            <div className="preview-image-wrap">
              <img src={`data:${data.mime};base64,${data.content}`} alt={baseName(data.path)} />
            </div>
          )}
          {data?.kind === "binary" && (
            <div className="preview-binary">
              <p>{t("preview.binary")}</p>
              <div className="mono muted">SHA-256: {data.sha256}</div>
            </div>
          )}
          {data?.kind === "text" && (
            <div className="preview-code mono">
              {data.truncated && <div className="preview-note">{t("preview.truncated")}</div>}
              {lines.map((line, i) => {
                const ln = i + 1;
                const isTarget = preview.line === ln;
                const tokens = tokenizeLine(line, data.extension);
                return (
                  <div key={i} ref={isTarget ? targetLineRef : undefined} className={"code-line" + (isTarget ? " target" : "")}>
                    <span className="code-ln">{ln}</span>
                    <span className="code-text">
                      {tokens.length === 0 ? " " : tokens.map((tk, ti) => (
                        <span key={ti} className={tk.kind === "plain" ? undefined : `tok-${tk.kind}`}>{tk.text}</span>
                      ))}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
