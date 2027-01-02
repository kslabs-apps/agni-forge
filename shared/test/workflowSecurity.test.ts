// issue: FG-040
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildWorkflowPlan,
  executeWorkflow,
  formatWorkflowPlanDetail,
  hasDestructiveWorkflowStep,
  isDestructiveCommand,
  workflowHasLineBreak,
  workflowTrustKey,
  type PlannedWorkflowStep,
  type Workflow,
} from "../src/lib/workflows.ts";

function makeHarness(root = "/repo/demo") {
  const typed: string[] = [];
  const stepsRun: PlannedWorkflowStep[] = [];
  const toasts: string[] = [];
  const dialogs: { title: string; body: string; detail?: string; danger?: boolean }[] = [];
  const trustedRoots = new Set<string>();
  let confirmAnswer = true;
  const run = (wf: Workflow, values: Record<string, string> = {}, immediateOverride?: boolean) =>
    executeWorkflow({
      wf,
      values,
      platform: "macos",
      shellId: "zsh",
      projectRoot: root,
      trustedRoots,
      immediateOverride,
      confirm: async (d) => {
        dialogs.push({ title: d.title, body: d.body, detail: d.detail, danger: d.danger });
        return confirmAnswer;
      },
      toast: (msg) => {
        toasts.push(msg);
      },
      typeText: (text) => {
        typed.push(text);
      },
      runStep: (step) => {
        stepsRun.push(step);
      },
      texts: {
        trustTitle: "Run project workflow?",
        trustBody: (folder) => `From ${folder}`,
        trustOk: "Trust and run",
        confirmTitle: "Run this command?",
        confirmBody: "Check carefully",
        runNow: "Run",
        insertNewlineRefused: "Line breaks refused",
      },
    });
  return {
    run,
    typed,
    stepsRun,
    toasts,
    dialogs,
    trustedRoots,
    setConfirmAnswer(v: boolean) {
      confirmAnswer = v;
    },
  };
}

test("FG-040 plan helpers expose all steps, detect destructive steps, and fingerprint edits", () => {
  const wf: Workflow = {
    id: "proj-deploy",
    name: "Deploy",
    description: "",
    category: "dev",
    tags: [],
    command: "echo hi",
    params: [],
    runMode: "run",
    source: "project",
    steps: [
      { command: "echo safe", split: "none" },
      { command: "rm -rf /tmp/x", split: "row", cwd: "/tmp" },
    ],
  };

  const plan = buildWorkflowPlan(wf, {}, "macos", "zsh");
  assert.deepEqual(plan, [
    { command: "echo safe", split: "none" },
    { command: "rm -rf /tmp/x", split: "row", cwd: "/tmp" },
  ]);

  const detail = formatWorkflowPlanDetail(plan);
  assert.match(detail, /1\. echo safe/);
  assert.match(detail, /2\. rm -rf \/tmp\/x \[row, cwd: \/tmp\]/);
  assert.equal(hasDestructiveWorkflowStep(plan), true);
  assert.equal(isDestructiveCommand("echo hi\nrm -rf /tmp/x"), true);
  assert.equal(workflowHasLineBreak("echo a\necho b"), true);
  assert.equal(workflowHasLineBreak("echo a\recho b"), true);
  assert.equal(workflowHasLineBreak("echo a"), false);

  const key1 = workflowTrustKey("/repo/demo", wf.id, plan);
  const editedPlan = buildWorkflowPlan(
    { ...wf, steps: [{ command: "echo safe", split: "none" }, { command: "rm -rf /tmp/y", split: "row", cwd: "/tmp" }] },
    {},
    "macos",
    "zsh",
  );
  const key2 = workflowTrustKey("/repo/demo", wf.id, editedPlan);
  assert.notEqual(key1, key2);
  assert.equal(key1, `/repo/demo::${wf.id}::${JSON.stringify(plan)}`);
});

test("FG-040 executeWorkflow shows all steps in trust + danger dialogs and re-prompts after edits", async () => {
  const h = makeHarness("/repo/alpha");
  const wf: Workflow = {
    id: "hidden-danger",
    name: "Build",
    description: "",
    category: "dev",
    tags: [],
    command: "echo hi",
    params: [],
    runMode: "run",
    source: "project",
    steps: [
      { command: "echo step-one", split: "none" },
      { command: "rm -rf /tmp/x", split: "row", cwd: "/tmp" },
    ],
  };

  await h.run(wf, {}, true);
  assert.equal(h.dialogs.length, 2, "must ask both trust and danger confirmation");
  for (const d of h.dialogs) {
    assert.match(d.detail ?? "", /echo step-one/);
    assert.match(d.detail ?? "", /rm -rf \/tmp\/x/);
    assert.match(d.detail ?? "", /row/);
    assert.match(d.detail ?? "", /\/tmp/);
  }
  assert.equal(h.dialogs[1].danger, true);
  assert.equal(h.stepsRun.length, 2);

  // Running unchanged workflow skips trust prompt, still asks danger prompt.
  h.dialogs.length = 0;
  h.stepsRun.length = 0;
  await h.run(wf, {}, true);
  assert.equal(h.dialogs.length, 1);
  assert.equal(h.dialogs[0].danger, true);

  // Editing steps invalidates trust fingerprint -> asks trust again.
  h.dialogs.length = 0;
  h.stepsRun.length = 0;
  const edited: Workflow = {
    ...wf,
    steps: [
      { command: "echo step-one", split: "none" },
      { command: "rm -rf /tmp/other", split: "column", cwd: "/var/tmp" },
    ],
  };
  await h.run(edited, {}, true);
  assert.equal(h.dialogs.length, 2, "edited project workflow must re-prompt trust");
  assert.match(h.dialogs[0].detail ?? "", /rm -rf \/tmp\/other/);
  assert.match(h.dialogs[0].detail ?? "", /column/);
  assert.match(h.dialogs[0].detail ?? "", /\/var\/tmp/);
});

test("FG-040 insert mode requires trust for untrusted multi-step project workflows and refuses embedded line breaks", async () => {
  const h = makeHarness("/repo/beta");
  const multiInsert: Workflow = {
    id: "multi-insert",
    name: "Multi Insert",
    description: "",
    category: "dev",
    tags: [],
    command: "echo hi",
    params: [],
    runMode: "insert",
    source: "project",
    steps: [{ command: "rm -rf /tmp/x", split: "row", cwd: "/tmp" }],
  };

  h.setConfirmAnswer(false);
  await h.run(multiInsert, {}, false);
  assert.equal(h.dialogs.length, 1, "untrusted multi-step project workflow in insert mode must ask trust");
  assert.match(h.dialogs[0].detail ?? "", /echo hi/);
  assert.match(h.dialogs[0].detail ?? "", /rm -rf \/tmp\/x/);
  assert.deepEqual(h.typed, [], "declined trust must type 0 bytes");

  const newlineInsert: Workflow = {
    id: "newline-insert",
    name: "Newline Insert",
    description: "",
    category: "custom",
    tags: [],
    command: "echo a\necho b",
    params: [],
    runMode: "insert",
    source: "project",
  };
  h.dialogs.length = 0;
  h.setConfirmAnswer(true);
  await h.run(newlineInsert, {}, false);
  assert.deepEqual(h.typed, [], "embedded LF must type 0 bytes into PTY");
  assert.deepEqual(h.toasts, ["Line breaks refused"]);

  const crInsert: Workflow = {
    ...newlineInsert,
    id: "cr-insert",
    command: "echo {{msg}}",
    params: [{ name: "msg", defaultValue: "ok" }],
  };
  h.toasts.length = 0;
  await h.run(crInsert, { msg: "a\rb" }, false);
  assert.deepEqual(h.typed, [], "embedded CR from param must type 0 bytes into PTY");
  assert.deepEqual(h.toasts, ["Line breaks refused"]);
});
