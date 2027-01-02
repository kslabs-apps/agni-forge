import { test } from "node:test";
import assert from "node:assert/strict";
import { section, notes, heading } from "../release-notes.mjs";

const log = "# Changelog\n\n## [macOS 0.3.0] - 2026-12-02\n\n- C\n\n## [0.2.0] - 2026-12-01\n\n- B\n\n## [0.1.0] - 2026-11-24\n\n- A\n";

test("the version's section is taken, and nothing of the next", () => {
  assert.equal(section(log, "0.1.0"), "- A");
  assert.equal(section(log, "0.2.0"), "- B");
  assert.throws(() => section(log, "0.3.0"));
  assert.match(notes(log, "v0.1.0"), /ks-forge-v0\.1\.0-macos-arm64\.dmg/);
  assert.match(notes(log, "v0.1.0"), /windows-x64-setup/);
  const mac = notes(log, "mac-v0.3.0");
  assert.match(mac, /^- C/);
  assert.doesNotMatch(mac, /Windows/);
  assert.equal(heading("windows-v1.0.0"), "Windows 1.0.0");
});

test("own-build notes include ks-utility, signing summary, and SHA256SUMS.sig line", () => {
  const own = notes(log, "v0.2.0", {
    buildPlace: "own",
    ksUtility: "v0.44.4",
    signing: "macOS: suite cert.\nWindows: not signed.",
  });
  assert.match(own, /^- B/m);
  assert.match(own, /Built on ks-utility v0\.44\.4\./);
  assert.match(own, /- macOS: suite cert\./);
  assert.match(own, /- Windows: not signed\./);
  assert.match(own, /SHA256SUMS\.sig/);
  assert.doesNotMatch(own, /gh attestation verify/);
});
