/** @vitest-environment jsdom */
/**
 * THE PALETTE'S TAG COMMAND IN A TAG'S LIST, over the tests' door of a seat with the palette mounted: while letters
 * are picked the command is off, whatever part offers it; with nothing picked it tags the letter open beside the
 * list, once.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { Frame } from "../../src/frame/Frame.js";
import { NONE } from "../../src/host/index.js";
import { MailGround, mailPlaces, mailReader } from "../../src/mail/index.js";
import { paletteOver } from "../../src/palette/index.js";
import { bodyDouble, fakeMail, letter } from "../reader/support/mail.js";
import { LIST_WORDS, sent } from "../places/list-seat.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

/** The words of the seat's places, plus the palette's and the keys' own. */
const WORDS = { ...LIST_WORDS, palette: searchEn.palette, shortcuts: searchEn.shortcuts } as Messages;

/** The reading column as a host hands it over the mail ground. */
const READER = mailReader({ body: bodyDouble().body, look: NONE });

/** A letter of a day of November; a folder by any name the mail server may give one. */
const at = (
  day: number,
  over: Omit<Partial<EngineMessage>, "folder"> & { folder?: string } = {},
): EngineMessage =>
  letter(over.id ?? `d${day}`, {
    date: new Date(Date.UTC(2026, 10, day, 9)).toISOString(),
    arrivedAt: new Date(Date.UTC(2026, 10, day, 9)).toISOString(),
    ...over,
    folder: (over.folder ?? "INBOX") as EngineMessage["folder"],
  });
const TAG = (id: string, name: string) => ({
  id,
  accountId: "acct-1",
  name,
  hue: "moss",
  createdAt: "2026-01-01",
});
/* Two letters carry Invoices; two carry Receipts. */
const LETTERS = [
  at(10, { id: "ash", subject: "March invoice", labels: ["t1"] }),
  at(11, { id: "birch", subject: "April invoice", labels: ["t1"] }),
  at(12, { id: "cedar", subject: "A receipt", labels: ["t2"] }),
  at(13, { id: "dusk", subject: "Another receipt", labels: ["t2"] }),
];
const MORE = { "tag:t1": TAG("t1", "Invoices"), "tag:t2": TAG("t2", "Receipts") };

function seat(first: string) {
  const mail = fakeMail(LETTERS, [], {}, MORE);
  const engine = {
    ...mail.engine,
    storePagesAvailable: () => false,
    serverAddressSearchAvailable: () => false,
    drainsCompleted: () => 0,
    searchIndexRevision: () => 0,
    storePageRow: (item: EngineMessage) =>
      mail.engine.messageIsGone(item.id)
        ? null
        : (mail.engine.read().get<EngineMessage>("message", item.id) ?? item),
  } as unknown as OhmailEngine;
  const address = fakeAddress(first);
  const { host } = fakeHost({
    engine,
    service: "self",
    scope: "acct-1",
    places: mailPlaces(),
    overs: { palette: paletteOver },
    above: MailGround,
    reader: READER,
    window: fakeWindow("desktop"),
    address,
  });
  render(
    <TextProvider locale="en" messages={WORDS} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
  return { mail, address };
}

const rows = (): HTMLElement[] =>
  screen
    .queryAllByRole("button")
    .filter((button) => button.matches(".oh-row-open"))
    .map((button) => button.parentElement!);
/** A key on whatever has the keyboard, as a person presses it. */
const press = (key: string, more: { ctrlKey?: boolean } = {}): void => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more });
};
/** The circle a letter's row shows for picking, clicked as a finger clicks it. */
const circleOf = (id: string): HTMLElement =>
  document
    .querySelector(`.oh-row[data-id="${id}"]`)!
    .closest(".oh-row-slot")!
    .querySelector<HTMLElement>(".oh-selection-circle")!;
const pick = (id: string): void => fireEvent.click(circleOf(id));
const pressed = (id: string): boolean => circleOf(id).getAttribute("aria-pressed") === "true";
const tagRow = (name: string) =>
  within(screen.getByRole("listbox")).getByRole("option", { name: new RegExp(`Tag: ${name}`) });

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => cleanup());

describe("the palette's tag command in a tag's list", () => {
  it("is off while letters are picked, and sends no tag though a letter stands open beside the list", async () => {
    const { mail, address } = seat("#/tag/t1");
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    pick("birch");
    pick("ash");
    await vi.waitFor(() => {
      expect(pressed("birch")).toBe(true);
      expect(pressed("ash")).toBe(true);
    });
    fireEvent.click(rows()[0]!);
    await vi.waitFor(() => expect(address.read()).toBe("#/tag/t1/m/birch"));
    const before = sent(mail).length;
    press("k", { ctrlKey: true });
    const row = await vi.waitFor(() => tagRow("Invoices"));
    expect((row as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(row);
    expect(sent(mail)).toHaveLength(before);
  });

  it("tags the open letter once when nothing is picked", async () => {
    const { mail, address } = seat("#/tag/t1");
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    fireEvent.click(rows()[0]!);
    await vi.waitFor(() => expect(address.read()).toBe("#/tag/t1/m/birch"));
    press("k", { ctrlKey: true });
    const row = await vi.waitFor(() => tagRow("Invoices"));
    expect((row as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(row);
    await vi.waitFor(() =>
      expect(sent(mail).filter((line) => line.startsWith("tag_assign"))).toEqual(["tag_assign birch t1"]),
    );
  });

  it("is off in another tag's list with its letter open and its letters picked", async () => {
    const { mail, address } = seat("#/tag/t2");
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    pick("dusk");
    pick("cedar");
    await vi.waitFor(() => {
      expect(pressed("dusk")).toBe(true);
      expect(pressed("cedar")).toBe(true);
    });
    fireEvent.click(rows()[0]!);
    await vi.waitFor(() => expect(address.read()).toBe("#/tag/t2/m/dusk"));
    const before = sent(mail).length;
    press("k", { ctrlKey: true });
    const row = await vi.waitFor(() => tagRow("Receipts"));
    expect((row as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(row);
    expect(sent(mail)).toHaveLength(before);
  });

  it("is on again once the picks are cleared", async () => {
    const { mail } = seat("#/tag/t1");
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    pick("birch");
    pick("ash");
    await vi.waitFor(() => {
      expect(pressed("birch")).toBe(true);
      expect(pressed("ash")).toBe(true);
    });
    pick("birch");
    pick("ash");
    await vi.waitFor(() => {
      expect(pressed("birch")).toBe(false);
      expect(pressed("ash")).toBe(false);
    });
    press("k", { ctrlKey: true });
    const row = await vi.waitFor(() => tagRow("Invoices"));
    expect((row as HTMLButtonElement).disabled).toBe(false);
    expect(sent(mail)).toHaveLength(0);
  });
});
