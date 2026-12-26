import { expect, it } from "vitest";
import { mayFetchUnasked, mayWarmFiles } from "../src/engine/attachment-items.js";

it("only warms a known ordinary letter on both sides of a move", () => {
  const letter = { folder: "INBOX", sensitivity: { sensitive: false } };
  const body = { state: "ready" };
  expect(mayWarmFiles(letter, body)).toBe(true);
  for (const folder of ["ohmail/News", "Kiln/2026", "INBOX/Clients", "Spammers and other friends"]) {
    expect(mayWarmFiles({ ...letter, folder }, body), folder).toBe(true);
  }
  expect(mayWarmFiles(undefined, body)).toBe(false);
  expect(mayWarmFiles({ folder: "INBOX" }, body)).toBe(false);
  expect(mayWarmFiles({ ...letter, sensitivity: { sensitive: true } }, body)).toBe(false);
  expect(mayWarmFiles({ ...letter, protected: {} }, body)).toBe(false);
  for (const folder of [
    "ohmail/Screener", "ohmail/Screened", "ohmail/Quarantine",
    // The mail provider's own, however it spells them, and at any depth.
    "Spam", "Junk", "Junk E-mail", "INBOX/Junk", "INBOX.Spam", "[Gmail]/Spam", "Unerwünscht", "Trash",
  ]) {
    expect(mayWarmFiles({ ...letter, folder }, body), folder).toBe(false);
    expect(mayWarmFiles({ ...letter, physicalFolder: folder }, body), folder).toBe(false);
  }
});

it("only warms a letter whose text is here, and none that is kept back", () => {
  const letter = { folder: "INBOX", sensitivity: { sensitive: false } };
  for (const body of [undefined, { state: "loading" }, { state: "failed" }]) expect(mayWarmFiles(letter, body)).toBe(false);
  for (const withheld of ["junk_filed", "expunged", "too_large", "storage_cap"]) {
    expect(mayWarmFiles(letter, { state: "ready", withheld }), withheld).toBe(false);
  }
  expect(mayWarmFiles(letter, { state: "ready", withheld: null })).toBe(true);
});

it("fetches nothing unasked for an open letter that lies apart or whose text is kept back", () => {
  const body = { state: "ready", withheld: null };
  for (const side of ["folder", "physicalFolder"] as const) {
    const at = (folder: string) => ({ folder: "INBOX", [side]: folder });
    for (const folder of ["ohmail/Screened", "ohmail/Quarantine", "Spam", "INBOX/Junk E-mail", "[Gmail]/Spam"]) {
      for (const waited of [false, true]) expect(mayFetchUnasked(at(folder), body, waited), `${side} ${folder}`).toBe(false);
    }
    // The Screener shows the invitation of a letter that waits there: only what moved there since is left alone.
    expect(mayFetchUnasked(at("ohmail/Screener"), body, true)).toBe(true);
    expect(mayFetchUnasked(at("ohmail/Screener"), body, false)).toBe(false);
  }
  expect(mayFetchUnasked({ folder: "INBOX" }, { ...body, withheld: "junk_filed" }, true)).toBe(false);
  // What the text draws does not wait for more than that: a sensitive letter's, one this device does not hold.
  expect(mayFetchUnasked({ folder: "INBOX" }, undefined, false)).toBe(true);
  expect(mayFetchUnasked(undefined, undefined, false)).toBe(true);
});
