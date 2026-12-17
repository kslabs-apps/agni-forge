import { test } from "node:test";
import assert from "node:assert/strict";
import { ECHO_WAIT_MS, PaneGate } from "../src/lib/deleteGuard.ts";
import { analyzeDeleteLine } from "../src/lib/deleteCommand.ts";
import { reviewAfterPlan, reviewDeleteLine } from "../src/lib/deleteReview.ts";
import { commandClass } from "../src/lib/spaceFix.ts";

const LINE = 'rm -r "KS Project"';

/** A pane as the app wires it: input goes through the gate, only what it allows reaches the PTY. */
function pane(opts: { typedOn?: boolean; atPrompt?: boolean } = {}) {
  const pty: string[] = [];
  const reviews: { line: string; forced: string | null }[] = [];
  const refused: number[] = [];
  const timers: { at: number; fn: () => void }[] = [];
  let reading = "";
  let readable = true;
  let rest = "";
  let now = 1000;
  const gate = new PaneGate({
    context: () => ({ reading, readable, rest, atEnd: rest === "", atPrompt: opts.atPrompt ?? true, cwd: "/w", shell: "posix", typedOn: opts.typedOn ?? false }),
    now: () => now,
    schedule: (ms, fn) => void timers.push({ at: now + ms, fn }),
    refused: () => void refused.push(now),
    startReview: (line, forced) => void reviews.push({ line, forced }),
  });
  return {
    gate,
    pty,
    reviews,
    refused,
    /** Any route to the shell: a key, a paste, typed text, broadcast input. */
    write(data: string) {
      if (gate.input(data)) pty.push(data);
    },
    /** The terminal now shows this line at the prompt. */
    show(line: string, after = "") {
      reading = line;
      rest = after;
      gate.reading(line);
    },
    /** A tall input, a lost marker, a full-screen program: the prompt cannot be read. */
    unreadable() {
      readable = false;
      reading = "";
      gate.reading("");
    },
    advance(ms: number) {
      now += ms;
      for (const t of timers.splice(0).sort((a, b) => a.at - b.at)) {
        if (t.at <= now) t.fn();
        else timers.push(t);
      }
    },
  };
}

const armedPane = (opts = {}) => {
  const p = pane(opts);
  p.gate.guard.arm(LINE, "/w");
  return p;
};
const ran = (p: { pty: string[] }) => p.pty.some((d) => /[\r\n\x0f]/.test(d));

// issue: FG-012
test("FG-012 #1 Enter before the echo is held until the line shows up, then reviewed", () => {
  const p = armedPane();
  p.write("\r"); // Tab then Enter at once: the prompt still reads ""
  assert.equal(ran(p), false);
  assert.equal(p.reviews.length, 0, "waits for the echo");
  // The echo arrives in pieces; a partial line is not the line.
  for (const piece of ["r", "rm", "rm -r", 'rm -r "KS']) {
    p.show(piece);
    assert.equal(p.reviews.length, 0, piece);
  }
  p.write("\r"); // a second Enter on a partial line is held too
  assert.equal(ran(p), false);
  p.show(LINE);
  assert.deepEqual(p.reviews, [{ line: LINE, forced: null }]);
  assert.equal(ran(p), false);
});

// issue: FG-012
test("FG-012 #1 an echo that never comes ends in the unresolved confirmation, never in a swallowed Enter", () => {
  const p = armedPane();
  p.write("\r");
  p.advance(ECHO_WAIT_MS - 100);
  assert.equal(p.reviews.length, 0);
  p.advance(200);
  assert.deepEqual(p.reviews, [{ line: "", forced: "echo" }]);
  assert.equal(ran(p), false);
});

// issue: FG-012
test("FG-012 #2 an empty reading does not disarm: it is unclear, so the line is held and asked", () => {
  const p = armedPane();
  p.show(LINE);
  p.unreadable();
  p.write("\r");
  assert.equal(ran(p), false);
  assert.deepEqual(p.reviews, [{ line: "", forced: "unclear" }]);
  assert.ok(p.gate.guard.armed, "still armed");
  // Only a command start or a new prompt ends the suggestion.
  const q = armedPane();
  q.show(LINE);
  q.gate.guard.disarm();
  q.write("\r");
  assert.deepEqual(q.pty, ["\r"]);
});

// issue: FG-012
test("FG-012 #3 the exact line Agni Forge typed is never let through unread, and prefixes are read", () => {
  const p = pane();
  p.gate.guard.arm("mystery-tool --wipe x", "/w");
  p.show("mystery-tool --wipe x");
  p.write("\r");
  assert.equal(ran(p), false);
  assert.deepEqual(p.reviews, [{ line: "mystery-tool --wipe x", forced: null }]);
  assert.deepEqual(reviewDeleteLine({ line: "mystery-tool --wipe x", shell: "posix", armed: { inserted: "mystery-tool --wipe x", cwd: "/w" }, typedOn: false, cwd: "/w", nested: false, atEnd: true }), { kind: "unresolved", reason: "unreadable" });
  for (const [line, target] of [
    ['sudo -n rm -r "KS Project"', "KS Project"],
    ['nocorrect rm -r "KS Project"', "KS Project"],
    ['sudo -u bob rm -r "KS Project"', "KS Project"],
    ['time rm -r "KS Project"', "KS Project"],
    ['env FOO=1 rm -r "KS Project"', "KS Project"],
    ['nice -n 5 rm -r "KS Project"', "KS Project"],
    ['nohup rm -r "KS Project"', "KS Project"],
    ['noglob rm -r "KS Project"', "KS Project"],
    ['exec rm -r "KS Project"', "KS Project"],
  ] as const) {
    assert.equal(analyzeDeleteLine(line, "posix")?.target, target, line);
  }
  // Another command typed in its place ends the suggestion and runs.
  const q = armedPane();
  q.show(LINE);
  q.show("ls -la");
  q.write("\r");
  assert.deepEqual(q.pty, ["\r"]);
  assert.equal(q.gate.guard.armed, null);
});

// issue: FG-012
test("FG-012 #4 wrapped and chained deletes are classed as deletes; other rm words are not", () => {
  for (const c of [
    "sudo -u x rm KS Project",
    "time rm KS Project",
    "env rm KS Project",
    "nice -n 5 rm KS Project",
    "nohup rm KS Project",
    "exec rm KS Project",
    "noglob rm KS Project",
    "xargs rm KS Project",
    "find . -name x -exec rm KS Project",
    "cd x && rm KS Project",
    "ls; rm KS Project",
    "ls | xargs rm",
  ]) {
    assert.equal(commandClass(c), "delete", c);
  }
  for (const c of ["git rm KS Project", "docker rm KS Project", "echo rm KS Project", "man rm", "cd KS Project", "ls KS Project"]) {
    assert.equal(commandClass(c), "ordinary", c);
  }
  assert.equal(commandClass("grep rm KS Project"), "grep");
  assert.equal(analyzeDeleteLine("xargs rm -r", "posix")?.reason, "wrapped");
  assert.equal(analyzeDeleteLine("cd x && rm -r y", "posix")?.reason, "operator");
});

// issue: FG-012
test("FG-012 #5 Enter in the terminal while the confirmation (or any overlay) is open is held", () => {
  const p = armedPane();
  p.show(LINE);
  p.write("\r");
  assert.equal(p.reviews.length, 1);
  // The confirmation is open: click back into the terminal and press Enter, again and again.
  p.write("\r");
  p.write("\r");
  p.write("\n");
  assert.equal(ran(p), false);
  assert.equal(p.reviews.length, 1, "no second review while one is open");
  // Cancel closes it; the line is still suggested, so Enter asks again.
  p.gate.finishReview();
  p.write("\r");
  assert.equal(ran(p), false);
  assert.equal(p.reviews.length, 2);
});

// issue: FG-012
test("FG-012 #6 a paste, typed text, broadcast input or Ctrl+O holding a line break never reaches the shell", () => {
  const routes: [string, string][] = [
    ["Enter", "\r"],
    ["Ctrl+J", "\n"],
    ["Alt+Enter", "\x1b\r"],
    ["Ctrl+O", "\x0f"],
    ["paste with a newline", "x\ny"],
    ["bracketed paste with a newline", "\x1b[200~echo a\nb\x1b[201~"],
    ["typed workflow", "cd z\r"],
    ["broadcast Enter from another pane", "\r"],
    ["sidebar cd", "cd 'x'\r"],
  ];
  for (const [name, data] of routes) {
    const p = armedPane();
    p.show(LINE);
    p.write(data);
    assert.equal(ran(p), false, name);
    assert.equal(p.reviews.length, 1, name);
  }
  // Plain typing is not held, so editing the line still works.
  const q = armedPane();
  q.show(LINE);
  q.write("x");
  q.write("\x7f");
  q.write("\x1b[200~abc\x1b[201~");
  assert.equal(q.pty.length, 3);
});

// issue: FG-012
test("FG-012 #7 typed deletes: a recursive delete not found here is asked about, and list separators are several targets", () => {
  assert.deepEqual(reviewAfterPlan({ ok: false, code: "error.deleteNotFound" }, false, true), { kind: "unresolved", reason: "notFound" });
  assert.equal(analyzeDeleteLine("Remove-Item -Recurse a,b", "powershell")?.reason, "several");
  assert.equal(analyzeDeleteLine("rd /s a,b", "cmd")?.reason, "several");
  assert.equal(analyzeDeleteLine("rd /s a=b", "cmd")?.reason, "several");
  assert.equal(analyzeDeleteLine("rd /s a;b", "cmd")?.reason, "operator");
  assert.equal(analyzeDeleteLine('Remove-Item -Recurse "a,b"', "powershell")?.target, "a,b");
  assert.equal(analyzeDeleteLine("rm -r a,b", "posix")?.target, "a,b");
});

// issue: FG-012
test("FG-012 typed deletes with the switch on go through the same gate; with it off nothing is held", () => {
  const on = pane({ typedOn: true });
  on.show("ls");
  on.write("\r");
  assert.deepEqual(on.pty, ["\r"]);
  const p = pane({ typedOn: true });
  p.show("rm -r build");
  p.write("\r");
  assert.equal(ran(p), false);
  assert.deepEqual(p.reviews, [{ line: "rm -r build", forced: null }]);
  const off = pane();
  off.show("rm -r build");
  off.write("\r");
  assert.deepEqual(off.pty, ["\r"]);
  // Inside a program (not at a prompt) a typed line is not read as a command line.
  const prog = pane({ typedOn: true, atPrompt: false });
  prog.show("rm -r build");
  prog.write("\r");
  assert.deepEqual(prog.pty, ["\r"]);
});

// issue: FG-012
test("FG-012 a redraw that empties the line for a moment does not let Enter through", () => {
  const p = armedPane();
  p.show(LINE);
  p.show(""); // Ctrl+L
  p.write("\r");
  assert.equal(ran(p), false);
  p.show(LINE);
  assert.deepEqual(p.reviews, [{ line: LINE, forced: null }]);
});

// issue: FG-012
test("FG-012 clearing the line ends the suggestion without a question, and Ctrl+C ends it at once", () => {
  const p = armedPane();
  p.show(LINE);
  p.show(""); // Ctrl+U
  p.write("\r");
  assert.equal(ran(p), false);
  p.advance(ECHO_WAIT_MS + 50);
  assert.equal(p.reviews.length, 0);
  assert.equal(p.gate.guard.armed, null);
  const q = armedPane();
  q.show(LINE);
  q.write("\x03");
  assert.deepEqual(q.pty, ["\x03"]);
  assert.equal(q.gate.guard.armed, null);
  // Before the echo, Ctrl+C may race the typed text: still armed.
  const early = armedPane();
  early.write("\x03");
  early.show(LINE);
  early.write("\r");
  assert.equal(ran(early), false);
  assert.equal(early.reviews.length, 1);
});

// issue: FG-012
test("FG-012 a delete word handed to an unknown command counts as a delete", () => {
  for (const c of ["timeout 5 rm KS Project", "caffeinate -i rm KS Project", "sudo -nu bob rm KS Project", 'bash -c "rm x" KS Project']) {
    assert.equal(commandClass(c), "delete", c);
  }
});

// issue: FG-012
test("FG-012 an Enter held on a cleared line never runs what is typed next", () => {
  const p = armedPane();
  p.show(LINE);
  p.show("");
  p.write("\r");
  p.show("l");
  p.advance(ECHO_WAIT_MS + 50);
  assert.equal(p.reviews.length, 0);
  assert.equal(ran(p), false);
});

// issue: FG-012
test("FG-012 moving the cursor into the line does not let Enter run the delete", () => {
  const cuts: [string, string, string][] = [
    ["Ctrl+A", "", LINE],
    ["one to the right", "r", LINE.slice(1)],
    ["after another command", "cd x", " && rm -r y"],
  ];
  for (const [name, before, after] of cuts) {
    const p = armedPane();
    p.show(LINE);
    p.show(before, after);
    p.write("\r");
    p.advance(ECHO_WAIT_MS + 50);
    p.write("\r");
    assert.equal(ran(p), false, name);
    assert.deepEqual(p.reviews, [{ line: before, forced: "unclear" }], name);
    assert.ok(p.gate.guard.armed, name);
  }
  // Typed deletes with the switch on: the whole line counts, not only the part before the cursor.
  const typed = pane({ typedOn: true });
  typed.show("", "rm -r build");
  typed.write("\r");
  assert.equal(ran(typed), false);
  const ls = pane({ typedOn: true });
  ls.show("l", "s -la");
  ls.write("\r");
  assert.deepEqual(ls.pty, ["\r"]);
});

// issue: FG-012
test("FG-012 an edited line with an unread prefix is asked about, and odd names do not break the parser", () => {
  const p = armedPane();
  p.show(LINE);
  p.show("sudo -nu bob rm -r other");
  p.write("\r");
  assert.equal(ran(p), false);
  assert.deepEqual(p.reviews, [{ line: "sudo -nu bob rm -r other", forced: "unreadable" }]);
  assert.equal(commandClass("constructor -x y"), "ordinary");
});

// issue: FG-012
test("FG-012 input that brings its own delete and line break is refused, not run", () => {
  const cases: [string, string][] = [
    ["", "rm -rf ~/Desktop\n"],
    ["", "rm -rf ~/Desktop\r"],
    ["", "\x15rm -r build\r"],
    ["", "ls\ncd x && rm -r build\n"],
    ["ls", " ; rm -rf foo\n"],
    ["r", "m -r build\r"],
  ];
  for (const [reading, data] of cases) {
    const p = pane({ typedOn: true });
    p.show(reading);
    p.write(data);
    assert.equal(ran(p), false, data);
    assert.equal(p.refused.length, 1, data);
  }
  // A suggestion replaced by another command, then a pasted delete: refused even with the switch off.
  const armed = armedPane();
  armed.show(LINE);
  armed.show("echo ok");
  armed.write(" ; rm -rf foo\n");
  assert.equal(ran(armed), false);
  assert.equal(armed.refused.length, 1);
  // Nothing to refuse: other commands, a wrapped paste (the next Enter asks), an unfinished last line, the switch off.
  for (const [on, data] of [[true, "ls\ngit rm x\n"], [true, "\x1b[200~rm -r a\nls\x1b[201~"], [true, "ls\nrm -r a"], [false, "rm -r build\n"]] as const) {
    const p = pane({ typedOn: on });
    p.write(data);
    assert.deepEqual(p.pty, [data], data);
    assert.equal(p.refused.length, 0, data);
  }
});

// issue: FG-012
test("FG-012 a continued line, Enter right behind a paste and coded Enter keys are read too", () => {
  for (const writes of [
    ["rm\\\n -rf x\n"],
    ["rm -rf ~/Desktop", "\r"],
    ["\x1b[200~rm -rf x\x1b[201~", "\r"],
    ["rm -rf x\x1bOM"],
    ["rm -rf x\x1b[13u"],
  ]) {
    const p = pane({ typedOn: true });
    for (const w of writes) p.write(w);
    assert.equal(p.refused.length, 1, writes.join("|"));
    assert.equal(p.pty.includes("\r"), false);
  }
  // Enter again, once the line is on the prompt, asks as usual.
  const p = pane({ typedOn: true });
  p.write("rm -rf x");
  p.write("\r");
  p.show("rm -rf x");
  p.write("\r");
  assert.equal(ran(p), false);
  assert.deepEqual(p.reviews, [{ line: "rm -rf x", forced: null }]);
  // Fast typing of something else is never held.
  const q = pane({ typedOn: true });
  for (const k of ["l", "s", "\r"]) q.write(k);
  assert.deepEqual(q.pty, ["l", "s", "\r"]);
});

// issue: FG-012
test("FG-012 ordinary pastes that only mention or do a small delete are not refused", () => {
  for (const data of ["# rm -rf x\n", "rm --help\n", "rm -v\n", "vim rm\n", "rm a.txt\n", "git rm -r x\n"]) {
    const p = pane({ typedOn: true });
    p.write(data);
    assert.deepEqual(p.pty, [data], data);
    assert.equal(p.refused.length, 0, data);
  }
});

// issue: FG-034
test("FG-034 a line the console drew twice never runs a delete without asking", () => {
  const twice = `rm -r "KS Pro                    ${LINE}`;
  const suggested = pane();
  suggested.gate.guard.arm(LINE, "/w");
  suggested.show(twice);
  suggested.write("\r");
  suggested.advance(ECHO_WAIT_MS + 50);
  assert.deepEqual([suggested.pty, suggested.reviews], [[], [{ line: "", forced: "echo" }]], "never read as typed");

  // Read well once, then redrawn; and a typed one whose first piece is no command.
  for (const piece of ["r", 'rm -r "KS Pro', LINE]) {
    const seen = pane();
    seen.gate.guard.arm(LINE, "/w");
    seen.show(LINE);
    seen.show(`${piece}                    ${LINE}`);
    seen.write("\r");
    assert.deepEqual([seen.pty, seen.reviews.length], [[], 1], `suggested, ${piece}`);
    const typed = pane({ typedOn: true });
    typed.show(`${piece}                    ${LINE}`);
    typed.write("\r");
    assert.deepEqual([typed.pty, typed.reviews.length], [[], 1], `typed, ${piece}`);
  }
  // No single target is ever taken from such a line, so Move to Trash is not offered for a wrong one.
  for (const [line, shell] of [[twice, "posix"], [`rm -r KS            rm -r KS2`, "posix"], ["Remove-Item -Recurse 'KS T      Remove-Item -Recurse 'KS Trash'", "powershell"]] as const) {
    assert.equal(reviewDeleteLine({ line, shell, armed: null, typedOn: true, cwd: "/w", nested: false, atEnd: true }).kind, "unresolved", line);
  }
  const plain = pane({ typedOn: true });
  plain.show("ls   -la   docs");
  plain.write("\r");
  assert.deepEqual(plain.pty, ["\r"]);
});
