import { test } from "node:test";
import assert from "node:assert/strict";
import { WebglPool, type WebglOwner } from "../src/lib/webglPool.ts";

function makeOwner(id: string, ok = true): WebglOwner & { attached: boolean; attaches: number; detaches: number } {
  return {
    id,
    attached: false,
    attaches: 0,
    detaches: 0,
    attachWebgl() {
      if (!ok) return false;
      this.attached = true;
      this.attaches++;
      return true;
    },
    detachWebgl() {
      this.attached = false;
      this.detaches++;
    },
  };
}

test("WebglPool evicts the least-recently-used owner when full", () => {
  const pool = new WebglPool(2);
  const a = makeOwner("a");
  const b = makeOwner("b");
  const c = makeOwner("c");
  assert.equal(pool.acquire(a), true);
  assert.equal(pool.acquire(b), true);
  assert.equal(pool.size, 2);
  // Touch `a` so `b` becomes least-recently-used.
  assert.equal(pool.acquire(a), true);
  assert.equal(a.attaches, 1);
  assert.equal(pool.acquire(c), true);
  assert.equal(b.attached, false);
  assert.equal(b.detaches, 1);
  assert.equal(a.attached, true);
  assert.equal(c.attached, true);
  pool.release("a");
  assert.equal(a.attached, false);
  assert.equal(pool.size, 1);
});

test("WebglPool does not count failed WebGL attaches", () => {
  const pool = new WebglPool(2);
  const broken = makeOwner("broken", false);
  assert.equal(pool.acquire(broken), false);
  assert.equal(pool.size, 0);
});

test("WebglPool caps active contexts at 6 across 12 tabs and restores on focus", () => {
  const pool = new WebglPool(6);
  const tabs = Array.from({ length: 12 }, (_, i) => makeOwner(`tab-${i + 1}`));
  for (const tab of tabs) {
    assert.equal(pool.acquire(tab), true);
    assert.ok(pool.size <= 6);
  }
  assert.equal(pool.size, 6);
  // First 6 tabs evicted cleanly, last 6 active.
  for (let i = 0; i < 6; i++) assert.equal(tabs[i].attached, false);
  for (let i = 6; i < 12; i++) assert.equal(tabs[i].attached, true);

  // Switching back to tab-1 re-attaches WebGL seamlessly while still capping at 6.
  assert.equal(pool.acquire(tabs[0]), true);
  assert.equal(tabs[0].attached, true);
  assert.equal(tabs[0].attaches, 2);
  assert.equal(pool.size, 6);
});
