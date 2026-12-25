/** @vitest-environment jsdom */
import { renderHook, type RenderHookResult } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { closeLayers, closeTopOverlay, openLayers, useOpenLayer } from "../../src/base/index.js";

interface LayerProps {
  id: string;
  revision: number;
  onCall: (id: string, revision: number) => void;
}

function Layer({ id, revision, onCall }: LayerProps): null {
  useOpenLayer(true, () => onCall(id, revision));
  return null;
}

interface Entry {
  id: string;
  revision: number;
  hook: RenderHookResult<LayerProps, unknown>;
}

/** One walk: seeds a stack, changes a callback, then draws closes until only the Back answer is left. */
function runStory(seed: number): void {
  const log: { id: string; revision: number }[] = [];
  const onCall = (id: string, revision: number): void => {
    log.push({ id, revision });
  };
  const stack: Entry[] = [];
  let seedValue = seed;
  let step = 0;
  let freshCount = 0;
  const draw = (n: number): number => {
    seedValue = (Math.imul(seedValue, 1664525) + 1013904223) >>> 0;
    return Math.floor((seedValue / 4294967296) * n);
  };
  const mount = (id: string, revision: number): Entry => {
    const hook = renderHook(Layer, { initialProps: { id, revision, onCall } });
    const entry: Entry = { id, revision, hook };
    stack.push(entry);
    expect(openLayers()).toBe(stack.length);
    return entry;
  };
  const drop = (entry: Entry): void => {
    entry.hook.unmount();
    stack.splice(stack.indexOf(entry), 1);
    expect(openLayers()).toBe(stack.length);
  };
  try {
    mount("A", 1);
    const b = mount("B", 1);
    const c = mount("C", 1);
    c.hook.rerender({ id: "C", revision: 2, onCall });
    c.revision = 2;
    // The newest answers first: C revision two, then B revision one.
    closeLayers(1);
    expect(log).toEqual([
      { id: "C", revision: 2 },
      { id: "B", revision: 1 },
    ]);
    drop(c);
    drop(b);
    for (step = 1; step <= 24; step++) {
      const before = log.length;
      const depth = stack.length;
      let pick = draw(3);
      if (depth === 0) pick = 0;
      if (pick === 0) {
        freshCount++;
        mount(`fresh ${freshCount}`, 1);
        expect(log).toHaveLength(before);
        continue;
      }
      if (pick === 1) {
        const top = stack[stack.length - 1]!;
        expect(closeTopOverlay()).toBe(true);
        expect(log.slice(before)).toEqual([{ id: top.id, revision: top.revision }]);
        drop(top);
        continue;
      }
      const left = draw(depth + 1);
      const closing = stack.slice(left).reverse();
      closeLayers(left);
      expect(log.slice(before)).toEqual(closing.map(({ id, revision }) => ({ id, revision })));
      for (const entry of closing) drop(entry);
    }
    while (stack.length) {
      const before = log.length;
      const top = stack[stack.length - 1]!;
      expect(closeTopOverlay()).toBe(true);
      expect(log.slice(before)).toEqual([{ id: top.id, revision: top.revision }]);
      drop(top);
    }
    const settled = log.length;
    expect(closeTopOverlay()).toBe(false);
    expect(log).toHaveLength(settled);
  } catch (error) {
    throw new Error(`seed ${seed} step ${step}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    for (const entry of [...stack]) entry.hook.unmount();
    expect(openLayers()).toBe(0);
  }
}

describe("layer return story", () => {
  it("seed ninety-one walks the stack back through changing callbacks", () => {
    runStory(91);
  });

  it("seed ninety-two walks the stack back through changing callbacks", () => {
    runStory(92);
  });
});
