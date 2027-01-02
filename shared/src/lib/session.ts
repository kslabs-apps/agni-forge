// One terminal pane: an xterm.js terminal drawn on the GPU (pooled WebGL), connected to a
// shell on a PTY in Rust. A session lives outside React: its element is moved between panes
// when the layout changes, so splitting or zooming never restarts the shell or loses scrollback.

import { tailIsEnd } from "./promptTail.ts";
import { Terminal, type ITheme, type IDecoration, type IMarker } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { api } from "./tauri.ts";
import { fontStack, type Profile, type Settings } from "./settings.ts";
import type { Theme } from "./themes.ts";
import { folderFromOsc7, ligatureRanges } from "./text.ts";
import type { Platform } from "./keys.ts";
import { webglPool, type WebglOwner } from "./webglPool.ts";
import { looksLikeMacPrivacyBlock } from "./privacy.ts";
import { blockOutputLineCount, findErrorAnchorOffsets, pickNextErrorAnchor, shouldAutoFoldBlock, summarizeBlockLines, type BlockRecord } from "./blocks.ts";
import { extractDiagnosticLinks, resolveDiagnosticPath } from "./diagnostics.ts";

export interface SessionEvents {
  /** The title, folder, blocks or running state changed. */
  changed(): void;
  /** The shell ended. `code` 0 closes the pane. */
  exited(code: number): void;
  /** A web link was clicked with the modifier held. */
  openLink(url: string): void;
  /** A file:line:col diagnostic link in output was clicked with modifier held. */
  openDiagnostic(path: string, line: number): void;
  /** Text is about to be pasted; resolve false to cancel. */
  confirmPaste(text: string): Promise<boolean>;
  /** The pane got the keyboard focus (a click). */
  focused(): void;
  /** Right-click: the pane's menu at this place. */
  contextMenu(x: number, y: number): void;
  /** The text of a failed write (shown once). */
  error(e: unknown): void;
  /** A command ended (shell integration marks): command text, CWD, duration, exit status. */
  commandFinished(info: { command: string; cwd: string; ms: number; code: number; shell: string; privacyBlock?: boolean }): void;
  /**
   * Called with everything about to be written to the shell as input (keys, paste, typed text, broadcast).
   * Return false to hold it back. The one place the delete confirmation guards (`deleteGuard.ts`).
   */
  guardWrite?(data: string): boolean;
  /** OSC 133 C: a command started. */
  commandStarted?(): void;
  /** Raw keyboard data was typed by the user in this pane (for Broadcast Input). */
  userInput?(data: string): void;
  /** Prompt input buffer changed (for Intelligent Autocomplete). */
  promptInputChanged?(line: string): void;
  /** Intercepts a key while at prompt (autocomplete navigation/acceptance). Return true if handled. */
  handlePromptKey?(e: KeyboardEvent): boolean;
}

export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export interface ProgressState {
  /** 0 = hidden, 1 = normal, 2 = error, 3 = indeterminate, 4 = paused */
  state: number;
  percent: number;
}

export interface CursorRect {
  left: number;
  top: number;
  cellWidth: number;
  cellHeight: number;
  /** The pane host the popup is placed in. */
  hostWidth: number;
  hostHeight: number;
}

const MAX_MARKS = 2000;
const MAX_BLOCKS = 400;
// CSI DA1/DA2/DA3, DSR/CPR replies, and OSC replies terminated by BEL or ST (FG-045).
const TERMINAL_QUERY_RESPONSE_RE = /^(?:\x1b\[[?>=][0-9;]*c|\x1b\[\??\d+(?:;\d+)*[Rn]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))$/;

/** True when xterm.js `onData` emitted a synthetic terminal query response instead of user input. */
export function isTerminalQueryResponse(data: string): boolean {
  return TERMINAL_QUERY_RESPONSE_RE.test(data);
}

interface InternalBlock extends BlockRecord {
  promptMarker: IMarker | null;
  outputMarker: IMarker | null;
  endMarker: IMarker | null;
  errorMarker: IMarker | null;
  errorMarkers: IMarker[];
  errorDecorations: IDecoration[];
  foldDecoration: IDecoration | null;
  userFolded: boolean | null;
}

let blockSeq = 0;

function nonceMatches(tag: string, nonce: string): boolean {
  const expected = `ksf=${nonce}`;
  if (tag.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= tag.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export class Session implements WebglOwner {
  readonly id: string;
  readonly element: HTMLDivElement;
  readonly term: Terminal;
  profile: Profile;
  cwd: string;
  title = "";
  ptyId: number | null = null;
  exited = false;
  /** Keep this pane open and show the exit note even when the program exits with code 0. */
  keepOpenOnExit = false;
  /** Private/Incognito pane: never persists executed commands to history. */
  incognito = false;
  /** The shell has printed something (until then the pane shows "Starting …"). */
  hasOutput = false;
  /** True between OSC 133;B (prompt ready) and OSC 133;C (command running). */
  atPrompt = false;
  /** OSC 9;4 progress bar state (Cargo, Winget, ConEmu/WT progress). */
  progress: ProgressState = { state: 0, percent: 0 };

  private commandStart = 0;
  private pendingCommandText = "";
  private oscNonce: string | null = null;
  private inputStartMarker: IMarker | null = null;
  private inputStartCol = 0;
  private activeBlock: InternalBlock | null = null;
  private _blocks: InternalBlock[] = [];
  /** macOS: the Option key last pressed, 1 = left, 2 = right (KeyboardEvent.location). */
  private altSide = 0;
  private pendingInput = "";
  private fit = new FitAddon();
  private search = new SearchAddon();
  private webgl: WebglAddon | null = null;
  private opened = false;
  private disposed = false;
  private host: HTMLElement | null = null;
  private resizeObserver: ResizeObserver;
  private fitFrame = 0;
  private promptFrame = 0;
  private prompts: IMarker[] = [];
  private failures: IDecoration[] = [];
  private joiner: number | null = null;
  private lastSize = { cols: 0, rows: 0 };
  private settings: Settings;
  private platform: Platform;
  private events: SessionEvents;
  private searchResults = { index: -1, count: 0 };
  private onSearchResults: ((index: number, count: number) => void) | null = null;
  private existCache = new Map<string, boolean>();
  private lastErrorAnchor: number | null = null;
  private lastErrorViewportY: number | null = null;

  constructor(id: string, profile: Profile, cwd: string, settings: Settings, theme: Theme, platform: Platform, events: SessionEvents) {
    this.id = id;
    this.profile = profile;
    this.cwd = cwd;
    this.settings = settings;
    this.platform = platform;
    this.events = events;
    this.element = document.createElement("div");
    this.element.className = "terminal-surface";
    this.term = new Terminal({
      allowProposedApi: true,
      allowTransparency: settings.backgroundBlur,
      fontFamily: fontStack(settings.fontFamily, platform),
      fontSize: settings.fontSize,
      lineHeight: settings.lineHeight,
      fontWeight: settings.fontWeight as never,
      fontWeightBold: "bold",
      cursorStyle: settings.cursorStyle,
      cursorBlink: settings.cursorBlink,
      scrollback: settings.scrollback,
      macOptionIsMeta: settings.optionAsMeta === "both",
      macOptionClickForcesSelection: true,
      rightClickSelectsWord: false,
      drawBoldTextInBrightColors: true,
      theme: xtermTheme(theme, settings.backgroundBlur ? settings.backgroundOpacity : 1),
      linkHandler: { activate: (e, uri) => this.link(e, uri), allowNonHttpProtocols: false },
    });
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    this.term.loadAddon(new WebLinksAddon((e, uri) => this.link(e, uri)));
    this.registerDiagnosticLinks();
    this.search.onDidChangeResults((r) => {
      this.searchResults = { index: r.resultIndex, count: r.resultCount };
      this.onSearchResults?.(r.resultIndex, r.resultCount);
    });

    this.element.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Alt") this.altSide = e.location;
      },
      true,
    );
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type === "keydown" && this.atPrompt && this.isNormalBuffer() && this.events.handlePromptKey?.(e)) {
        return false;
      }
      const side = this.settings.optionAsMeta;
      if (this.platform !== "macos" || e.type !== "keydown" || !e.altKey || e.metaKey || e.ctrlKey) return true;
      if (side !== (this.altSide === 2 ? "right" : this.altSide === 1 ? "left" : "")) return true;
      const ch = metaChar(e.code, e.shiftKey);
      if (!ch || this.ptyId === null) return true;
      this.write("\x1b" + ch);
      e.preventDefault();
      return false;
    });
    this.term.onData((d) => {
      if (this.disposed) return;
      if (this.exited) {
        if (d === "\r") void this.restart();
        return;
      }
      if (this.events.guardWrite && !this.events.guardWrite(d)) return;
      if (this.ptyId === null) this.pendingInput += d;
      else {
        api.write(this.ptyId, d).catch((e) => this.events.error(e));
        if (!isTerminalQueryResponse(d)) this.events.userInput?.(d);
      }
      if (this.atPrompt) this.schedulePromptRead();
    });
    this.term.onCursorMove(() => {
      if (this.atPrompt) this.schedulePromptRead();
    });
    this.term.onTitleChange((t) => {
      this.title = t;
      this.events.changed();
    });
    this.term.onSelectionChange(() => {
      if (this.settings.copyOnSelect && this.term.hasSelection()) void api.clipboardWrite(this.term.getSelection());
    });
    this.term.parser.registerOscHandler(7, (data) => {
      const folder = folderFromOsc7(data);
      if (folder) {
        this.cwd = folder;
        this.existCache.clear();
        this.events.changed();
      }
      return true;
    });
    this.term.parser.registerOscHandler(133, (data) => this.mark(data));
    this.term.parser.registerOscHandler(633, (data) => this.markVsCode(data));
    this.term.parser.registerOscHandler(9, (data) => this.handleOsc9(data));

    this.element.addEventListener(
      "paste",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        void this.paste(e.clipboardData?.getData("text/plain") ?? "");
      },
      true,
    );
    this.element.addEventListener("mousedown", () => this.events.focused());
    this.element.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (this.settings.rightClickPaste) {
        if (this.term.hasSelection()) {
          void api.clipboardWrite(this.term.getSelection());
          this.term.clearSelection();
        } else {
          void this.pasteFromClipboard();
        }
        return;
      }
      this.events.contextMenu(e.clientX, e.clientY);
    });
    this.resizeObserver = new ResizeObserver(() => this.scheduleFit());
  }

  /** Clickable `file:line:col` links in compiler/test output. */
  private registerDiagnosticLinks(): void {
    this.term.registerLinkProvider({
      provideLinks: (y, callback) => {
        const line = this.term.buffer.active.getLine(y - 1)?.translateToString(true) ?? "";
        const found = extractDiagnosticLinks(line);
        if (found.length === 0) return callback(undefined);
        const blockCwd = this.cwdForLine(y - 1) || this.cwd;
        const resolved = found.map((d) => ({ d, abs: resolveDiagnosticPath(blockCwd, d.path) }));
        const unknown = resolved.filter((x) => !this.existCache.has(x.abs)).map((x) => x.abs);
        const finish = () => {
          const links = resolved
            .filter((x) => this.existCache.get(x.abs))
            .map(({ d, abs }) => ({
              range: { start: { x: d.start + 1, y }, end: { x: d.end, y } },
              text: d.raw,
              activate: (e: MouseEvent) => {
                const mod = this.platform === "macos" ? e.metaKey : e.ctrlKey;
                if (mod) this.events.openDiagnostic(abs, d.line);
              },
            }));
          callback(links.length > 0 ? links : undefined);
        };
        if (unknown.length === 0) return finish();
        void api
          .pathsExist(blockCwd, unknown)
          .then((existing) => {
            const set = new Set(existing);
            for (const p of unknown) this.existCache.set(p, set.has(p));
            finish();
          })
          .catch(() => callback(undefined));
      },
    });
  }

  private cwdForLine(lineNum: number): string {
    for (let i = this._blocks.length - 1; i >= 0; i--) {
      const b = this._blocks[i];
      const start = b.promptMarker && !b.promptMarker.isDisposed ? b.promptMarker.line : b.promptLine;
      if (lineNum >= start) return b.cwd;
    }
    return this.cwd;
  }

  // ----- WebGL Pooling -----

  attachWebgl(): boolean {
    if (this.webgl) return true;
    if (!this.opened) return false;
    try {
      const gl = new WebglAddon();
      gl.onContextLoss(() => {
        gl.dispose();
        this.webgl = null;
        webglPool.forget(this.id);
      });
      this.term.loadAddon(gl);
      this.webgl = gl;
      return true;
    } catch {
      this.webgl = null;
      return false;
    }
  }

  detachWebgl(): void {
    if (!this.webgl) return;
    try {
      this.webgl.dispose();
    } catch {
      // Ignore disposal errors when switching renderer.
    }
    this.webgl = null;
  }

  /** Called when this pane becomes visible or hidden (tab switch) to manage the GPU context pool. */
  setVisible(visible: boolean): void {
    if (!this.opened) return;
    if (visible) {
      webglPool.acquire(this);
      this.scheduleFit();
    }
  }

  /** Puts the terminal into `host` (a pane), opening it and starting the shell the first time. */
  attach(host: HTMLElement, visible = true): void {
    if (this.host === host && this.element.parentElement === host) return;
    if (this.host) this.resizeObserver.unobserve(this.host);
    this.host = host;
    host.appendChild(this.element);
    this.resizeObserver.observe(host);
    if (!this.opened) {
      this.opened = true;
      this.term.open(this.element);
      if (visible) webglPool.acquire(this);
      this.applyLigatures();
      this.fitNow();
      void this.start();
    } else {
      if (visible) webglPool.acquire(this);
      this.scheduleFit();
    }
  }

  detach(host: HTMLElement): void {
    if (this.host !== host) return;
    this.resizeObserver.unobserve(host);
    this.host = null;
  }

  /** True when the shell has not exited and is running a command or has unprompted output (FG-043). */
  get hasRunningCommand(): boolean {
    return !this.exited && (this.activeBlock !== null || (!this.atPrompt && this.hasOutput));
  }

  get renderer(): "webgl" | "dom" {
    return this.webgl ? "webgl" : "dom";
  }

  get blocks(): readonly BlockRecord[] {
    return this._blocks.map((b) => {
      const promptLine = b.promptMarker && !b.promptMarker.isDisposed ? b.promptMarker.line : b.promptLine;
      const outputLine = b.outputMarker && !b.outputMarker.isDisposed ? b.outputMarker.line : b.outputLine;
      const endLine = b.endMarker && !b.endMarker.isDisposed ? b.endMarker.line : b.endLine;
      const liveAnchors = b.errorMarkers.filter((m) => !m.isDisposed).map((m) => m.line);
      const errorAnchors = liveAnchors.length > 0 ? liveAnchors : b.errorAnchors;
      const errorLine = errorAnchors[0] ?? (b.errorMarker && !b.errorMarker.isDisposed ? b.errorMarker.line : b.errorLine);
      return {
        ...b,
        promptLine,
        outputLine,
        endLine,
        lineCount: blockOutputLineCount(outputLine, endLine),
        errorLine,
        errorAnchors,
      };
    });
  }

  /** Returns the latest completed command block (or null). */
  get latestBlock(): BlockRecord | null {
    const list = this.blocks;
    return list.length > 0 ? list[list.length - 1] : null;
  }

  /** Toggles collapsed/folded state on a completed command block and anchors viewport cleanly. */
  toggleBlockFold(blockId: string): boolean {
    const b = this._blocks.find((x) => x.id === blockId);
    if (!b) return false;
    b.folded = !b.folded;
    b.userFolded = b.folded;
    this.applyFoldDecoration(b);
    const promptLine = b.promptMarker && !b.promptMarker.isDisposed ? b.promptMarker.line : b.promptLine;
    const outputLine = b.outputMarker && !b.outputMarker.isDisposed ? b.outputMarker.line : b.outputLine;
    if (b.folded) {
      this.term.scrollToLine(Math.max(0, promptLine));
    } else {
      this.term.scrollToLine(Math.max(0, outputLine - 1));
    }
    this.events.changed();
    return b.folded;
  }

  /** Returns a compact head/tail summary for a collapsed command block. */
  getBlockPreviewLines(blockId: string): { head: string[]; tail: string[]; hiddenCount: number } {
    const b = this._blocks.find((x) => x.id === blockId);
    if (!b) return { head: [], tail: [], hiddenCount: 0 };
    const start = b.outputMarker && !b.outputMarker.isDisposed ? b.outputMarker.line : b.outputLine;
    const end = b.endMarker && !b.endMarker.isDisposed ? b.endMarker.line : this.term.buffer.active.baseY + this.term.buffer.active.cursorY;
    const buf = this.term.buffer.active;
    const from = Math.max(0, start);
    const to = Math.min(buf.length, end);
    const lines: string[] = [];
    if (to - from <= 400) {
      for (let y = from; y < to; y++) lines.push(buf.getLine(y)?.translateToString(true) ?? "");
      return summarizeBlockLines(lines);
    }
    for (let y = from; y < from + 100; y++) lines.push(buf.getLine(y)?.translateToString(true) ?? "");
    const tailSample: string[] = [];
    for (let y = to - 100; y < to; y++) tailSample.push(buf.getLine(y)?.translateToString(true) ?? "");
    const headSum = summarizeBlockLines(lines, 2, 0);
    const tailSum = summarizeBlockLines(tailSample, 0, 1);
    const total = Math.max(0, to - from);
    return {
      head: headSum.head,
      tail: tailSum.tail,
      hiddenCount: Math.max(0, total - headSum.head.length - tailSum.tail.length),
    };
  }

  private applyFoldDecoration(b: InternalBlock): void {
    b.foldDecoration?.dispose();
    b.foldDecoration = null;
    if (b.folded && b.promptMarker && !b.promptMarker.isDisposed) {
      const dec = this.term.registerDecoration({
        marker: b.promptMarker,
        x: 0,
        width: 1,
        layer: "top",
        overviewRulerOptions: { color: "#7aa7ff", position: "left" },
      });
      if (dec) {
        dec.onRender((el) => el.classList.add("folded-block-mark"));
        b.foldDecoration = dec;
      }
    }
  }

  private disposeBlock(b: InternalBlock): void {
    b.outputMarker?.dispose();
    b.endMarker?.dispose();
    b.errorMarker?.dispose();
    for (const m of b.errorMarkers) m.dispose();
    for (const d of b.errorDecorations) d.dispose();
    b.foldDecoration?.dispose();
  }

  /** Extracts plain text output of `block` from xterm's scrollback buffer. */
  getBlockOutput(blockId: string): string {
    const b = this._blocks.find((x) => x.id === blockId);
    if (!b) return "";
    const start = b.outputMarker && !b.outputMarker.isDisposed ? b.outputMarker.line : b.outputLine;
    const end = b.endMarker && !b.endMarker.isDisposed ? b.endMarker.line : this.term.buffer.active.baseY + this.term.buffer.active.cursorY;
    const buf = this.term.buffer.active;
    const lines: string[] = [];
    for (let y = Math.max(0, start); y < Math.min(buf.length, end); y++) {
      lines.push(buf.getLine(y)?.translateToString(true) ?? "");
    }
    return lines.join("\n").trimEnd();
  }

  /** Exports all visible + scrollback lines as plain text. */
  exportScrollbackText(): string {
    const buf = this.term.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < buf.length; i++) {
      lines.push(buf.getLine(i)?.translateToString(true) ?? "");
    }
    return lines.join("\n").replace(/\n+$/, "\n");
  }

  /** Searches scrollback buffer lines (used by Multi-Pane Search). */
  searchBufferLines(query: string, opts: SearchOptions, limit = 30): { line: number; text: string }[] {
    if (!query) return [];
    let re: RegExp;
    try {
      const src = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const bounded = opts.wholeWord ? `\\b${src}\\b` : src;
      re = new RegExp(bounded, opts.caseSensitive ? "" : "i");
    } catch {
      return [];
    }
    const buf = this.term.buffer.active;
    const hits: { line: number; text: string }[] = [];
    for (let i = buf.length - 1; i >= 0 && hits.length < limit; i--) {
      const text = buf.getLine(i)?.translateToString(true) ?? "";
      if (re.test(text)) hits.push({ line: i, text: text.trim().slice(0, 140) });
    }
    return hits.reverse();
  }

  isNormalBuffer(): boolean {
    return this.term.buffer.active.type === "normal";
  }

  /** Reads the user's current editable command line from the OSC 133;B input anchor up to cursor. */
  /** Whether `getPromptInput` can read the line, so that "" means an empty one. */
  isPromptReadable(): boolean {
    if (!this.atPrompt || !this.isNormalBuffer() || !this.inputStartMarker || this.inputStartMarker.isDisposed) return false;
    const buf = this.term.buffer.active;
    const rows = buf.baseY + buf.cursorY - this.inputStartMarker.line;
    return rows >= 0 && rows <= 8;
  }

  getPromptInput(): string {
    if (!this.isPromptReadable() || !this.inputStartMarker) return "";
    const buf = this.term.buffer.active;
    const startY = this.inputStartMarker.line;
    const cursorY = buf.baseY + buf.cursorY;
    const cursorX = buf.cursorX;
    let out = "";
    for (let y = startY; y <= cursorY; y++) {
      const row = buf.getLine(y)?.translateToString(false) ?? "";
      const from = y === startY ? this.inputStartCol : 0;
      const to = y === cursorY ? cursorX : row.length;
      if (to >= from) out += row.slice(from, to);
    }
    return out;
  }

  /** True when the terminal cursor is at the visual end of the current command input. */
  /** The rest of the input after the cursor, on this row and the ones below it; "" at the end. */
  getPromptRest(): string {
    if (!this.isPromptReadable() || this.isCursorAtEndOfInput()) return "";
    const buf = this.term.buffer.active;
    const y = buf.baseY + buf.cursorY;
    let out = (buf.getLine(y)?.translateToString(true) ?? "").slice(buf.cursorX);
    for (let i = 1; i <= 8; i++) {
      const row = buf.getLine(y + i)?.translateToString(true) ?? "";
      if (!row) break;
      out += row;
    }
    return out;
  }

  isCursorAtEndOfInput(): boolean {
    if (!this.atPrompt || !this.isNormalBuffer()) return false;
    const buf = this.term.buffer.active;
    const y = buf.baseY + buf.cursorY;
    const after = (buf.getLine(y)?.translateToString(true) ?? "").slice(buf.cursorX);
    let below = "";
    for (let i = y + 1; buf.getLine(i)?.isWrapped; i++) below += buf.getLine(i)!.translateToString(true);
    return tailIsEnd(after, below);
  }

  /** Pixel geometry of the active terminal cursor relative to `.pane-host`. */
  getCursorRect(): CursorRect | null {
    const screen = this.element.querySelector(".xterm-screen") as HTMLElement | null;
    if (!screen || this.term.cols <= 0 || this.term.rows <= 0) return null;
    const rect = screen.getBoundingClientRect();
    const hostRect = this.host?.getBoundingClientRect();
    if (!hostRect || rect.width === 0 || rect.height === 0) return null;
    const cellWidth = rect.width / this.term.cols;
    const cellHeight = rect.height / this.term.rows;
    const buf = this.term.buffer.active;
    return {
      left: rect.left - hostRect.left + buf.cursorX * cellWidth,
      top: rect.top - hostRect.top + buf.cursorY * cellHeight,
      cellWidth,
      cellHeight,
      hostWidth: hostRect.width,
      hostHeight: hostRect.height,
    };
  }

  private schedulePromptRead(): void {
    if (this.promptFrame) return;
    this.promptFrame = requestAnimationFrame(() => {
      this.promptFrame = 0;
      if (!this.atPrompt || !this.isNormalBuffer()) {
        this.events.promptInputChanged?.("");
        return;
      }
      this.events.promptInputChanged?.(this.getPromptInput());
    });
  }

  /** Sets the expected per-PTY shell integration nonce (null disables verification for unintegrated shells). */
  setOscNonce(nonce: string | null): void {
    this.oscNonce = nonce && nonce.length > 0 ? nonce : null;
  }

  private writePtyOutput(bytes: Uint8Array): void {
    if (this.disposed) return;
    const ptyId = this.ptyId;
    const ackLen = bytes.byteLength;
    if (!this.hasOutput) {
      this.hasOutput = true;
      this.events.changed();
    }
    this.term.write(bytes, () => {
      if (ptyId !== null && ackLen > 0) {
        void api.ackPty(ptyId, ackLen).catch(() => {});
      }
      if (this.atPrompt) this.schedulePromptRead();
    });
  }

  private async start(): Promise<void> {
    if (this.disposed) return;
    this.exited = false;
    this.hasOutput = false;
    this.atPrompt = false;
    this.pendingInput = "";
    this.pendingCommandText = "";
    this.oscNonce = null;
    this.prompts = [];
    for (const b of this._blocks) this.disposeBlock(b);
    this._blocks = [];
    this.lastErrorAnchor = null;
    this.lastErrorViewportY = null;
    // What the shell is told: the pane may change its size while the shell starts (a quick second split).
    const size = { cols: this.term.cols, rows: this.term.rows };
    let spawnedReady = false;
    const earlyOutput: Uint8Array[] = [];
    try {
      const spawned = await api.spawn(
        {
          program: this.profile.program,
          args: this.profile.args,
          cwd: this.cwd || this.profile.cwd,
          env: this.profile.env,
          shellIntegration: this.profile.shellIntegration,
          ...size,
        },
        (bytes) => {
          if (this.disposed) return;
          if (!spawnedReady) {
            earlyOutput.push(bytes);
            return;
          }
          this.writePtyOutput(bytes);
        },
      );
      if (this.disposed) {
        void api.kill(spawned.id);
        return;
      }
      this.ptyId = spawned.id;
      this.setOscNonce(spawned.nonce ?? null);
      spawnedReady = true;
      for (const chunk of earlyOutput) this.writePtyOutput(chunk);
      this.lastSize = size;
      this.fitNow(); // sends the new size if it changed meanwhile (FG-035)
      if (this.pendingInput) {
        const input = this.pendingInput;
        this.pendingInput = "";
        await api.write(this.ptyId, input).catch((e) => this.events.error(e));
      }
      if (!this.disposed) this.events.changed();
    } catch (e) {
      if (this.disposed) return;
      this.exited = true;
      this.events.error(e);
    }
  }

  async restart(): Promise<void> {
    if (this.disposed) return;
    this.term.write("\x1b[0m\r\n");
    await this.start();
  }

  /** Called by the app when Rust reports the shell ended. */
  handleExit(code: number): void {
    if (this.disposed) return;
    this.ptyId = null;
    this.exited = true;
    this.atPrompt = false;
    this.progress = { state: 0, percent: 0 };
    this.events.exited(code);
  }

  /** Shown in the pane when the shell ended with an error, so its output stays readable. */
  writeNote(text: string): void {
    this.term.write(`\r\n\x1b[2m${text}\x1b[0m\r\n`);
  }

  private scheduleFit(): void {
    if (this.fitFrame) return;
    this.fitFrame = requestAnimationFrame(() => {
      this.fitFrame = 0;
      this.fitNow();
    });
  }

  private fitNow(): void {
    if (!this.host || this.host.clientWidth === 0 || this.host.clientHeight === 0) return;
    try {
      this.fit.fit();
    } catch {
      return;
    }
    const { cols, rows } = this.term;
    if (this.ptyId !== null && (cols !== this.lastSize.cols || rows !== this.lastSize.rows)) {
      this.lastSize = { cols, rows };
      void api.resize(this.ptyId, cols, rows).catch(() => {});
    }
  }

  focus(): void {
    this.term.focus();
  }

  /** Applies changed settings or theme without restarting the shell. */
  update(settings: Settings, theme: Theme, profile: Profile): void {
    const fontChanged = settings.fontFamily !== this.settings.fontFamily || settings.fontSize !== this.term.options.fontSize;
    this.settings = settings;
    this.profile = profile;
    const o = this.term.options;
    o.fontFamily = fontStack(settings.fontFamily, this.platform);
    o.fontSize = settings.fontSize;
    o.lineHeight = settings.lineHeight;
    o.fontWeight = settings.fontWeight as never;
    o.cursorStyle = settings.cursorStyle;
    o.cursorBlink = settings.cursorBlink;
    o.scrollback = settings.scrollback;
    o.macOptionIsMeta = settings.optionAsMeta === "both";
    const transparent = settings.backgroundBlur;
    if (o.allowTransparency !== transparent) {
      o.allowTransparency = transparent;
      if (this.webgl) {
        this.detachWebgl();
        webglPool.forget(this.id);
        webglPool.acquire(this);
      }
    }
    o.theme = xtermTheme(theme, transparent ? settings.backgroundOpacity : 1);
    this.applyLigatures();
    if (fontChanged && this.webgl) {
      this.webgl.clearTextureAtlas();
    }
    let blocksChanged = false;
    for (const b of this._blocks) {
      if (b.userFolded !== null) continue;
      const out = b.outputMarker && !b.outputMarker.isDisposed ? b.outputMarker.line : b.outputLine;
      const end = b.endMarker && !b.endMarker.isDisposed ? b.endMarker.line : b.endLine;
      const count = blockOutputLineCount(out, end);
      const nextFold = shouldAutoFoldBlock(count, settings.commandBlockFoldThreshold);
      if (b.folded !== nextFold) {
        b.folded = nextFold;
        this.applyFoldDecoration(b);
        blocksChanged = true;
      }
    }
    if (blocksChanged) this.events.changed();
    this.scheduleFit();
  }

  setFontSize(size: number): void {
    this.term.options.fontSize = size;
    this.webgl?.clearTextureAtlas();
    this.scheduleFit();
  }

  private applyLigatures(): void {
    if (!this.opened) return;
    if (this.settings.ligatures && this.joiner === null) {
      this.joiner = this.term.registerCharacterJoiner((text) => ligatureRanges(text));
    } else if (!this.settings.ligatures && this.joiner !== null) {
      this.term.deregisterCharacterJoiner(this.joiner);
      this.joiner = null;
    }
  }

  private link(e: MouseEvent, uri: string): void {
    const withModifier = this.platform === "macos" ? e.metaKey : e.ctrlKey;
    if (withModifier) this.events.openLink(uri);
  }

  /** OSC 633;E;<cmd> (or E;ksf=<nonce>;<cmd> when shell integration nonce is active). */
  private markVsCode(data: string): boolean {
    const semi = data.indexOf(";");
    const kind = semi >= 0 ? data.slice(0, semi) : data;
    const afterKind = semi >= 0 ? data.slice(semi + 1) : "";
    if (kind !== "E") return true;
    let rest = afterKind;
    if (this.oscNonce !== null) {
      const nextSemi = afterKind.indexOf(";");
      if (nextSemi < 0) return true;
      const tag = afterKind.slice(0, nextSemi);
      if (!nonceMatches(tag, this.oscNonce)) return true;
      rest = afterKind.slice(nextSemi + 1);
    }
    // Preserve leading spaces/tabs so history.rs ignorespace drops secret commands (FG-041).
    this.pendingCommandText = rest.replace(/[\r\n]+$/, "").trimEnd();
    return true;
  }

  /** OSC 9;4;<state>;<percent>: progress bar reported by CLI tools (Cargo, Winget, etc.). */
  private handleOsc9(data: string): boolean {
    const parts = data.split(";");
    if (parts[0] !== "4") return false;
    const state = Number(parts[1] ?? 0);
    const percent = Math.max(0, Math.min(100, Number(parts[2] ?? 0)));
    if (Number.isFinite(state)) {
      this.progress = { state, percent: Number.isFinite(percent) ? percent : 0 };
      this.events.changed();
    }
    return true;
  }

  /** OSC 133: A = prompt start, B = input start, C = command start, D;<code> = command end. */
  private mark(data: string): boolean {
    const parts = data.split(";");
    const kind = parts[0];
    let arg: string | undefined;
    if (this.oscNonce !== null) {
      if (kind === "A" || kind === "B" || kind === "C") {
        if (parts.length !== 2 || !nonceMatches(parts[1], this.oscNonce)) return true;
      } else if (kind === "D") {
        if (parts.length !== 3 || !nonceMatches(parts[2], this.oscNonce)) return true;
        arg = parts[1];
      } else {
        return true;
      }
    } else {
      arg = parts[1];
    }
    const buf = this.term.buffer.active;

    if (kind === "C") this.events.commandStarted?.();
    if (kind === "A") {
      this.atPrompt = false;
      const m = this.term.registerMarker(0);
      if (m) {
        this.prompts.push(m);
        m.onDispose(() => {
          this.prompts = this.prompts.filter((x) => x !== m);
        });
        if (this.prompts.length > MAX_MARKS) this.prompts.shift()?.dispose();
      }
      this.inputStartMarker = m ?? null;
      this.inputStartCol = buf.cursorX;
    } else if (kind === "B") {
      const m = this.term.registerMarker(0);
      if (m) this.inputStartMarker = m;
      this.inputStartCol = buf.cursorX;
      this.atPrompt = true;
      this.events.promptInputChanged?.("");
      this.events.changed();
    } else if (kind === "C") {
      // Preserve leading spaces/tabs so history.rs ignorespace drops secret commands (FG-041).
      const typed = this.pendingCommandText || this.getPromptInput().replace(/[\r\n]+$/, "").trimEnd();
      this.pendingCommandText = "";
      this.atPrompt = false;
      this.events.promptInputChanged?.("");
      this.commandStart = Date.now();
      const promptMarker = this.prompts[this.prompts.length - 1] ?? null;
      const outputMarker = this.term.registerMarker(0) ?? null;
      const absY = buf.baseY + buf.cursorY;
      this.activeBlock = {
        id: `b${++blockSeq}`,
        command: typed,
        cwd: this.cwd,
        promptLine: promptMarker && !promptMarker.isDisposed ? promptMarker.line : absY,
        inputLine: this.inputStartMarker && !this.inputStartMarker.isDisposed ? this.inputStartMarker.line : absY,
        inputCol: this.inputStartCol,
        outputLine: outputMarker ? outputMarker.line : absY,
        endLine: absY,
        lineCount: 0,
        folded: false,
        startedAt: this.commandStart,
        finishedAt: 0,
        exitCode: null,
        errorLine: null,
        errorAnchors: [],
        promptMarker,
        outputMarker,
        endMarker: null,
        errorMarker: null,
        errorMarkers: [],
        errorDecorations: [],
        foldDecoration: null,
        userFolded: null,
      };
    } else if (kind === "D") {
      const code = Number(arg) || 0;
      const now = Date.now();
      const ms = this.commandStart ? now - this.commandStart : 0;
      this.commandStart = 0;
      const endMarker = this.term.registerMarker(0) ?? null;
      const endY = endMarker ? endMarker.line : buf.baseY + buf.cursorY;

      let privacyBlock = false;
      if (this.activeBlock) {
        const blk = this.activeBlock;
        blk.endMarker = endMarker;
        blk.endLine = endY;
        blk.finishedAt = now;
        blk.exitCode = code;
        const outStart = blk.outputMarker && !blk.outputMarker.isDisposed ? blk.outputMarker.line : blk.outputLine;
        blk.lineCount = blockOutputLineCount(outStart, endY);
        blk.folded = shouldAutoFoldBlock(blk.lineCount, this.settings.commandBlockFoldThreshold);
        if (blk.folded) this.applyFoldDecoration(blk);
        if (code !== 0) {
          const maxEnd = Math.min(buf.length, endY);
          const total = Math.max(0, maxEnd - outStart);
          const sample: string[] = [];
          const lineIndices: number[] = [];
          const pushRow = (y: number) => {
            const lineObj = buf.getLine(y);
            const text = lineObj?.translateToString(true) ?? "";
            if (lineObj?.isWrapped && sample.length > 0) {
              sample[sample.length - 1] += text;
            } else {
              sample.push(text);
              lineIndices.push(y);
            }
          };
          if (total <= 4000) {
            for (let y = outStart; y < maxEnd; y++) pushRow(y);
          } else {
            for (let y = outStart; y < outStart + 1000; y++) pushRow(y);
            for (let y = maxEnd - 3000; y < maxEnd; y++) pushRow(y);
          }
          privacyBlock = this.platform === "macos" && looksLikeMacPrivacyBlock(sample, blk.command, blk.cwd);
          const offsets = findErrorAnchorOffsets(sample);
          const cursorAbsY = buf.baseY + buf.cursorY;
          for (const off of offsets.slice(0, 40)) {
            const targetLine = lineIndices[off];
            if (targetLine === undefined) continue;
            blk.errorAnchors.push(targetLine);
            const marker = this.term.registerMarker(targetLine - cursorAbsY);
            if (marker) {
              blk.errorMarkers.push(marker);
              if (!blk.errorMarker) blk.errorMarker = marker;
              const dec = this.term.registerDecoration({
                marker,
                x: 0,
                width: 1,
                layer: "top",
                overviewRulerOptions: { color: "#f0607a", position: "right" },
              });
              if (dec) {
                dec.onRender((el) => el.classList.add("error-anchor-mark"));
                blk.errorDecorations.push(dec);
              }
            }
          }
          if (blk.errorAnchors.length > 0) blk.errorLine = blk.errorAnchors[0];
          this.lastErrorAnchor = null;
          this.lastErrorViewportY = null;
        }
        this._blocks.push(blk);
        if (this._blocks.length > MAX_BLOCKS) {
          const old = this._blocks.shift();
          if (old) this.disposeBlock(old);
        }
        this.activeBlock = null;
        this.events.commandFinished({
          command: blk.command,
          cwd: blk.cwd,
          ms,
          code,
          shell: this.profile.id,
          privacyBlock,
        });
      } else if (ms > 0) {
        this.events.commandFinished({ command: "", cwd: this.cwd, ms, code, shell: this.profile.id });
      }

      if (arg && arg !== "0") {
        const prompt = this.prompts[this.prompts.length - 1];
        if (prompt && !prompt.isDisposed) {
          const d = this.term.registerDecoration({
            marker: prompt,
            x: 0,
            width: 1,
            layer: "top",
            overviewRulerOptions: { color: "#f0607a", position: "left" },
          });
          if (d) {
            d.onRender((el) => el.classList.add("failed-mark"));
            this.failures.push(d);
            if (this.failures.length > MAX_MARKS) this.failures.shift()?.dispose();
          }
        }
      }
      this.events.changed();
    }
    return true;
  }

  /** Scrolls to the previous (-1) or next (+1) prompt, jumping cleanly across folded/long blocks. */
  jumpPrompt(dir: -1 | 1): void {
    const top = this.term.buffer.active.viewportY;
    const promptLines = this.prompts.filter((m) => !m.isDisposed).map((m) => m.line);
    const blockLines = this.blocks.map((b) => b.promptLine);
    const lines = [...new Set([...promptLines, ...blockLines])].sort((a, b) => a - b);
    if (dir > 0) {
      const insideFolded = this.blocks.find((b) => b.folded && top >= b.promptLine && top < b.endLine);
      const minAfter = insideFolded ? Math.max(top, insideFolded.endLine - 1) : top;
      const target = lines.find((l) => l > minAfter) ?? lines.find((l) => l > top);
      if (target !== undefined) this.term.scrollToLine(target);
      else this.term.scrollToBottom();
      return;
    }
    const target = [...lines].reverse().find((l) => l < top);
    if (target !== undefined) this.term.scrollToLine(target);
  }

  /** Scrolls directly to a specific line with brief context above it. */
  jumpToLine(line: number): void {
    this.term.scrollToLine(Math.max(0, line - 2));
  }

  /** Scrolls to the previous (-1) or next (+1) diagnostic error anchor line across failed blocks. */
  jumpError(dir: -1 | 1): boolean {
    const anchorSet = new Set<number>();
    for (const b of this.blocks) {
      if (b.exitCode === null || b.exitCode === 0) continue;
      if (b.errorAnchors.length > 0) {
        for (const a of b.errorAnchors) anchorSet.add(a);
      } else if (b.errorLine !== null) {
        anchorSet.add(b.errorLine);
      } else {
        anchorSet.add(b.promptLine);
      }
    }
    const anchors = [...anchorSet].sort((a, b) => a - b);
    const buf = this.term.buffer.active;
    const cursorAbsY = buf.baseY + buf.cursorY;
    const target = pickNextErrorAnchor(
      anchors,
      buf.viewportY,
      this.lastErrorAnchor,
      this.lastErrorViewportY,
      dir,
      cursorAbsY,
    );
    if (target === null) return false;
    this.term.scrollToLine(Math.max(0, target - 2));
    this.lastErrorAnchor = target;
    this.lastErrorViewportY = buf.viewportY;
    return true;
  }

  async paste(text: string): Promise<void> {
    if (!text || this.exited) return;
    if (!(await this.events.confirmPaste(text))) return;
    this.term.paste(text);
    this.term.focus();
  }

  async pasteFromClipboard(): Promise<void> {
    try {
      await this.paste(await api.clipboardRead());
    } catch (e) {
      this.events.error(e);
    }
  }

  /** Types text into the shell as if typed (dropped files' paths, workflows, quick cd). */
  typeText(text: string): void {
    this.write(text);
    this.term.focus();
  }

  /** Writes raw bytes without stealing focus (used by Broadcast Input to sibling panes). */
  sendRaw(data: string): void {
    this.write(data);
  }

  /**
   * Writes to the shell past the delete guard. Only the delete confirmation uses it, after the person
   * chose (a line that is still exactly what was confirmed) or to erase the line after a Trash.
   */
  sendUnguarded(data: string): void {
    this.write(data, true);
  }

  private write(data: string, bypass = false): void {
    if (!bypass && this.events.guardWrite && !this.events.guardWrite(data)) return;
    if (this.ptyId !== null && !this.exited) void api.write(this.ptyId, data);
  }

  setScreenReaderMode(on: boolean): void {
    if (this.term.options.screenReaderMode !== on) this.term.options.screenReaderMode = on;
  }

  async copySelection(): Promise<void> {
    if (this.term.hasSelection()) await api.clipboardWrite(this.term.getSelection());
  }

  clear(): void {
    this.term.clear();
  }

  find(query: string, opts: SearchOptions, backwards = false): void {
    const decorations = {
      matchBackground: "#7a5a1e",
      activeMatchBackground: "#ff8a3d",
      matchOverviewRuler: "#c9a24a",
      activeMatchColorOverviewRuler: "#ff8a3d",
    };
    const o = { ...opts, decorations, incremental: false };
    if (!query) {
      this.search.clearDecorations();
      this.onSearchResults?.(-1, 0);
      return;
    }
    if (backwards) this.search.findPrevious(query, o);
    else this.search.findNext(query, o);
  }

  watchSearch(f: ((index: number, count: number) => void) | null): void {
    this.onSearchResults = f;
    if (f) f(this.searchResults.index, this.searchResults.count);
  }

  clearSearch(): void {
    this.search.clearDecorations();
    this.term.clearSelection();
  }

  kill(): void {
    if (this.ptyId !== null) void api.kill(this.ptyId);
  }

  dispose(): void {
    this.disposed = true;
    webglPool.release(this.id);
    for (const b of this._blocks) this.disposeBlock(b);
    this._blocks = [];
    this.kill();
    this.resizeObserver.disconnect();
    if (this.fitFrame) cancelAnimationFrame(this.fitFrame);
    if (this.promptFrame) cancelAnimationFrame(this.promptFrame);
    this.term.dispose();
    this.element.remove();
  }
}

/** The character an Option+key press sends after Esc when Option is Meta. */
export function metaChar(code: string, shift: boolean): string | null {
  if (/^Key[A-Z]$/.test(code)) {
    const c = code.slice(3);
    return shift ? c : c.toLowerCase();
  }
  if (/^Digit[0-9]$/.test(code)) return shift ? ")!@#$%^&*("[Number(code.slice(5))] : code.slice(5);
  const plain: Record<string, [string, string]> = {
    Minus: ["-", "_"], Equal: ["=", "+"], BracketLeft: ["[", "{"], BracketRight: ["]", "}"], Backslash: ["\\", "|"],
    Semicolon: [";", ":"], Quote: ["'", '"'], Comma: [",", "<"], Period: [".", ">"], Slash: ["/", "?"], Backquote: ["`", "~"],
    Backspace: ["\x7f", "\x7f"], Space: [" ", " "],
  };
  const p = plain[code];
  return p ? p[shift ? 1 : 0] : null;
}

/** The terminal colours; `alpha` below 1 makes the background see-through for the blur. */
export function xtermTheme(t: Theme, alpha = 1): ITheme {
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255).toString(16).padStart(2, "0");
  return {
    background: alpha < 1 ? t.background + a : t.background,
    foreground: t.foreground,
    cursor: t.cursor,
    cursorAccent: t.background,
    selectionBackground: t.selection,
    black: t.black,
    red: t.red,
    green: t.green,
    yellow: t.yellow,
    blue: t.blue,
    magenta: t.magenta,
    cyan: t.cyan,
    white: t.white,
    brightBlack: t.brightBlack,
    brightRed: t.brightRed,
    brightGreen: t.brightGreen,
    brightYellow: t.brightYellow,
    brightBlue: t.brightBlue,
    brightMagenta: t.brightMagenta,
    brightCyan: t.brightCyan,
    brightWhite: t.brightWhite,
    scrollbarSliderBackground: t.foreground + "22",
    scrollbarSliderHoverBackground: t.foreground + "44",
    scrollbarSliderActiveBackground: t.foreground + "66",
  };
}
