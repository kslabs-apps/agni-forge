import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeMacPrivacyBlock } from "../src/lib/privacy.ts";
import { defaults, normalize } from "../src/lib/settings.ts";

// issue: FG-013
test("FG-013 'Operation not permitted' in a protected folder offers the privacy bar", () => {
  const out = ["ls: Downloads: Operation not permitted"];
  assert.ok(looksLikeMacPrivacyBlock(out, "ls ~/Downloads", "/Users/me"));
  assert.ok(looksLikeMacPrivacyBlock(["cat: a.txt: Operation not permitted"], "cat a.txt", "/Users/me/Documents/work"));
  assert.ok(looksLikeMacPrivacyBlock(out, 'ls "/Users/me/Desktop"', "/Users/me"));
  assert.ok(looksLikeMacPrivacyBlock(["x: operation not permitted"], "ls /Volumes/USB", "/tmp"));
});

// issue: FG-013
test("FG-013 other failures and unprotected places do not claim macOS is blocking", () => {
  assert.ok(!looksLikeMacPrivacyBlock(["ls: nope: No such file or directory"], "ls ~/Downloads", "/Users/me"));
  assert.ok(!looksLikeMacPrivacyBlock(["rm: x: Operation not permitted"], "rm x", "/Users/me/projects"));
  assert.ok(!looksLikeMacPrivacyBlock(["permission denied"], "ls ~/Downloads", "/Users/me"));
  assert.ok(!looksLikeMacPrivacyBlock(["Operation not permitted"], "ls DocumentsOld", "/Users/me/MyDownloadsX"));
});

// issue: FG-016
test("FG-016 system-protected places and media folders do not claim a privacy block; the person's own Library does", () => {
  const out = ["x: Operation not permitted"];
  assert.ok(!looksLikeMacPrivacyBlock(out, "ls /System/Library/CoreServices", "/tmp"));
  assert.ok(!looksLikeMacPrivacyBlock(out, "rm /Library/Foo", "/tmp"));
  assert.ok(!looksLikeMacPrivacyBlock(out, "ls ~/Movies", "/Users/me"));
  assert.ok(!looksLikeMacPrivacyBlock(out, "ls", "/Users/me/Pictures"));
  assert.ok(looksLikeMacPrivacyBlock(out, "ls ~/Library/Mail", "/tmp"));
  assert.ok(looksLikeMacPrivacyBlock(out, "ls", "/Users/me/Library/Safari"));
  assert.ok(looksLikeMacPrivacyBlock(out, "ls ~/Library/Mobile\\ Documents", "/tmp"));
});

// issue: FG-013
test("FG-013 the Full Disk Access tip shows once: the dismissal is a saved setting", () => {
  assert.equal(defaults("macos").fullDiskAccessTipSeen, false);
  assert.equal(normalize({ fullDiskAccessTipSeen: true }, [], "macos").settings.fullDiskAccessTipSeen, true);
});
