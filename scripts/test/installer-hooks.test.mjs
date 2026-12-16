// issue: FG-001
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("NSIS hooks evaluate BUNDLEID inside macros, not at top-level include time", () => {
  const nsh = readFileSync(join(root, "desktop", "windows", "hooks.nsh"), "utf8");
  const outsideMacros = nsh.replace(/!macro[\s\S]*?!macroend/g, "");
  assert.doesNotMatch(outsideMacros, /!if[^\n]*BUNDLEID/);
  assert.match(nsh, /!macro KSF_SET_KEY[\s\S]*?!if "\$\{BUNDLEID\}" == "com\.ks\.forge\.dev"[\s\S]*?!macroend/);
  assert.match(nsh, /!macro NSIS_HOOK_POSTINSTALL[\s\S]*?!insertmacro KSF_SET_KEY[\s\S]*?!macroend/);
  assert.match(nsh, /!macro NSIS_HOOK_PREUNINSTALL[\s\S]*?!insertmacro KSF_SET_KEY[\s\S]*?!macroend/);
});

// ----- FG-029: the copy installed under the old name -----

const LOCAL = "C:\\Users\\ann\\AppData\\Local";
const OLD = `${LOCAL}\\KS Forge`;

/**
 * Runs NSIS_HOOK_PREINSTALL as makensis and the installer would, as far as its few commands go (another
 * command is an error). `files`: what exists; `uninstall`: the registry's UninstallString; `exit`: what
 * the old uninstaller returns. Gives every change made, in order.
 */
function preinstall({ bundleId = "com.ks.forge", uninstall = "", files = [], exit = 0 }) {
  const nsh = readFileSync(join(root, "desktop", "windows", "hooks.nsh"), "utf8").replace(/\r/g, "");
  const lines = /!macro NSIS_HOOK_PREINSTALL\n([\s\S]*?)!macroend/.exec(nsh)[1].split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith(";"));
  const vars = { $LOCALAPPDATA: LOCAL };
  const onDisk = new Set(files);
  const did = [];
  let errors = false;
  const value = (t) => t.replace(/^(["'])([\s\S]*)\1$/, "$2").replace(/\$(LOCALAPPDATA|\d)/g, (m) => vars[m] ?? "").replaceAll("${BUNDLEID}", bundleId);
  const words = (l) => l.match(/"[^"]*"|'[^']*'|\S+/g);
  const truth = (w) => {
    const [a, op, b] = w;
    if (a === "${Errors}") return errors;
    if (a === "${FileExists}") return onDisk.has(value(op));
    if (op === "==") return value(a).toLowerCase() === value(b).toLowerCase();
    if (op === "=") return Number(value(a)) === Number(value(b));
    throw new Error(`not understood: ${w.join(" ")}`);
  };
  // One entry per open condition: whether its body runs.
  const open = [];
  for (const line of lines) {
    const [cmd, ...a] = words(line);
    const running = () => open.every(Boolean);
    if (cmd === "!if" || cmd === "${If}") open.push(running() && truth(a));
    else if (cmd === "${IfNot}") open.push(running() && !truth(a));
    else if (cmd === "${AndIf}") open.push(open.pop() && truth(a));
    else if (cmd === "!endif" || cmd === "${EndIf}") open.pop();
    else if (!running()) continue;
    else if (cmd === "ReadRegStr") {
      assert.deepEqual(a.slice(1), ["HKCU", '"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KS Forge"', '"UninstallString"']);
      vars[a[0]] = uninstall;
    } else if (cmd === "StrCpy") {
      const [to, text, max, from] = [a[0], value(a[1]), a[2] && value(a[2]), Number(a[3] ?? 0)];
      const rest = text.slice(from);
      vars[to] = !max ? rest : rest.slice(0, Number(max));
    } else if (cmd === "!insertmacro") did.push(`running? ${value(a[1])}`), assert.equal(a[0], "CheckIfAppIsRunning");
    else if (cmd === "ClearErrors") errors = false;
    else if (cmd === "ExecWait") {
      did.push(`run ${value(a[0])}`);
      vars[a[1]] = String(exit);
    } else if (cmd === "Delete" || cmd === "RMDir") {
      assert.equal(a.length, 1, "never RMDir /r");
      did.push(`${cmd} ${value(a[0])}`);
    } else throw new Error(`not understood: ${line}`);
  }
  assert.equal(open.length, 0);
  return did;
}

// issue: FG-029
test("FG-029 the old per-user copy is removed by its own uninstaller, waited for, and then only its left-overs", () => {
  const exe = `${OLD}\\uninstall.exe`;
  const want = [`running? ${OLD}\\ks-forge.exe`, `run "${exe}" /S _?=${OLD}`, `Delete ${exe}`, `RMDir ${OLD}`];
  assert.deepEqual(preinstall({ uninstall: `"${exe}"`, files: [exe] }), want);
  assert.deepEqual(preinstall({ uninstall: exe, files: [exe] }), want, "without quotes");
});

// issue: FG-029
test("FG-029 nothing is run for another folder, a missing file, no old copy, or a DEV installer", () => {
  const exe = `${OLD}\\uninstall.exe`;
  for (const [name, c] of Object.entries({
    "no old copy": { uninstall: "", files: [] },
    "an entry without its file": { uninstall: `"${exe}"`, files: [] },
    "a file without its entry": { uninstall: "", files: [exe] },
    "another folder": { uninstall: '"D:\\Apps\\KS Forge\\uninstall.exe"', files: [exe, "D:\\Apps\\KS Forge\\uninstall.exe"] },
    "the DEV copy": { uninstall: `"${LOCAL}\\KS Forge DEV\\uninstall.exe"`, files: [exe, `${LOCAL}\\KS Forge DEV\\uninstall.exe`] },
    "a way around": { uninstall: `"${LOCAL}\\KS Forge\\..\\Other\\uninstall.exe"`, files: [exe] },
    "more after the path": { uninstall: `"${exe}" /x`, files: [exe] },
    "a DEV installer": { bundleId: "com.ks.forge.dev", uninstall: `"${exe}"`, files: [exe] },
  })) assert.deepEqual(preinstall(c), [], name);
});

// issue: FG-029
test("FG-029 an uninstaller that fails leaves its folder and does not stop the new install", () => {
  const exe = `${OLD}\\uninstall.exe`;
  assert.deepEqual(preinstall({ uninstall: `"${exe}"`, files: [exe], exit: 2 }).slice(2), []);
  const nsh = readFileSync(join(root, "desktop", "windows", "hooks.nsh"), "utf8");
  const code = nsh.replace(/^\s*;.*$/gm, "");
  assert.doesNotMatch(code, /\bAbort\b|\bQuit\b|RMDir \/r|com\.ks\.forge\\|\$APPDATA/i, "no stop, and no data folder");
});
