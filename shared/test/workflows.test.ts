import { test } from "node:test";
import assert from "node:assert/strict";
import {
  autoParameterizeCommand,
  BUILT_IN_WORKFLOWS,
  extractParamNames,
  isDestructiveCommand,
  parseWorkflowsFile,
  renderTemplate,
  resolveCommandForPlatform,
  serializeWorkflows,
} from "../src/lib/workflows.ts";

test("extractParamNames and renderTemplate handle defaults and overrides", () => {
  const tpl = "ssh -L {{local_port}}:127.0.0.1:{{remote_port}} {{host}}";
  assert.deepEqual(extractParamNames(tpl), ["local_port", "remote_port", "host"]);
  const out = renderTemplate(tpl, { host: "prod" }, [
    { name: "local_port", defaultValue: "5432" },
    { name: "remote_port", defaultValue: "5432" },
  ]);
  assert.equal(out, "ssh -L 5432:127.0.0.1:5432 prod");
});

test("autoParameterizeCommand converts ports, URLs, flags and paths into workflow params", () => {
  const r = autoParameterizeCommand("curl --timeout=15 https://api.example.com/health");
  assert.equal(r.template, "curl --timeout={{timeout}} {{url}}");
  assert.equal(r.params.length, 2);
  assert.equal(r.params[0].defaultValue, "15");
  assert.equal(r.params[1].defaultValue, "https://api.example.com/health");

  const r2 = autoParameterizeCommand("git rebase -i HEAD~4");
  assert.equal(r2.template, "git rebase -i HEAD~{{commits}}");
  assert.equal(r2.params[0].defaultValue, "4");
});

test("resolveCommandForPlatform picks shell or OS variant", () => {
  const portWf = BUILT_IN_WORKFLOWS.find((w) => w.id === "builtin-port-check")!;
  assert.ok(resolveCommandForPlatform(portWf, "macos", "zsh").includes("lsof"));
  assert.ok(resolveCommandForPlatform(portWf, "windows", "pwsh").includes("Get-NetTCPConnection"));
  assert.ok(resolveCommandForPlatform(portWf, "windows", "cmd").includes("netstat"));
});

test("parseWorkflowsFile round-trips valid workflows and skips broken entries", () => {
  const text = serializeWorkflows([
    {
      id: "my-build",
      name: "Build Release",
      description: "Build",
      category: "dev",
      tags: ["build"],
      command: "cargo build --{{mode}}",
      params: [{ name: "mode", defaultValue: "release" }],
      runMode: "insert",
      source: "user",
    },
    ...BUILT_IN_WORKFLOWS,
  ]);
  const parsed = parseWorkflowsFile(text);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, "my-build");
  assert.equal(isDestructiveCommand("rm -rf /tmp/foo"), true);
  assert.equal(isDestructiveCommand("git status"), false);
});
