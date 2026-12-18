// issue: FG-038
import { test } from "node:test";
import assert from "node:assert/strict";

// The interface's event listeners, in a window called "main", against a model of Tauri 2's routing:
// `emit_filter` reaches a JavaScript listener whose target is `Any` whatever the filter says
// (`match_any_or_filter` in tauri's `event/listener.rs`), and a listener on one window only when
// the filter lets that window through. `settings_write` and `workflows_write` leave the writer out.
type Target = { kind: string; label?: string };
const listeners: { event: string; target: Target; handler: number }[] = [];
const callbacks = new Map<number, (e: { event: string; payload: unknown }) => void>();
let nextId = 1;
const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
g.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
  transformCallback: (f: (e: { event: string; payload: unknown }) => void) => {
    callbacks.set(nextId, f);
    return nextId++;
  },
  unregisterCallback: (id: number) => callbacks.delete(id),
  invoke: async (cmd: string, args: { event: string; target: Target; handler: number }) => {
    if (cmd === "plugin:event|listen") listeners.push(args);
    return args?.handler ?? null;
  },
};

/** Rust's `emit_filter(event, payload, |t| t.label != from)`, as the window "main" receives it. */
function emitExceptWriter(event: string, payload: string, from: string): void {
  for (const l of listeners.filter((l) => l.event === event)) {
    if (l.target.kind === "Any" || l.target.label !== from) callbacks.get(l.handler)?.({ event, payload });
  }
}

/** Rust's `emit(event, payload)`: every listener hears it. */
function emitToAll(event: string, payload: string): void {
  for (const l of listeners.filter((l) => l.event === event)) callbacks.get(l.handler)?.({ event, payload });
}

const { onSettingsSynced, onWorkflowsSynced, onSettingsFile, onWorkflowsFile } = await import("../src/lib/tauri.ts");

test("a window never gets its own settings save back, only another window's (FG-038)", async () => {
  const heard: string[] = [];
  await onSettingsSynced((t) => heard.push(t));
  // The self-test chose Hindi, then English; the echo of the Hindi save came after the English choice.
  emitExceptWriter("settings-synced", '{"language":"hi"}', "main");
  assert.deepEqual(heard, [], "its own save came back and could undo a newer choice");
  emitExceptWriter("settings-synced", '{"language":"en"}', "window-2");
  assert.deepEqual(heard, ['{"language":"en"}']);
});

test("a window never gets its own workflows save back, only another window's (FG-038)", async () => {
  const heard: string[] = [];
  await onWorkflowsSynced((t) => heard.push(t));
  emitExceptWriter("workflows-synced", "[1]", "main");
  assert.deepEqual(heard, []);
  emitExceptWriter("workflows-synced", "[2]", "window-2");
  assert.deepEqual(heard, ["[2]"]);
});

test("an edit of the settings or workflows file outside the app still reaches every window", async () => {
  const heard: string[] = [];
  await onSettingsFile((t) => heard.push(`s${t}`));
  await onWorkflowsFile((t) => heard.push(`w${t}`));
  emitToAll("settings-file-changed", "1");
  emitToAll("workflows-file-changed", "2");
  assert.deepEqual(heard, ["s1", "w2"]);
});
