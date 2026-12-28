/** @vitest-environment jsdom */
import { act, startTransition, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  KeymapContext,
  useCursorPlacer,
  useKeyBindings,
  useKeymapStore,
  useOptionalKeyBindings,
  type KeyBinding,
} from "../src/keys/keymap.js";

/** A promise that never settles suspends the switch away from the letter already on screen. */
const foreverPending = new Promise<never>(() => {});
const attempts: string[] = [];

type Letter = "A" | "B" | "C";

function press(key: string) {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
}

function Part({ which, record }: { which: Letter; record: (line: string) => void }) {
  attempts.push(which);
  const declared: KeyBinding[] = [
    { chord: "j", group: "navigate", label: "the next", run: () => record(`${which}j`) },
    {
      chord: "p",
      group: "message",
      label: "the verb",
      disabled: true,
      disabledReason: "no_cursor",
      run: () => {},
    },
  ];
  useKeyBindings(declared);
  const held: KeyBinding[] = [{ chord: "k", group: "navigate", label: "k", run: () => record(`${which}k`) }];
  useOptionalKeyBindings(() => held);
  useCursorPlacer(() => {
    record(`${which}p`);
    return true;
  });
  if (which === "B") throw foreverPending;
  return <p>{which}</p>;
}

function Parent({ which, record }: { which: Letter; record: (line: string) => void }): ReactNode {
  return (
    <KeymapContext.Provider value={useKeymapStore()}>
      <Suspense fallback={null}>
        <Part which={which} record={record} />
      </Suspense>
    </KeymapContext.Provider>
  );
}

let hadActEnvironment: boolean | undefined;
beforeEach(() => {
  const scope = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  hadActEnvironment = scope.IS_REACT_ACT_ENVIRONMENT;
  scope.IS_REACT_ACT_ENVIRONMENT = true;
  attempts.length = 0;
});
afterEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = hadActEnvironment;
});

describe("the shortcuts of the letter still on screen during a suspended switch", () => {
  it("runs the visible letter's chords while the switch to the next is suspended", () => {
    const log: string[] = [];
    const record = (line: string) => log.push(line);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() => root.render(<Parent which="A" record={record} />));
      act(() => {
        startTransition(() => root.render(<Parent which="B" record={record} />));
      });
      expect(attempts).toEqual(["A", "B"]);
      expect(host.textContent).toBe("A");
      press("j");
      press("k");
      press("p");
      expect(log).toEqual(["Aj", "Ak", "Ap"]);
      log.length = 0;
      act(() => root.render(<Parent which="C" record={record} />));
      expect(host.textContent).toBe("C");
      press("j");
      press("k");
      press("p");
      expect(log).toEqual(["Cj", "Ck", "Cp"]);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
