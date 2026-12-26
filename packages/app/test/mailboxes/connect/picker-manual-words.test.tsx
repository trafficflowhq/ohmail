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

/** The chooser as the frame mounts it: nothing chosen, no address typed, every callback only recorded. */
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
    ask: { purpose: { kind: "firstRun" }, later: vi.fn() },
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

/** Whether the tile wearing this name is dimmed; a missing tile counts as dimmed. */
function tileDimmed(name: string): boolean {
  const tile = [...document.querySelectorAll<HTMLElement>(".oh-choicetiles-tile")].find((el) =>
    (el.querySelector("button")?.textContent ?? "").includes(name),
  );
  return tile?.hasAttribute("data-dim") ?? true;
}

describe("the chooser matches the manual tile by the name it prints", () => {
  it("the short name the tile wears picks it when the words are not English", () => {
    const { choose, lookUp, onPick } = mount({ ...P, otherShort: "Andere (IMAP)" });
    typeAndPressEnter("Andere");
    expect(lookUp, "a match was typed, so no lookup goes out").not.toHaveBeenCalled();
    once(choose, "imap");
    once(onPick, true);
    expect(tileDimmed("Andere (IMAP)")).toBe(false);
  });

  it("the printed name picks it on a fresh English mount", () => {
    const { choose, lookUp, onPick } = mount({ ...P });
    typeAndPressEnter("Other (IMAP)");
    expect(lookUp, "a match was typed, so no lookup goes out").not.toHaveBeenCalled();
    once(choose, "imap");
    once(onPick, true);
    expect(tileDimmed("Other (IMAP)")).toBe(false);
  });

  it("a brand name still picks its provider and says it is not manual", () => {
    const { choose, lookUp, onPick } = mount({ ...P });
    typeAndPressEnter("Outlook");
    expect(lookUp, "a match was typed, so no lookup goes out").not.toHaveBeenCalled();
    expect(choose).toHaveBeenCalledWith("microsoft");
    expect(onPick).toHaveBeenCalledWith(false);
  });
});
