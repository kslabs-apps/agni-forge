import { test } from "node:test";
import assert from "node:assert/strict";
import { extractDiagnosticLinks, hasDiagnosticLink, resolveDiagnosticPath } from "../src/lib/diagnostics.ts";

test("extractDiagnosticLinks parses Rust, TypeScript, Python, Windows and WSL UNC diagnostics", () => {
  const rust = extractDiagnosticLinks("   --> src/fs_tree.rs:178:46");
  assert.equal(rust.length, 1);
  assert.equal(rust[0].path, "src/fs_tree.rs");
  assert.equal(rust[0].line, 178);
  assert.equal(rust[0].col, 46);

  const tsc = extractDiagnosticLinks("src/components/App.tsx(42,10): error TS2304");
  assert.equal(tsc.length, 1);
  assert.equal(tsc[0].path, "src/components/App.tsx");
  assert.equal(tsc[0].line, 42);
  assert.equal(tsc[0].col, 10);

  const py = extractDiagnosticLinks('  File "/Users/dev/app/main.py", line 42, in run');
  assert.equal(py.length, 1);
  assert.equal(py[0].path, "/Users/dev/app/main.py");
  assert.equal(py[0].line, 42);

  const msvc = extractDiagnosticLinks("C:\\code\\app\\main.cpp(88,5): error C2065");
  assert.equal(msvc.length, 1);
  assert.equal(msvc[0].path, "C:\\code\\app\\main.cpp");
  assert.equal(msvc[0].line, 88);
  assert.equal(msvc[0].col, 5);

  const wsl = extractDiagnosticLinks("  --> \\\\wsl.localhost\\Ubuntu\\home\\me\\src\\main.rs:15:4");
  assert.equal(wsl.length, 1);
  assert.equal(wsl[0].path, "\\\\wsl.localhost\\Ubuntu\\home\\me\\src\\main.rs");
  assert.equal(wsl[0].line, 15);
  assert.equal(wsl[0].col, 4);
  assert.equal(hasDiagnosticLink("see https://example.com:8080/docs"), false);
});

test("resolveDiagnosticPath joins relative paths with block CWD including WSL UNC", () => {
  assert.equal(resolveDiagnosticPath("/repo/shared", "./src/App.tsx"), "/repo/shared/src/App.tsx");
  assert.equal(resolveDiagnosticPath("C:\\repo", "src/main.rs"), "C:\\repo\\src\\main.rs");
  assert.equal(resolveDiagnosticPath("\\\\wsl.localhost\\Ubuntu\\home\\me\\repo", "src/lib.rs"), "\\\\wsl.localhost\\Ubuntu\\home\\me\\repo\\src\\lib.rs");
  assert.equal(resolveDiagnosticPath("/repo", "/abs/file.ts"), "/abs/file.ts");
});
