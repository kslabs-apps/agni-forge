// The built-in self-test (specs/self-test.md): its steps and the lists a release asks for agree, and
// no production build can hold it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { selfTestIn } from "../check-no-selftest.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...p) => readFileSync(join(root, ...p), "utf8").replace(/\r/g, "");
const list = (...p) => JSON.parse(read(...p));

test("the required steps are the steps in the code", () => {
  const code = ["selftest.ts", "selftestDelete.ts", "selftestUniversal.ts"].map((f) => read("shared", "src", "lib", f)).join("\n");
  const ids = [...code.matchAll(/\bstep\((?:"([^"]+)"|`([^`]+)`)/g)].map((m) => m[1] ?? m[2]);
  // Rust adds the last one; a step of a shell has its profile in its id.
  const known = new Set(["cleanup"]);
  for (const id of ids) for (const p of id.includes("${") ? ["zsh", "bash", "powershell"] : [""]) known.add(id.replace("${profile}", p));
  const mac = list("selftest-required.json");
  const windows = list("desktop", "windows", "selftest-required.json");
  for (const [name, steps, shells, other] of [
    ["macOS", mac, ["zsh", "bash"], /powershell|command-prompt/],
    ["Windows", windows, ["powershell"], /zsh|bash|million-lines/],
  ]) {
    assert.equal(new Set(steps).size, steps.length, `${name}: an id twice`);
    for (const s of steps) assert.ok(known.has(s), `${name}: ${s} is no step`);
    const want = [...known].filter((id) => !other.test(id) && !/-(zsh|bash|powershell)$/.test(id)).concat(shells.flatMap((p) => [`delete-${p}`, `erased-text-${p}`]));
    assert.deepEqual([...steps].sort(), want.sort(), `${name}: a step of the code is not asked for`);
  }
});

test("the self-test is in a DEV build only", () => {
  // Tauri itself is not started: a production build stops first.
  for (const args of [["build", "--features", "ks-selftest"], ["build", "--features=ks-selftest"], ["build", "--", "--all-features"]]) {
    const r = spawnSync(process.execPath, [join(root, "scripts", "tauri.mjs"), ...args], { encoding: "utf8" });
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /DEV build only/);
  }
  const cargo = read("shared", "src-tauri", "Cargo.toml");
  assert.match(cargo, /^ks-selftest = \["ks-utility\/ks-selftest"\]$/m);
  assert.ok(!/^default\s*=/m.test(cargo), "no default feature");
  for (const f of ["tauri.conf.json", "tauri.dev.conf.json"]) assert.ok(!read("shared", "src-tauri", f).includes("selftest"), f);
  // Everywhere a workflow turns it on, the DEV config is on the same line.
  for (const f of ["ci.yml", "release.yml"]) {
    for (const line of read(".github", "workflows", f).split("\n").filter((l) => l.includes("tauri build") || l.includes("KSF_CONFIG:"))) {
      if (line.includes("ks-selftest")) assert.match(line, /tauri\.dev\.conf\.json/, `${f}: ${line.trim()}`);
    }
  }
});

test("check-no-selftest finds the word in a name, a page and a program", () => {
  const dir = mkdtempSync(join(tmpdir(), "ksf-noselftest-"));
  try {
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "<p>hello</p>");
    assert.deepEqual(selfTestIn(dir), { found: [], read: 1 });
    writeFileSync(join(dir, "assets", "selftest-abc.js"), "x");
    writeFileSync(join(dir, "app.bin"), Buffer.concat([Buffer.from([0, 255, 254]), Buffer.from("KS_SELFTEST"), Buffer.from([0])]));
    assert.equal(selfTestIn(dir).found.length, 2);
    assert.equal(selfTestIn(join(dir, "app.bin")).found.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a release builds once, runs no self-test on GitHub and proves the released app has none", () => {
  const wf = read(".github", "workflows", "release.yml");
  const [mac, windows] = wf.split("\n  mac:\n")[1].split("\n  publish:\n")[0].split("\n  windows:\n");
  for (const [name, job] of [["mac", mac], ["windows", windows]]) {
    assert.match(job, /verified: \$\{\{ steps\.verify\.outputs\.verified \}\}/, name);
    assert.match(job, /uses: kslabs-apps\/ks-utility\/\.github\/actions\/verify-installer@release/, name);
    assert.match(job, /check-no-selftest\.mjs shared\/dist /, name);
    assert.equal(job.split("npm run tauri build").length, 2, `${name}: one build`);
  }
  assert.doesNotMatch(wf, /self-test-(app|file)|require-self-test/);
  assert.match(wf, /verified: \$\{\{ needs\.mac\.outputs\.verified \}\}\$\{\{ needs\.windows\.outputs\.verified \}\}/);
});
