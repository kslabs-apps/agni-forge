// WebGL context LRU pool: WKWebView and WebView2 cap active WebGL contexts (~8-16).
// Pooling active WebGL renderers across panes ensures opening or restoring 15+ tabs
// never triggers GPU context loss or blank terminals.

export interface WebglOwner {
  readonly id: string;
  attachWebgl(): boolean;
  detachWebgl(): void;
}

export class WebglPool {
  private readonly capacity: number;
  private readonly active = new Map<string, WebglOwner>();

  constructor(capacity = 6) {
    this.capacity = Math.max(1, capacity);
  }

  /** Promotes `owner` to most-recently-used and attaches its WebGL context if needed. */
  acquire(owner: WebglOwner): boolean {
    if (this.active.has(owner.id)) {
      this.active.delete(owner.id);
      this.active.set(owner.id, owner);
      return true;
    }
    while (this.active.size >= this.capacity) {
      const oldestKey = this.active.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.active.get(oldestKey);
      this.active.delete(oldestKey);
      oldest?.detachWebgl();
    }
    if (owner.attachWebgl()) {
      this.active.set(owner.id, owner);
      return true;
    }
    return false;
  }

  /** Releases `id` (e.g. when a tab is hidden or disposed), freeing a slot for active panes. */
  release(id: string): void {
    const owner = this.active.get(id);
    if (!owner) return;
    this.active.delete(id);
    owner.detachWebgl();
  }

  /** Removes `id` after an external context-loss event without re-entering detach. */
  forget(id: string): void {
    this.active.delete(id);
  }

  has(id: string): boolean {
    return this.active.has(id);
  }

  get size(): number {
    return this.active.size;
  }
}

export const webglPool = new WebglPool(6);
