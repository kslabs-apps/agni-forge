// Interactive Command Block bar: shows the latest (or navigated) completed command block's
// exit badge, execution time, fold/collapse summary, and 1-click actions (Copy Command,
// Copy Output, Re-run, Save as Workflow, Jump Error).

import { useState } from "react";
import { app } from "../lib/app.ts";
import type { Session } from "../lib/session.ts";
import { api } from "../lib/tauri.ts";
import { formatDuration } from "../lib/blocks.ts";
import { t } from "../lib/i18n.ts";
import { Icon } from "./Icon.tsx";

export function BlockBar({ session }: { session: Session }) {
  const blocks = session.blocks;
  const [offsetFromEnd, setOffsetFromEnd] = useState(0);
  if (blocks.length === 0) return null;

  const idx = Math.max(0, blocks.length - 1 - Math.min(offsetFromEnd, blocks.length - 1));
  const blk = blocks[idx];
  const ok = blk.exitCode === 0;
  const dur = formatDuration(blk.finishedAt - blk.startedAt);
  const errorLine = !ok ? (blk.errorAnchors[0] ?? blk.errorLine ?? blk.promptLine) : null;
  const foldedSummary = blk.folded ? session.getBlockPreviewLines(blk.id) : null;

  return (
    <div className="block-wrap" onMouseDown={(e) => e.stopPropagation()}>
      <div className={"block-pill" + (ok ? " ok" : " fail") + (blk.folded ? " folded" : "")}>
        {ok ? (
          <span className="block-status ok" title="exit 0">
            <Icon name="check" size={12} />
          </span>
        ) : (
          <button
            className="block-status-btn fail"
            title={t("block.jumpError")}
            aria-label={t("block.jumpError")}
            onClick={() => errorLine !== null && session.jumpToLine(errorLine)}
          >
            <Icon name="triangle-alert" size={12} />
            <span>{blk.exitCode}</span>
          </button>
        )}
        {blk.command && (
          <span
            className="block-cmd mono"
            title={blk.command}
            onClick={() => session.term.scrollToLine(Math.max(0, blk.promptLine))}
          >
            {blk.command}
          </span>
        )}
        {dur && <span className="block-dur muted">{dur}</span>}
        {blk.lineCount > 0 && (
          <span className="block-lines muted" title={t("block.linesBadge", { count: blk.lineCount })}>
            {blk.lineCount}L
          </span>
        )}
        <div className="block-actions">
          {blocks.length > 1 && (
            <>
              <button
                className="icon-button xs"
                title={t("action.prevPrompt")}
                aria-label={t("action.prevPrompt")}
                disabled={idx === 0}
                onClick={() => {
                  const nextIdx = Math.max(0, idx - 1);
                  setOffsetFromEnd(blocks.length - 1 - nextIdx);
                  session.term.scrollToLine(Math.max(0, blocks[nextIdx].promptLine));
                }}
              >
                <Icon name="arrow-up" size={12} />
              </button>
              <button
                className="icon-button xs"
                title={t("action.nextPrompt")}
                aria-label={t("action.nextPrompt")}
                disabled={idx === blocks.length - 1}
                onClick={() => {
                  const nextIdx = Math.min(blocks.length - 1, idx + 1);
                  setOffsetFromEnd(blocks.length - 1 - nextIdx);
                  session.term.scrollToLine(Math.max(0, blocks[nextIdx].promptLine));
                }}
              >
                <Icon name="arrow-down" size={12} />
              </button>
            </>
          )}
          {blk.lineCount > 0 && (
            <button
              className={"icon-button xs" + (blk.folded ? " active" : "")}
              title={t(blk.folded ? "block.expand" : "block.collapse")}
              aria-label={t(blk.folded ? "block.expand" : "block.collapse")}
              aria-expanded={!blk.folded}
              onClick={() => session.toggleBlockFold(blk.id)}
            >
              <Icon name={blk.folded ? "chevrons-up-down" : "chevrons-down-up"} size={12} />
            </button>
          )}
          {blk.command && (
            <button
              className="icon-button xs"
              title={t("block.copyCommand")}
              aria-label={t("block.copyCommand")}
              onClick={() => void api.clipboardWrite(blk.command).then(() => app.showToast(t("toast.commandCopied")))}
            >
              <Icon name="terminal" size={12} />
            </button>
          )}
          <button
            className="icon-button xs"
            title={t("block.copyOutput")}
            aria-label={t("block.copyOutput")}
            onClick={() => {
              const out = session.getBlockOutput(blk.id);
              void api.clipboardWrite(out).then(() => app.showToast(t("toast.outputCopied")));
            }}
          >
            <Icon name="copy" size={12} />
          </button>
          {blk.command && (
            <>
              <button
                className="icon-button xs"
                title={t("block.rerun")}
                aria-label={t("block.rerun")}
                onClick={() => session.typeText(blk.command + "\r")}
              >
                <Icon name="play" size={12} />
              </button>
              <button
                className="icon-button xs"
                title={t("block.saveWorkflow")}
                aria-label={t("block.saveWorkflow")}
                onClick={() => app.saveCommandAsWorkflow(blk.command)}
              >
                <Icon name="sparkles" size={12} />
              </button>
            </>
          )}
        </div>
      </div>

      {blk.folded && foldedSummary && (
        <div className="block-folded-card" role="region" aria-label={t("block.foldedSummary", { count: blk.lineCount })}>
          <div className="block-folded-head">
            <span className="muted">{t("block.foldedSummary", { count: blk.lineCount })}</span>
            <button className="link" onClick={() => session.toggleBlockFold(blk.id)}>
              {t("block.expand")}
            </button>
          </div>
          {(foldedSummary.head.length > 0 || foldedSummary.tail.length > 0) && (
            <pre className="block-folded-preview mono">
              {[
                ...foldedSummary.head,
                ...(foldedSummary.hiddenCount > 0 ? [`… ${foldedSummary.hiddenCount} …`] : []),
                ...foldedSummary.tail,
              ].join("\n")}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
