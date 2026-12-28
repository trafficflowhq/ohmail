/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { PROVIDERS } from "@ohmail/app-logic/mailboxes/connect/providers";
import { ProviderChoice } from "../../../src/mailboxes/connect/ProviderChoice.js";
import type { Drawn } from "../../../src/mailboxes/connect/drawn.js";
import { P } from "./support.js";

vi.mock("../../../src/mailboxes/connect/Lines.js", () => ({ WaysOut: () => null }));

afterEach(cleanup);

/** The standalone chooser as the frame mounts it: nothing chosen, no address typed, callbacks recorded. */
function mount(words: Record<string, string>) {
  const choose = vi.fn();
  const lookUp = vi.fn();
  const onPick = vi.fn();
  const form = {
    state: { typed: { address: "" } },
    presets: PROVIDERS,
    preset: null,
    bridgeLabel: "Proton Mail",
    bridged: false,
    code: null,
    choose,
    lookUp,
    type: vi.fn(),
    stopCode: vi.fn(),
  };
  const drawn = {
    form,
    ask: { purpose: { kind: "standalone" }, later: vi.fn() },
    door: { localServerWait: false },
    words: { address: { ns: "mailboxes", key: "address" } },
    say: () => "Address",
    text: () => (key: string) => words[key] ?? key,
  } as unknown as Drawn;
  const page = (material: ReactNode, _back: (() => void) | null, blank?: ReactNode): ReactNode => (
    <div>
      {material}
      {blank}
    </div>
  );
  render(<ProviderChoice drawn={drawn} page={page} onPick={onPick} returning={{ current: false }} />);
  return { choose, lookUp, onPick };
}

/** Called with these arguments exactly once. */
function once(spy: ReturnType<typeof vi.fn>, ...args: unknown[]): void {
  expect(spy).toHaveBeenCalledTimes(1);
  expect(spy).toHaveBeenCalledWith(...args);
}

function typeAndPressEnter(typed: string): void {
  const box = document.querySelector<HTMLInputElement>("input")!;
  fireEvent.change(box, { target: { value: typed } });
  fireEvent.keyDown(box, { key: "Enter" });
}

describe("the standalone chooser opens the bridge instructions by name", () => {
  it("the bridge provider's name opens the instructions, and nothing else is called", () => {
    const { choose, lookUp, onPick } = mount({
      ...P,
      protonShort: "Proton",
      protonNote: "Bridge instructions",
    });
    typeAndPressEnter(" Proton ");
    expect(document.body.textContent).toContain("Bridge instructions");
    expect(lookUp, "the name matches the bridge, so no lookup goes out").not.toHaveBeenCalled();
    expect(choose, "the bridge opens instead of choosing").not.toHaveBeenCalled();
    expect(onPick, "the bridge opens instead of picking").not.toHaveBeenCalled();
  });

  it("a brand name still picks its provider and says it is not manual", () => {
    const { choose, lookUp, onPick } = mount({ ...P });
    typeAndPressEnter("Gmail");
    expect(lookUp, "a match was typed, so no lookup goes out").not.toHaveBeenCalled();
    once(choose, "gmail");
    once(onPick, false);
  });
});
