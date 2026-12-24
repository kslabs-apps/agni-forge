// Verify the ci-pass aggregator job in .github/workflows/ci.yml.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8").replace(/\r/g, "");

function extractCiPassJob() {
  const match = /\n  ci-pass:\n([\s\S]*)$/.exec(workflow);
  assert.ok(match, "ci-pass job must exist in .github/workflows/ci.yml");
  return match[1];
}

function extractCiPassScript() {
  const match = /# ci-pass script: begin\n([\s\S]*?)\n\s*# ci-pass script: end/.exec(workflow);
  assert.ok(match, "ci-pass script markers must exist in .github/workflows/ci.yml");
  return match[1].replace(/^[ ]{10}/gm, "");
}

function runCiPass(testResult, installerResult) {
  const script = extractCiPassScript();
  return spawnSync("bash", ["-e", "-c", script], {
    env: {
      ...process.env,
      NEEDS_TEST: testResult,
      NEEDS_INSTALLER: installerResult,
    },
    encoding: "utf8",
  });
}

test("ci-pass requires both test and dev-installer and runs with if: always()", () => {
  const job = extractCiPassJob();
  assert.match(job, /^    if: always\(\)$/m);
  assert.match(job, /^    needs: \[test, dev-installer\]$/m);
});

test("ci-pass exits 0 when both test and dev-installer succeed", () => {
  const res = runCiPass("success", "success");
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

for (const bad of ["failure", "cancelled", "skipped"]) {
  test(`ci-pass exits 1 when test is ${bad}`, () => {
    const res = runCiPass(bad, "success");
    assert.equal(res.status, 1, `expected exit 1 for test=${bad}, got ${res.status}`);
  });

  test(`ci-pass exits 1 when dev-installer is ${bad}`, () => {
    const res = runCiPass("success", bad);
    assert.equal(res.status, 1, `expected exit 1 for dev-installer=${bad}, got ${res.status}`);
  });
}
