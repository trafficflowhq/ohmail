/** @vitest-environment jsdom */
/**
 * A key steps the stream committed on screen, not the one a suspended render reached: while the switch away from the
 * visible letter is suspended, `j` still walks that letter's stream; after the commit it walks the new one.
 */
import { act, startTransition, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamModel } from "@ohmail/app-logic/streams";
import { useStreamKeys } from "../../src/stream/keys.js";

const foreverPending = new Promise<never>(() => {});
const attempts: string[] = [];

type Letter = "A" | "B" | "C";

const nextOf = (which: string): string => `${which}${2}`;

function streamOf(which: string, stepTo: (at: string) => void): StreamModel {
  return {
    items: [{ id: which }, { id: nextOf(which) }],
    openId: which,
    current: null,
    standingId: null,
    stepTo,
  } as unknown as StreamModel;
}

function Part({ which, stepTo }: { which: Letter; stepTo: (at: string) => void }) {
  useStreamKeys(true, document.body, streamOf(which, stepTo));
  attempts.push(which);
  if (which === "B") throw foreverPending;
  return <p>{which}</p>;
}

function world() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const frame = (which: Letter, stepTo: (at: string) => void): ReactNode => (
    <Suspense fallback={null}>
      <Part which={which} stepTo={stepTo} />
    </Suspense>
  );
  return { host, root, frame };
}

function pressJ(): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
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

describe("a step while another stream render is suspended", () => {
  it("walks the letter still on screen, and the committed one once the switch lands", () => {
    const spies: Record<Letter, ReturnType<typeof vi.fn>> = {
      A: vi.fn(),
      B: vi.fn(),
      C: vi.fn(),
    };
    attempts.length = 0;
    const w = world();
    try {
      act(() => w.root.render(w.frame("A", spies.A)));
      act(() => {
        startTransition(() => w.root.render(w.frame("B", spies.B)));
      });
      expect(attempts).toEqual(["A", "B"]);
      expect(w.host.textContent).toBe("A");

      const j = pressJ();
      expect(j.defaultPrevented).toBe(true);
      expect(spies.A.mock.calls).toEqual([[nextOf("A")]]);
      expect(spies.B).not.toHaveBeenCalled();

      act(() => w.root.render(w.frame("C", spies.C)));
      expect(w.host.textContent).toBe("C");
      pressJ();
      expect(spies.C.mock.calls).toEqual([[nextOf("C")]]);
      expect(spies.A).toHaveBeenCalledTimes(1);
      expect(spies.B).not.toHaveBeenCalled();
    } finally {
      act(() => w.root.unmount());
      w.host.remove();
    }
  });
});
