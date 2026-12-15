import { expect, it } from "vitest";
import { newestBodies } from "../src/engine/newest-bodies.js";
import { EAGER_BODIES_MAX } from "../src/engine/options.js";
import { messageTime, olderFirst } from "../src/engine/server-wire.js";
import { message } from "./placement-parity/matrix.js";

it("selects the same bodies in the same order as reversing the full eviction ranking", () => {
  let seed = 721;
  function random(limit: number) {
    seed = (seed * 48271) % 2147483647;
    return seed % limit;
  }

  const cap = EAGER_BODIES_MAX;
  const sizes = [0, 1, cap - 1, cap, cap + 1, 2 * cap, ...Array.from({ length: 32 }, () => random(5 * cap))];
  for (const size of sizes) {
    const entries = Array.from({ length: size }, (_, i) => {
      const id = `mail-${i}`;
      const entity = message(id, "sample");
      entity.date = new Date(size === 2 * cap ? 0 : random(50) * 1000).toISOString();
      if (size !== 2 * cap && !random(8)) entity.openReadAt = new Date(random(100) * 1000).toISOString();
      return { id, entity };
    });
    const expected = entries
      .map(({ id, entity }) => ({ id, t: messageTime(entity) }))
      .sort((a, b) => olderFirst(b, a))
      .slice(0, cap);
    expect(newestBodies(entries)).toEqual(expected);
  }
});
