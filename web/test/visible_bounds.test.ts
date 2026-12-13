import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleCenter } from "../src/core/visibleBounds.ts";

test("long and scrolled sections center feedback in the visible content area", () => {
  const content = { left: 220, top: 48, right: 1440, bottom: 900 };
  assert.deepEqual(visibleCenter({ left: 240, top: 100, right: 1240, bottom: 5100 }, [content]), { left: 500, top: 400 });
  assert.deepEqual(visibleCenter({ left: 240, top: -2000, right: 1240, bottom: 3000 }, [content]), { left: 500, top: 2474 });
});

test("nested clipping and offscreen sections do not place feedback outside the visible region", () => {
  assert.deepEqual(visibleCenter({ left: 100, top: 100, right: 900, bottom: 3000 }, [{ left: 0, top: 0, right: 1200, bottom: 800 }, { left: 200, top: 150, right: 600, bottom: 500 }]), { left: 300, top: 225 });
  assert.equal(visibleCenter({ left: 100, top: 1000, right: 900, bottom: 3000 }, [{ left: 0, top: 0, right: 1200, bottom: 800 }]), null);
});
