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

/** The chooser as the frame mounts it, the same stand-in the manual-words test uses. */
function mount() {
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
    text: () => (key: string) => P[key] ?? key,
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

function pressEnter(): void {
  const box = document.querySelector<HTMLInputElement>("input")!;
  fireEvent.keyDown(box, { key: "Enter" });
}

describe("an empty chooser field stays put on Enter", () => {
  it("an empty field and two spaces do nothing but keep the input", () => {
    const { choose, lookUp, onPick } = mount();
    const box = document.querySelector<HTMLInputElement>("input")!;
    pressEnter();
    fireEvent.change(box, { target: { value: "  " } });
    pressEnter();
    expect(choose).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
    expect(lookUp).not.toHaveBeenCalled();
    expect(document.querySelector("input")).toBe(box);
  });

  it("a typed brand name still picks its provider", () => {
    const { choose, lookUp, onPick } = mount();
    const box = document.querySelector<HTMLInputElement>("input")!;
    fireEvent.change(box, { target: { value: "Outlook" } });
    pressEnter();
    expect(lookUp).not.toHaveBeenCalled();
    once(choose, "microsoft");
    once(onPick, false);
  });
});
