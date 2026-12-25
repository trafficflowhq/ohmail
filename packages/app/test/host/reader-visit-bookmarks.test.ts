/** @vitest-environment jsdom */
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { fragmentAddress } from "@ohmail/app/host/browser";

/**
 * A reader can open the same letter on separate visits with different scroll positions. Back, Forward and a
 * fresh reader must recover the place of the visit that stands; settings or another letter must never steal it.
 */

const SCOPE = "visit";
/** The addresses the walks move between: two letters and the settings pane. */
const addresses = ["#/ohbox/a", "#/ohbox/b", "#/settings/general"];
/** Only a letter holds a reading place. */
const letters = ["#/ohbox/a", "#/ohbox/b"];

type Reading = { square: string; offset: number };
type Entry = { hash: string; reading: Reading | null };

/** One seeded walk on a window of its own: the scripted opening, then the seeded steps. */
async function walk(seed: number) {
  const dom = new JSDOM("", { url: "https://mail.test/#/ohbox/a" });
  const page = dom.window as unknown as Window;
  page.history.replaceState({ __NA: true, tree: ["mail"] }, "");
  let rolls = seed;
  const draw = (choices: number) => {
    rolls = (Math.imul(rolls, 1664525) + 1013904223) >>> 0;
    return Math.floor((rolls / 4294967296) * choices);
  };
  const model: Entry[] = [{ hash: "#/ohbox/a", reading: null }];
  let cursor = 0;
  try {
    let address = fragmentAddress(page);

    const matches = (note: string) => {
      const entry = model[cursor];
      expect(address.read(), note).toBe(entry.hash);
      expect(address.readReaderPosition!(SCOPE, entry.hash), note).toEqual(entry.reading);
      expect(address.readReaderPosition!("another scope", entry.hash), note).toBeNull();
      const state = page.history.state as { __NA?: boolean; tree?: string[] } | null;
      expect(state?.__NA, note).toBe(true);
      expect(state?.tree, note).toEqual(["mail"]);
    };

    const landed = (hash: string) =>
      vi.waitFor(() => expect(page.location.hash).toBe(hash), { timeout: 2000 });

    const push = (hash: string) => {
      address.write(hash, "push");
      model.length = cursor + 1;
      model.push({ hash, reading: null });
      cursor = model.length - 1;
    };
    const traverse = async (go: () => void, target: string) => {
      const popped = new Promise<void>((resolve) => {
        page.addEventListener("popstate", () => resolve(), { once: true });
      });
      go();
      await popped;
      await landed(target);
    };
    const back = async () => {
      if (cursor === 0) return;
      await traverse(() => page.history.back(), model[cursor - 1].hash);
      cursor -= 1;
    };
    const forward = async () => {
      if (cursor === model.length - 1) return;
      await traverse(() => page.history.forward(), model[cursor + 1].hash);
      cursor += 1;
    };

    // The scripted opening: one letter visited twice at different places, settings in between.
    address.keepReaderPosition!(SCOPE, "#/ohbox/a", { square: "cedar", offset: 12 });
    model[0].reading = { square: "cedar", offset: 12 };
    push("#/settings/general");
    push("#/ohbox/a");
    address.keepReaderPosition!(SCOPE, "#/ohbox/a", { square: "birch", offset: -7 });
    model[2].reading = { square: "birch", offset: -7 };
    await back();
    await back();
    // The first return to the first visit must recover its own place, not the later visit's.
    expect(address.readReaderPosition!(SCOPE, "#/ohbox/a"), `seed ${seed} opening`).toEqual({
      square: "cedar",
      offset: 12,
    });
    matches(`seed ${seed} opening`);
    await forward();
    await forward();
    expect(address.readReaderPosition!(SCOPE, "#/ohbox/a"), `seed ${seed} opening`).toEqual({
      square: "birch",
      offset: -7,
    });
    await back();
    await back();

    // The seeded steps: a save, a push, Back, Forward, or a fresh reader on the same window.
    const actions = ["save", "push", "back", "forward", "recreate"];
    for (let step = 0; step < 32; step += 1) {
      const entry = model[cursor];
      const action = actions[draw(actions.length)];
      const note = `seed ${seed} step ${step}`;
      if (action === "save" && letters.includes(entry.hash)) {
        const reading = { square: `saved-${seed}-${step}`, offset: draw(41) - 20 };
        address.keepReaderPosition!(SCOPE, entry.hash, reading);
        entry.reading = reading;
      } else if (action === "save" || action === "push") {
        const others = addresses.filter((hash) => hash !== entry.hash);
        push(others[draw(others.length)]);
      } else if (action === "back") {
        await back();
      } else if (action === "forward") {
        await forward();
      } else {
        address = fragmentAddress(page);
      }
      matches(note);
    }
  } finally {
    dom.window.close();
  }
}

describe("the reading place each browser visit stands at", () => {
  it("returns from settings to the letter it left, walking seed 44", async () => {
    await walk(44);
  });

  it("returns from settings to the letter it left, walking seed 45", async () => {
    await walk(45);
  });
});
