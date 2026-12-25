/** @vitest-environment jsdom */
/**
 * A reader retries a failed copy on the Cc card: a second press before the first settles asks nothing new, every
 * refusal keeps the card open with the plain failure sentence, the next retry clears that sentence while it is
 * pending, and when the host finally takes the write the card closes. Afterwards the card still leads on to
 * everything from and to the address, and the way there costs no copy.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PlaceEntry } from "../../src/frame/contract.js";
import { letter, mountReader, READER_PLACE, WRITE_PLACE } from "./support/mail.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const ADDRESS_PLACE: PlaceEntry = {
  id: "address",
  body: "address",
  rail: null,
  panes: { kind: "wide", Wide: () => <p>everything with one address</p> },
};

/** The Cc person of the open letter: the card names them and the copy takes the stored form. */
const CC = { name: "Ada", address: "ada@xn--bcher-kva.example" };

const FAILED = "The address could not be copied. Try again.";

function openCard(
  host: Parameters<typeof mountReader>[0]["host"] = {},
  copy?: (text: string) => Promise<boolean>,
) {
  const made = mountReader({
    letters: [letter("m1", { cc: [CC] })],
    open: "m1",
    host,
    ...(copy ? { parts: { copy } } : {}),
  });
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Ada" }));
  });
  return { ...made, card: () => screen.queryByRole("dialog", { name: "Options for Ada" }) };
}

/** The host's clipboard as a queue: every ask waits on its own promise, settled by the test. */
function deferredClipboard() {
  const pending: { text: string; resolve: (copied: boolean) => void; reject: (cause: Error) => void }[] = [];
  const copy = (text: string): Promise<boolean> => {
    let settle!: (copied: boolean) => void;
    let refuse!: (cause: Error) => void;
    const asked = new Promise<boolean>((resolve, reject) => {
      settle = resolve;
      refuse = reject;
    });
    pending.push({ text, resolve: settle, reject: refuse });
    return asked;
  };
  return { pending, copy };
}

/** The plan's draws: one number at a time, the same sequence for the same seed. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

/** Three trips per seed: one to three failures each, then the last attempt of the trip takes. */
async function walkSeed(seed: number) {
  const next = seeded(seed);
  const clipboard = deferredClipboard();
  const { card, address } = openCard(
    { places: { ohbox: READER_PLACE, write: WRITE_PLACE, address: ADDRESS_PLACE } },
    clipboard.copy,
  );
  let turn = 0;
  for (let trip = 0; trip < 3; trip++) {
    if (trip > 0) {
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Ada" }));
      });
    }
    expect(card(), `seed ${seed}, trip ${trip + 1} opens again`).not.toBeNull();
    const fails = (next() % 3) + 1;
    for (let f = 0; f < fails; f++) {
      const before = clipboard.pending.length;
      await act(async () => {
        const button = within(card()!).getByRole("button", { name: "Copy address" });
        fireEvent.click(button);
        fireEvent.click(button);
      });
      expect(
        clipboard.pending.length - before,
        `seed ${seed}, turn ${turn}: the second press asks nothing new`,
      ).toBe(1);
      expect(clipboard.pending[before].text, `seed ${seed}, turn ${turn}: the stored form`).toBe(CC.address);
      expect(
        within(card()!).queryByText(FAILED),
        `seed ${seed}, turn ${turn}: a retry clears the failure while it is pending`,
      ).toBeNull();
      const kind = next() % 2;
      await act(async () => {
        if (kind === 0) clipboard.pending[before].resolve(false);
        else clipboard.pending[before].reject(new Error("the host refuses the write"));
      });
      turn += 1;
      expect(card(), `seed ${seed}, turn ${turn}: a refusal keeps the card open`).not.toBeNull();
      expect(
        within(card()!).getByText(FAILED),
        `seed ${seed}, turn ${turn} ${kind === 0 ? "false" : "rejection"}: the failure says so`,
      ).toBeTruthy();
    }
    const before = clipboard.pending.length;
    await act(async () => {
      const button = within(card()!).getByRole("button", { name: "Copy address" });
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(
      clipboard.pending.length - before,
      `seed ${seed}, trip ${trip + 1}: one ask for the double press`,
    ).toBe(1);
    expect(clipboard.pending[before].text).toBe(CC.address);
    await act(async () => {
      clipboard.pending[before].resolve(true);
    });
    expect(card(), `seed ${seed}, trip ${trip + 1}: the copy takes, the card closes`).toBeNull();
  }
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Ada" }));
  });
  expect(card()).not.toBeNull();
  const asked = clipboard.pending.length;
  act(() => {
    fireEvent.click(within(card()!).getByRole("menuitem", { name: "Everything from and to this address" }));
  });
  expect(decodeURIComponent(address.read())).toBe(`#/address/${CC.address}`);
  expect(clipboard.pending.length, "no copy on the way to the address").toBe(asked);
}

describe("retry a failed copy on the Cc card before opening their mail", () => {
  it("keeps the card and its failure sentence across the draws of seed 81", async () => {
    await walkSeed(81);
  });
  it("keeps the card and its failure sentence across the draws of seed 82", async () => {
    await walkSeed(82);
  });
});
