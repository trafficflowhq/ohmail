/** @vitest-environment jsdom */
/**
 * THE LIST FIRST, THE LETTER AFTER, IN EVERY PLACE (`deferred-reading.tsx`): the press's own commit draws the list
 * at the new address while the reading column still shows the letter it showed; the column follows in React's
 * deferred work, and a newer press abandons a letter not yet drawn. Run on React's own scheduler, no act: act flushes
 * every lane at once and could not tell the two commits apart.
 */
import { useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it } from "vitest";
import { FrameContext, useFrame, type FrameInner } from "../../src/frame/commands.js";
import type { LayoutPlan, PaneProps, Route } from "../../src/frame/contract.js";
import { DeferredReading } from "../../src/frame/deferred-reading.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;

const PLAN = { device: "desktop", columns: 2 } as unknown as LayoutPlan;
const at = (open: string | null): Route => ({ place: "ohbox", sub: null, open, stage: null, words: {} });

const drawn: (string | null)[] = [];
function Reading({ route, keysHere }: PaneProps) {
  drawn.push(route.open);
  return (
    <p data-testid="reading" data-keys={keysHere ? "" : undefined}>
      {route.open ?? "nothing open"}
    </p>
  );
}
/** A part of the column that reads the address from the frame it stands in, as the reader's own parts do. */
function Framed(pane: PaneProps) {
  const { route } = useFrame();
  return (
    <>
      <Reading {...pane} />
      <p data-testid="framed">{route.open ?? "nothing open"}</p>
    </>
  );
}

let press: (open: string | null) => void = () => {};
function Columns({ first, framed }: { first: string | null; framed: boolean }) {
  const [route, setRoute] = useState(() => at(first));
  press = (open) => flushSync(() => setRoute(at(open)));
  const pane: PaneProps = { route, plan: PLAN, keysHere: true };
  /* The frame's context as the frame's body stands it: a new value at each address. */
  const frame = useMemo(() => ({ api: { route } }) as unknown as FrameInner, [route]);
  return (
    <FrameContext.Provider value={frame}>
      <p data-testid="list">{route.open ?? "nothing open"}</p>
      <DeferredReading pane={pane} holds={false} Reading={framed ? Framed : Reading} />
    </FrameContext.Provider>
  );
}

let root: Root | null = null;
const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent;
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((done) => setTimeout(done, 0));
};

function mount(first: string | null, framed = false) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() => root!.render(<Columns first={first} framed={framed} />));
}

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
  drawn.length = 0;
});

describe("the reading column follows the list", () => {
  it("draws the letter a press names after the commit that moved the list", async () => {
    mount("a");
    await settle();
    expect(text("reading")).toBe("a");
    press("b");
    expect(text("list")).toBe("b");
    expect(text("reading"), "the reading column was drawn in the press's own commit").toBe("a");
    await settle();
    expect(text("reading")).toBe("b");
  });

  it("abandons a letter a newer press passed before it was drawn", async () => {
    mount("a");
    await settle();
    drawn.length = 0;
    press("b");
    press("c");
    await settle();
    expect(text("reading")).toBe("c");
    expect(drawn, "the letter a key only passed over was drawn").not.toContain("b");
  });

  it("comes up with its letter at once where it stands up with the open (a phone's letter over its list)", () => {
    mount("a");
    expect(text("reading")).toBe("a");
  });

  it("hands the column the frame of the letter it draws, and the keys by that letter", async () => {
    mount("a", true);
    await settle();
    expect(text("framed")).toBe("a");
    press("b");
    expect(text("framed"), "the column read the frame the list had moved on to").toBe("a");
    await settle();
    expect(text("framed")).toBe("b");
    press(null);
    await settle();
    expect(document.querySelector('[data-testid="reading"]')?.hasAttribute("data-keys")).toBe(false);
  });
});
