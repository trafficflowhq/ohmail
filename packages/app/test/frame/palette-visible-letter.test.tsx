/** @vitest-environment jsdom */
import { act, startTransition, Suspense, type ContextType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FrameContext, usePaletteOffers } from "../../src/frame/commands.js";
import { createOfferStore } from "../../src/frame/offers.js";
import type { PaletteOffer } from "../../src/frame/contract.js";

/** A promise that never settles suspends the switch away from the letter already on screen. */
const foreverPending = new Promise<never>(() => {});
/** The parts the switch reached, in render order; a suspended render is still a render. */
const attempts: string[] = [];

type Letter = "A" | "B" | "C";

function Part({ which, record }: { which: Letter; record: (name: string) => void }) {
  const offers: readonly PaletteOffer[] = [
    { id: "mail.tag.x", label: "Tag X", icon: "tags", run: () => record(which) },
  ];
  usePaletteOffers("mail", offers, true);
  attempts.push(which);
  if (which === "B") throw foreverPending;
  return <p>{which}</p>;
}

function world(record: (name: string) => void) {
  const store = createOfferStore();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const frame = (which: Letter): ReactNode => (
    <FrameContext.Provider
      value={{ offers: store } as unknown as NonNullable<ContextType<typeof FrameContext>>}
    >
      <Suspense fallback={null}>
        <Part which={which} record={record} />
      </Suspense>
    </FrameContext.Provider>
  );
  return { store, host, root, frame };
}

function suspendedAfterFirst(record: (name: string) => void) {
  attempts.length = 0;
  const w = world(record);
  act(() => w.root.render(w.frame("A")));
  act(() => {
    startTransition(() => w.root.render(w.frame("B")));
  });
  return w;
}

let hadActEnvironment: boolean | undefined;
beforeEach(() => {
  const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  hadActEnvironment = scope.IS_REACT_ACT_ENVIRONMENT;
  scope.IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = hadActEnvironment;
});

describe("the palette command of the letter still on screen during a suspended switch", () => {
  it("runs the visible letter's offer while the switch to the next is suspended", () => {
    const recorded: string[] = [];
    const w = suspendedAfterFirst((name) => recorded.push(name));
    try {
      expect(attempts).toEqual(["A", "B"]);
      expect(w.host.textContent).toBe("A");
      w.store.feeds.read()[0]!.read()[0]!.run();
      expect(recorded).toEqual(["A"]);
    } finally {
      act(() => w.root.unmount());
      w.host.remove();
    }
  });

  it("keeps the feed array and runs the newest letter once the switch lands", () => {
    const recorded: string[] = [];
    const w = suspendedAfterFirst((name) => recorded.push(name));
    try {
      const before = w.store.feeds.read();
      act(() => w.root.render(w.frame("C")));
      expect(w.store.feeds.read()).toBe(before);
      expect(w.host.textContent).toBe("C");
      w.store.feeds.read()[0]!.read()[0]!.run();
      expect(recorded).toEqual(["C"]);
    } finally {
      act(() => w.root.unmount());
      w.host.remove();
    }
  });
});
