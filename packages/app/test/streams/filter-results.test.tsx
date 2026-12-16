/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import { hitAt, issue, mountStreamFrame, receipt } from "./registered-world.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView ??= () => undefined;
  HTMLElement.prototype.scrollTo ??= () => undefined;
});
afterEach(() => {
  cleanup();
  forgetQuick();
});

for (const place of ["News", "Receipts"] as const) {
  const at = place === "News" ? "#/reads" : "#/receipts";
  const make = place === "News" ? issue : receipt;
  const field = () => screen.getByRole("textbox", { name: `Search ${place}` });
  const filter = (value: string) => fireEvent.change(field(), { target: { value } });

  it(`explains an empty ${place} search on a phone and restores the feed on clear`, async () => {
    mountStreamFrame({ at, phone: true, letters: [make("first", 20, { subject: "Ceramics" })] });
    filter("woodwork");
    expect(
      await screen.findByText(`Nothing in ${place} matches “woodwork”.`, { selector: ".oh-listline-words" }),
    ).toBeTruthy();
    expect(screen.queryByText("All read")).toBeNull();
    filter("");
    expect(await screen.findByRole("heading", { name: "Ceramics" })).toBeTruthy();
  });

  it(`does not declare all ${place} read when the filter hides unread mail`, async () => {
    mountStreamFrame({ at, letters: [make("first", 20, { subject: "Ceramics", unread: true })] });
    filter("woodwork");
    expect(
      await screen.findByText(`Nothing in ${place} matches “woodwork”.`, { selector: ".oh-listline-words" }),
    ).toBeTruthy();
    const line = (text: string) => (_: string, el: Element | null) =>
      el?.tagName === "P" && el.textContent === text;
    expect(screen.queryByText(line("All read"))).toBeNull();
    expect(screen.getByText(line("No message is open"))).toBeTruthy();
  });

  it(`shows matches outside ${place} after Enter on a phone`, async () => {
    const { mail } = mountStreamFrame({
      at,
      phone: true,
      sync: SYNC_SETTLED,
      letters: [make("first", 20, { subject: "Ceramics" })],
    });
    const other = place === "News" ? receipt : issue;
    const message = other("outside", 18, { subject: "Woodwork" });
    Object.assign(mail.engine, {
      search: () => ({ items: [{ message, score: 1, matches: [] }], similar: [] }),
      searchIndexRevision: () => 0,
      serverSearchAvailable: () => false,
      resetStorePages: () => undefined,
    });
    filter("woodwork");
    fireEvent.keyDown(field(), { key: "Enter" });
    const rest = await screen.findByRole("list", { name: "Elsewhere" });
    expect(within(rest).getByText("Woodwork")).toBeTruthy();
  });

  it(`keeps a hidden ${place} selection out of the next bulk action`, async () => {
    mountStreamFrame({
      at,
      letters: [make("first", 20, { subject: "Ceramics" }), make("second", 19, { subject: "Woodwork" })],
    });
    const select = (name: RegExp) =>
      within(screen.getByRole("button", { name }).closest<HTMLElement>("[role=listitem]")!).getByRole(
        "button",
        {
          name: "Select the message",
        },
      );
    fireEvent.click(select(/Ceramics/));
    expect(select(/Ceramics/).getAttribute("aria-pressed")).toBe("true");
    filter("woodwork");
    expect(screen.queryByRole("button", { name: /Ceramics/ })).toBeNull();
    fireEvent.click(select(/Woodwork/));
    filter("");
    await screen.findByRole("button", { name: /Ceramics/ });
    expect(select(/Ceramics/).getAttribute("aria-pressed")).toBe("false");
    expect(select(/Woodwork/).getAttribute("aria-pressed")).toBe("true");
  });
}

it.each([true, false])("opens older receipts from a narrowed feed, phone %s", async (phone) => {
  const { address } = mountStreamFrame({
    phone,
    at: "#/receipts",
    hit: hitAt("receipts", "clay"),
    olderReceipt: receipt("older", 18, { subject: "Pottery supplies" }),
    letters: [receipt("clay", 21, { subject: "Pottery" }), receipt("wood", 19, { subject: "Woodwork" })],
  });
  const older = () => screen.getByRole("button", { name: "Older in Search" });
  expect(await screen.findByRole("button", { name: "Older in Search" })).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "Search Receipts" }), {
    target: { value: "pottery" },
  });
  await screen.findByRole("heading", { name: "Pottery" });
  expect(screen.queryByText("Woodwork")).toBeNull();
  fireEvent.click(older());
  expect(address.read()).toMatch(/^#\/search/);
});
