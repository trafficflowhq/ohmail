/** @vitest-environment jsdom */
/**
 * ONE PRESS SENDS A SENDER TO A PLACE, from the open letter's pill: the place's sign says where their mail goes, its
 * popover holds the four places and the sender card, and a choice does what the card does with its defaults.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { letter, mountReader, READER_PLACE } from "./support/mail.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

const SCREENER = { ...READER_PLACE, id: "screener", body: "screener" } as const;

function open(size: "desktop" | "phone" = "desktop", seed = letter("seed")) {
  const made = mountReader({
    letters: [seed],
    open: seed.id,
    size,
    host: { places: { ohbox: READER_PLACE, screener: SCREENER } },
  });
  /* The place's popover names the sender by address; the report still names them as the Screener does. */
  const who = seed.from.address;
  const name = seed.from.name || seed.from.address;
  return { ...made, seed, who, name };
}
const pill = () => screen.getByRole("toolbar");
const popover = (who: string) => screen.queryByRole("menu", { name: `${who} goes to` });

describe("the place in the open letter's pill", () => {
  it("keeps the read word ahead of the two adjacent circles", () => {
    open();
    const ids = Array.from(pill().querySelectorAll("button:not([hidden])"), (b) => b.getAttribute("data-id"));
    expect(ids.indexOf("read")).toBeLessThan(ids.indexOf("later"));
    expect(ids.indexOf("later") + 1).toBe(ids.indexOf("place"));
  });

  it("lets the pointer cross to the menu and pins a pressed group", () => {
    vi.useFakeTimers();
    try {
      open();
      const later = within(pill()).getByRole("button", { name: "Later, Park, Resurface" });
      fireEvent.mouseOver(later);
      expect(later.getAttribute("aria-expanded")).toBe("true");
      fireEvent.mouseOut(later);
      act(() => vi.advanceTimersByTime(79));
      expect(later.getAttribute("aria-expanded")).toBe("true");
      act(() => vi.advanceTimersByTime(1));
      expect(later.getAttribute("aria-expanded")).toBe("false");
      fireEvent.mouseOver(later);
      fireEvent.click(later);
      fireEvent.mouseOut(later);
      act(() => vi.advanceTimersByTime(100));
      expect(later.getAttribute("aria-expanded")).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens no menu under a pointer that rests where the next letter's bar is drawn", () => {
    open();
    const more = pill().querySelector<HTMLButtonElement>("[data-more]")!;
    const at = { clientX: 40, clientY: 30 };
    fireEvent.mouseMove(more, at);
    fireEvent.mouseOver(more, at);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.mouseOver(more, { clientX: 41, clientY: 30 });
    expect(more.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens More on Delete by its key, as the last entry", () => {
    open();
    fireEvent.keyDown(document.body, { key: "d" });
    const items = within(screen.getByRole("menu", { name: "More" })).getAllByRole("menuitem");
    expect(document.activeElement).toBe(items.at(-1));
    expect(document.activeElement?.textContent).toContain("Delete");
  });

  it("opens a group with ArrowUp and restores focus after Escape", () => {
    open();
    const later = within(pill()).getByRole("button", { name: "Later, Park, Resurface" });
    later.focus();
    fireEvent.keyDown(later, { key: "ArrowUp" });
    expect(document.activeElement?.textContent).toContain("Later");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("Park");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(later);
  });

  it("switches groups, dismisses an outside press and opens the card on right click", () => {
    open();
    const place = pill().querySelector<HTMLButtonElement>('[data-id="place"]')!;
    const later = pill().querySelector<HTMLButtonElement>('[data-id="later"]')!;
    fireEvent.mouseOver(later);
    fireEvent.mouseOut(later);
    fireEvent.mouseOver(place);
    expect(later.getAttribute("aria-expanded")).toBe("false");
    expect(place.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(place);
    fireEvent.pointerDown(document.body);
    expect(place.getAttribute("aria-expanded")).toBe("false");
    fireEvent.contextMenu(place);
    expect(screen.getByRole("dialog", { name: /^Options for/ })).toBeTruthy();
  });

  it("opens the selected place from the keyboard and keeps a group shortcut local", async () => {
    // By day: before the morning's hour the same choice reads "This morning".
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 9, 11) });
    open();
    const place = pill().querySelector<HTMLButtonElement>('[data-id="place"]')!;
    fireEvent.keyDown(place, { key: " " });
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    const later = pill().querySelector<HTMLButtonElement>('[data-id="later"]')!;
    fireEvent.keyDown(later, { key: "Enter" });
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "b" }));
    expect(screen.queryByRole("menu", { name: "Later" })).toBeNull();
    expect(screen.getByText("Tomorrow", { exact: false })).toBeTruthy();
  });

  it("stands after the verbs as the sender's place, and opens the four places upward", () => {
    const { who } = open();
    const place = within(pill()).getByRole("button", { name: new RegExp(`^${who} goes to`) });
    expect(place.getAttribute("aria-haspopup")).toBe("menu");
    expect(place.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      fireEvent.click(place);
    });
    expect(place.getAttribute("aria-expanded")).toBe("true");
    const menu = popover(who)!;
    const places = within(menu).getAllByRole("menuitemradio");
    expect(places.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Ohbox"),
      expect.stringContaining("News"),
      expect.stringContaining("Receipts"),
      expect.stringContaining("Screen out"),
    ]);
    expect(places.map((item) => item.getAttribute("aria-keyshortcuts"))).toEqual(["o", "r", "c", "n"]);
    expect(within(menu).getByRole("menuitem", { name: `Screening for ${who}` })).toBeTruthy();
  });

  it("holds Later, Park and Resurface under Later, and Tag and Move leave the pill", () => {
    open();
    const later = within(pill()).getByRole("button", { name: "Later, Park, Resurface" });
    expect(later.getAttribute("aria-haspopup")).toBe("menu");
    expect(within(pill()).queryByRole("button", { name: /^Park/ })).toBeNull();
    expect(within(pill()).queryByRole("button", { name: /^Resurface/ })).toBeNull();
    expect(within(pill()).queryByRole("button", { name: /^Screening/ })).toBeNull();
    act(() => {
      fireEvent.click(later);
    });
    const menu = screen.getByRole("menu", { name: "Later" });
    expect(
      within(menu)
        .getAllByRole("menuitemradio")
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining("Later"),
      expect.stringContaining("Park"),
      expect.stringContaining("Resurface"),
    ]);
  });

  it.each([
    ["desktop", 34],
    ["phone", 30],
  ] as const)("shortens only the local part on %s", (size, limit) => {
    const seed = letter("long");
    seed.from = { ...seed.from, address: "long".repeat(12) + seed.from.address };
    const { who } = open(size, seed);
    const place = pill().querySelector<HTMLButtonElement>('[data-id="place"]')!;
    fireEvent.click(place);
    const heading = screen.getByRole("heading", { name: /goes to$/ });
    const address = heading.textContent!.replace(" goes to", "");
    expect(address.length).toBe(limit);
    expect(address.endsWith("…" + who.slice(who.lastIndexOf("@")))).toBe(true);
    expect(heading.title).toBe(who);
  });

  it("returns the phone to its list, then restores the letter with keyboard Undo", async () => {
    const { who, seed, name, host } = open("phone");
    fireEvent.click(pill().querySelector('[data-id="place"]')!);
    await act(async () =>
      fireEvent.click(within(popover(who)!).getByRole("menuitemradio", { name: /News/ })),
    );
    const report = screen.getByRole("button", { name: /Undo/ }).closest('[role="status"]')!;
    expect(report.querySelector(".oh-report-said")?.textContent).toBe(name + " · News");
    expect(report.querySelector(".oh-report-said .oh-dot")).toBeTruthy();
    expect(host.device.address.read()).not.toContain(seed.id);
    await act(async () => fireEvent.keyDown(document.body, { key: "z" }));
    expect(host.device.address.read()).toContain(seed.id);
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
  });

  it("one press sends the sender with the card's defaults: a rule for future mail, and Undo stands", async () => {
    const { who, name, mail } = open();
    act(() => {
      fireEvent.click(within(pill()).getByRole("button", { name: new RegExp(`^${who} goes to`) }));
    });
    await act(async () => {
      fireEvent.click(within(popover(who)!).getByRole("menuitemradio", { name: /News/ }));
    });
    expect(popover(who)).toBeNull();
    const said = screen.getAllByRole("status").map((s) => s.textContent ?? "");
    expect(said.some((line) => line.includes(name) && line.includes("News"))).toBe(true);
    /* The card's defaults ride the held press: this address, a rule for future mail, the mail already here moved. */
    const held = Object.keys(localStorage).map((key) => localStorage.getItem(key) ?? "");
    expect(held.some((v) => v.includes('"makeRule":true') && v.includes('"applyRetro":true'))).toBe(true);
    expect(held.some((v) => v.includes('"dest":"reads"'))).toBe(true);
    /* Undo takes it back before anything is sent. */
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    });
    expect(mail.mutations.filter((m) => m.kind === "rule_create")).toEqual([]);
  });

  it("s opens the place's popover; s then r sends to News; s s opens the sender card", async () => {
    const { who } = open();
    act(() => {
      fireEvent.keyDown(document.body, { key: "s" });
    });
    const menu = popover(who)!;
    expect(menu).not.toBeNull();
    act(() => {
      fireEvent.keyDown(document.activeElement ?? menu, { key: "s" });
    });
    expect(popover(who)).toBeNull();
    expect(screen.getByRole("dialog", { name: /^Options for/ })).toBeTruthy();
  });

  it("s then r sends the sender to News from the keys, with Undo", async () => {
    const { who, name } = open();
    act(() => {
      fireEvent.keyDown(document.body, { key: "s" });
    });
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "r" });
    });
    expect(popover(who)).toBeNull();
    const said = screen.getAllByRole("status").map((s) => s.textContent ?? "");
    expect(said.some((line) => line.includes(name) && line.includes("News"))).toBe(true);
    expect(screen.getByRole("button", { name: /Undo/ })).toBeTruthy();
  });

  it("is not offered where one's own mail or no Screener stands", () => {
    const seed = letter("seed");
    mountReader({ letters: [seed], open: seed.id });
    expect(within(pill()).queryByRole("button", { name: /goes to/ })).toBeNull();
  });
});

describe("the place's sign", () => {
  it("is read from the mirror once, not again on every redraw of the letter", () => {
    const { mail } = open();
    const reader = mail.engine.verbRead();
    const list = vi.spyOn(reader, "list");
    const walks = () => list.mock.calls.filter(([type]) => type === "message").length;
    const place = pill().querySelector<HTMLButtonElement>('[data-id="place"]')!;
    /* Opening and closing the popover draws the pill twice more; the sign stands as it was read. */
    act(() => {
      fireEvent.click(place);
    });
    act(() => {
      fireEvent.pointerDown(document.body);
    });
    expect(place.getAttribute("aria-expanded")).toBe("false");
    expect(walks()).toBe(0);
  });
});
