// Workflow Editor modal (lazy-loaded): create, edit, auto-parameterize, and save
// parameterized workflows (`{{param}}`) to `workflows.json`.

import { useMemo, useState } from "react";
import { app } from "../lib/app.ts";
import { useApp } from "../lib/useApp.ts";
import { extractParamNames, type Workflow, type WorkflowCategory, type WorkflowParam } from "../lib/workflows.ts";
import { t } from "../lib/i18n.ts";
import { Icon } from "./Icon.tsx";

const CATEGORIES: WorkflowCategory[] = ["git", "dev", "files", "network", "process", "containers", "custom"];

export default function WorkflowEditor() {
  const s = useApp();
  const initial = s.editingWorkflow;
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [category, setCategory] = useState<WorkflowCategory>(initial?.category ?? "custom");
  const [command, setCommand] = useState(initial?.command ?? "");
  const [tagsText, setTagsText] = useState((initial?.tags ?? []).join(", "));
  const [runMode, setRunMode] = useState<"insert" | "run">(initial?.runMode ?? "insert");
  const [confirmBeforeRun, setConfirmBeforeRun] = useState(initial?.confirmBeforeRun ?? false);
  const [defaults, setDefaults] = useState<Record<string, string>>(() =>
    Object.fromEntries((initial?.params ?? []).map((p) => [p.name, p.defaultValue ?? ""])),
  );

  const paramNames = useMemo(() => extractParamNames(command), [command]);

  if (!initial) return null;

  const save = () => {
    if (!name.trim() || !command.trim()) return;
    const prevByName = new Map(initial.params.map((p) => [p.name, p]));
    const params: WorkflowParam[] = paramNames.map((pn) => ({
      ...(prevByName.get(pn) ?? { name: pn }),
      name: pn,
      defaultValue: defaults[pn] ?? "",
      required: true,
    }));
    const wf: Workflow = {
      ...initial,
      name: name.trim().slice(0, 80),
      description: description.trim().slice(0, 200),
      category,
      tags: tagsText
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
        .slice(0, 12),
      command: command.trim(),
      params,
      runMode,
      confirmBeforeRun,
      source: "user",
    };
    app.saveWorkflow(wf);
  };

  return (
    <div className="scrim" onMouseDown={() => app.closeOverlay()}>
      <div
        className="dialog workflow-editor"
        role="dialog"
        aria-modal="true"
        aria-label={t("workflow.editorTitle")}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") app.closeOverlay();
        }}
      >
        <div className="wf-editor-head">
          <h2>{t("workflow.editorTitle")}</h2>
          <button className="icon-button" aria-label={t("common.close")} onClick={() => app.closeOverlay()}>
            <Icon name="x" />
          </button>
        </div>

        <div className="wf-field">
          <label htmlFor="wf-name">{t("profile.name")}</label>
          <input id="wf-name" autoFocus className="text full" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("workflow.namePlaceholder")} />
        </div>

        <div className="wf-field">
          <label htmlFor="wf-cmd">{t("workflow.command")}</label>
          <textarea
            id="wf-cmd"
            className="text mono full"
            rows={3}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder="git rebase -i HEAD~{{commits}}"
          />
          <span className="hint">{t("workflow.paramHint")}</span>
        </div>

        {paramNames.length > 0 && (
          <div className="wf-params-box">
            <div className="wf-params-title">{t("workflow.parameters")}</div>
            {paramNames.map((pn) => (
              <div key={pn} className="wf-param-row">
                <code className="mono">{`{{${pn}}}`}</code>
                <input
                  className="text"
                  placeholder={t("workflow.defaultValue")}
                  value={defaults[pn] ?? ""}
                  onChange={(e) => setDefaults((d) => ({ ...d, [pn]: e.target.value }))}
                />
              </div>
            ))}
          </div>
        )}

        <div className="wf-grid">
          <div className="wf-field">
            <label htmlFor="wf-cat">{t("workflow.category")}</label>
            <select id="wf-cat" value={category} onChange={(e) => setCategory(e.target.value as WorkflowCategory)}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div className="wf-field">
            <label htmlFor="wf-mode">{t("workflow.runMode")}</label>
            <select id="wf-mode" value={runMode} onChange={(e) => setRunMode(e.target.value as "insert" | "run")}>
              <option value="insert">{t("workflow.modeInsert")}</option>
              <option value="run">{t("workflow.modeRun")}</option>
            </select>
          </div>
        </div>

        <div className="wf-field">
          <label htmlFor="wf-desc">{t("workflow.description")}</label>
          <input id="wf-desc" className="text full" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>

        <div className="wf-field">
          <label htmlFor="wf-tags">{t("workflow.tags")}</label>
          <input id="wf-tags" className="text full" value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="git, deploy, docker" />
        </div>

        <label className="wf-check">
          <input type="checkbox" checked={confirmBeforeRun} onChange={(e) => setConfirmBeforeRun(e.target.checked)} />
          <span>{t("workflow.confirmOption")}</span>
        </label>

        <div className="dialog-buttons">
          <button className="button" onClick={() => app.closeOverlay()}>{t("common.cancel")}</button>
          <button className="button primary" disabled={!name.trim() || !command.trim()} onClick={save}>{t("common.save")}</button>
        </div>
      </div>
    </div>
  );
}
