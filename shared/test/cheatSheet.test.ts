import { test } from "node:test";
import assert from "node:assert/strict";
import { CHEATS, commandFor, filterCheats, moveSelection } from "../src/lib/cheatSheet.ts";
import { ACTIONS, bindingTable, conflicts, defaultBindings, fromEvent } from "../src/lib/keys.ts";
import en from "../src/locales/en.json" with { type: "json" };
import hi from "../src/locales/hi.json" with { type: "json" };

const E = en as Record<string, string>;
const H = hi as Record<string, string>;
const describe = (lang: "en" | "hi") => (id: string, l: "ui" | "en") => (l === "en" || lang === "en" ? E : H)[`cheat.${id}`];

test("every entry has a unique id and a description in English and Hindi", () => {
  assert.equal(new Set(CHEATS.map((c) => c.id)).size, CHEATS.length);
  for (const c of CHEATS) {
    assert.ok(E[`cheat.${c.id}`], `en ${c.id}`);
    assert.ok(H[`cheat.${c.id}`], `hi ${c.id}`);
    assert.ok(c.cmd.length > 0);
  }
  for (const k of ["action.cheatSheet", "cheat.title", "cheat.placeholder", "cheat.none", "cheat.hint", "cheat.copied"]) {
    assert.ok(E[k] && H[k], k);
  }
});

test("Hindi text never uses the word अनुमति", () => {
  for (const [k, v] of Object.entries(H)) assert.ok(!JSON.stringify(v).includes("अनुमति"), k);
});

test("Hindi descriptions are Hindi, not copies of the English", () => {
  for (const c of CHEATS) {
    assert.notEqual(H[`cheat.${c.id}`], E[`cheat.${c.id}`], c.id);
    assert.match(H[`cheat.${c.id}`], /[\u0900-\u097F]/, c.id);
  }
});

test("an empty filter lists everything in order", () => {
  assert.deepEqual(filterCheats("  ", "macos", describe("en")), [...CHEATS]);
});

test("the filter finds by command and by plain words, best match first", () => {
  const byCmd = filterCheats("grep", "macos", describe("en"));
  assert.equal(byCmd[0].id, "grep");
  assert.ok(byCmd.some((e) => e.id === "grepr"));
  const byWords = filterCheats("delete file", "macos", describe("en"));
  assert.ok(byWords.some((e) => e.id === "rm"));
  assert.ok(!byWords.some((e) => e.id === "pwd"));
  assert.deepEqual(filterCheats("zzzz-nothing", "macos", describe("en")), []);
});

test("English words still find commands while the interface is Hindi", () => {
  assert.ok(filterCheats("delete", "macos", describe("hi")).some((e) => e.id === "rm"));
  assert.ok(filterCheats("फ़ोल्डर", "macos", describe("hi")).some((e) => e.id === "mkdir"));
});

test("Windows shows the PowerShell command where the unix one does not work", () => {
  const ps = CHEATS.find((c) => c.id === "ps")!;
  assert.equal(commandFor(ps, "macos"), "ps aux");
  assert.equal(commandFor(ps, "windows"), "Get-Process");
  assert.equal(commandFor(CHEATS.find((c) => c.id === "pwd")!, "windows"), "pwd");
  assert.ok(filterCheats("select-string", "windows", describe("en")).some((e) => e.id === "grep"));
  assert.ok(!filterCheats("select-string", "macos", describe("en")).some((e) => e.id === "grep"));
});

test("arrow selection wraps round and survives an empty list", () => {
  assert.equal(moveSelection(0, -1, 5), 4);
  assert.equal(moveSelection(4, 1, 5), 0);
  assert.equal(moveSelection(2, 1, 5), 3);
  assert.equal(moveSelection(0, 1, 0), 0);
});

test("Cmd+/ on macOS and Ctrl+/ on Windows open the cheat-sheet, with no clash", () => {
  assert.ok(ACTIONS.includes("cheatSheet"));
  assert.equal(defaultBindings("macos").cheatSheet, "cmd+/");
  assert.equal(defaultBindings("windows").cheatSheet, "ctrl+/");
  const mac = fromEvent({ code: "Slash", key: "/", ctrlKey: false, altKey: false, shiftKey: false, metaKey: true });
  const win = fromEvent({ code: "Slash", key: "/", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false });
  assert.equal(bindingTable({}, "macos").get(mac!), "cheatSheet");
  assert.equal(bindingTable({}, "windows").get(win!), "cheatSheet");
  assert.equal(conflicts({}, "macos").size, 0);
  assert.equal(conflicts({}, "windows").size, 0);
});
