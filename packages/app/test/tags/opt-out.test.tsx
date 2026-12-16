/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import settingsTags from "../../messages/settings-tags.en.json" with { type: "json" };
import settings from "../../messages/settings.en.json" with { type: "json" };
import search from "../../messages/search.en.json" with { type: "json" };
import { fixtureSearchIndex } from "../../../../test/support/engine-fixtures.js";
import { Frame } from "../../src/frame/Frame.js";
import { BrowserTagsPane } from "../../src/settings/browser/TagsSettings.js";
import { TextProvider } from "../../src/text/index.js";
import { LIST_WORDS, listFrame } from "../places/list-seat.js";
import { letter } from "../reader/support/mail.js";
import { fakeWindow } from "../support/fake-window.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(cleanup);

function mailbox(room: "desktop" | "phone" | "fold", scope = "account") {
  const message = letter("bill", { subject: "Monthly bill", labels: ["invoices"] });
  const tag = { id: "invoices", name: "Invoices", hue: "moss" };
  const paid = letter("paid", { subject: "Paid invoice", labels: [tag.id] });
  const rule = {
    id: "filing",
    kind: "sender",
    match: paid.from.address,
    subjectContains: paid.subject,
    destination: "INBOX",
    provenance: "manual",
    enabled: true,
    priority: 0,
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: paid.date,
    updatedAt: paid.date,
  };
  const { host, address, mail } = listFrame({
    room: room === "fold" ? "desktop" : room,
    scope,
    letters: [message, paid, letter("refund", { subject: "Bill refund" })],
    more: { "tag:invoices": tag, "rule:filing": rule },
    first: "#/history/m/bill",
    engine: (mail) => ({
      search: (query: string) => fixtureSearchIndex(mail.engine.read()).search(query),
      searchIndexRevision: () => 0,
      warmSearchIndex: async () => {},
      serverSearchAvailable: () => false,
      resetStorePages: () => {},
      storePagesRevision: () => 0,
    }),
    also: () => ({
      settings: {
        id: "settings",
        body: "settings",
        rail: null,
        panes: { kind: "wide", Wide: BrowserTagsPane },
      },
    }),
  });
  const window =
    room === "fold"
      ? fakeWindow({ width: 800, height: 900, pointer: "coarse", posture: "book", reducedMotion: false })
      : host.device.window;
  const mounted = render(
    <TextProvider
      locale="en"
      timeZone="Europe/Zurich"
      messages={{ ...LIST_WORDS, ...settingsTags, ...settings, ...search }}
    >
      <Frame host={{ ...host, device: { ...host.device, window } }} />
    </TextProvider>,
  );
  return { ...mounted, address, mail, tag, rule, visit: (hash: string) => act(() => address.visit(hash)) };
}

function expectReaderTag(enabled: boolean) {
  const bar = within(screen.getByRole("toolbar", { name: "Actions" }));
  const direct = bar.queryByRole("button", { name: "Tag" }) !== null;
  const more = bar.queryByRole("button", { name: "More" });
  let folded = false;
  if (more) {
    fireEvent.click(more);
    const menu = within(screen.getByRole("menu"));
    folded = menu.queryByRole("menuitem", { name: "Tag" }) !== null;
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  }
  expect(direct || folded).toBe(enabled);
}

function expectRailTags(room: "desktop" | "phone", enabled: boolean, visit: (hash: string) => void) {
  if (room === "phone") {
    visit("#/receipts");
    const dock = within(screen.getByRole("navigation", { name: "Places" }));
    fireEvent.click(dock.getByRole("button", { name: "More" }));
    const drawer = within(screen.getByRole("dialog", { name: "More" }));
    expect(drawer.queryByRole("button", { name: "Tags" }) !== null).toBe(enabled);
    fireEvent.click(drawer.getByRole("button", { name: /^Ohbox\b/ }));
  } else {
    const rail = within(screen.getByRole("navigation", { name: "Places" }));
    expect(rail.queryByRole("button", { name: "Tags" }) !== null).toBe(enabled);
  }
}

it.each(["desktop", "phone"] as const)(
  "turns off and restores tag controls in the %s mailbox",
  async (room) => {
    const { mail, tag, rule, visit } = mailbox(room);
    expectReaderTag(true);
    expect(document.querySelector(".oh-tag")?.textContent).toBe("Invoices");
    visit("#/ohbox");
    expectRailTags(room, true, visit);
    const paidRow = async () => (await screen.findByRole("button", { name: /Paid invoice/ })).parentElement!;
    expect(within(await paidRow()).getByText("Invoices")).toBeTruthy();

    visit("#/settings/tags");
    const toggle = () => screen.getByRole("switch", { name: "Use tags" });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Invoices")).toBeTruthy();
    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();

    visit("#/history/m/bill");
    expectReaderTag(false);
    expect(screen.queryByText("Invoices", { selector: ".oh-tag" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("toolbar", { name: "Actions" }), { key: "t" });
    expect(screen.queryByRole("menu", { name: "Tag" })).toBeNull();
    visit("#/history");
    const row = await screen.findByRole("button", { name: /Monthly bill/ });
    fireEvent.contextMenu(row);
    expect(screen.queryByRole("menuitem", { name: "Tag" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    visit("#/ohbox");
    expectRailTags(room, false, visit);
    const paid = await paidRow();
    expect(within(paid).queryByText("Invoices")).toBeNull();
    fireEvent.contextMenu(paid);
    expect(screen.queryByRole("menuitem", { name: "Tag" })).toBeNull();
    if (room === "phone") fireEvent.click(document.querySelector("[data-veil]")!);
    else fireEvent.click(screen.getByRole("menuitem", { name: "Select" }));
    const selection = screen.getByRole("toolbar", { name: "Selection" });
    expect(within(selection).queryByRole("button", { name: "Tag" })).toBeNull();
    fireEvent.keyDown(selection, { key: "t" });
    expect(screen.queryByRole("menu", { name: "Tag" })).toBeNull();

    visit("#/settings/tags");
    fireEvent.click(toggle());
    visit("#/history/m/bill");
    expectReaderTag(true);
    expect(screen.getByText("Invoices", { selector: ".oh-tag" })).toBeTruthy();
    expect(mail.engine.read().get("tag", tag.id)).toEqual(tag);
    expect(mail.engine.read().get("rule", rule.id)).toEqual(rule);
    expect(mail.engine.read().get("message", "bill")).toMatchObject({ labels: [tag.id] });
    visit("#/ohbox");
    expectRailTags(room, true, visit);
    expect(within(await paidRow()).getByText("Invoices")).toBeTruthy();
    expect(mail.mutations.filter(({ kind }) => kind.startsWith("tag_"))).toEqual([]);
  },
);

it("reclaims the tag line in a folded reading header when tags are off", () => {
  const { container, visit } = mailbox("fold");
  const peopleLine = () => container.querySelector(".oh-readinghead-people");
  expect(peopleLine()).not.toBeNull();

  visit("#/settings/tags");
  fireEvent.click(screen.getByRole("switch", { name: "Use tags" }));
  visit("#/history/m/bill");

  expect(peopleLine()).toBeNull();
});

it("remembers the choice on remount for the same account", () => {
  const first = mailbox("desktop");
  first.visit("#/settings/tags");
  fireEvent.click(screen.getByRole("switch", { name: "Use tags" }));
  first.unmount();
  const second = mailbox("desktop");
  expectReaderTag(false);
  second.unmount();
  mailbox("desktop", "another-account");
  expectReaderTag(true);
});

it("suspends a linked search tag filter while tags are off and restores it when enabled", async () => {
  const { visit } = mailbox("desktop");
  const refine = () => within(screen.getByRole("group", { name: "Refine" }));
  const results = () => screen.queryAllByRole("listitem").map((row) => row.textContent);
  visit("#/search?q=bill");
  expect(results()).toContainEqual(expect.stringContaining("Bill refund"));
  fireEvent.click(refine().getByRole("button", { name: "Tags" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Invoices" }));
  expect(await refine().findByRole("button", { name: "Invoices", pressed: true })).toBeTruthy();
  expect(results()).toEqual([expect.stringContaining("Monthly bill")]);
  visit("#/settings/tags");
  fireEvent.click(screen.getByRole("switch", { name: "Use tags" }));
  visit("#/search?q=bill&tag=invoices");
  expect(refine().queryByRole("button", { name: /Invoices|Tags/ })).toBeNull();
  await waitFor(() => expect(results()).toContainEqual(expect.stringContaining("Bill refund")));
  visit("#/settings/tags");
  fireEvent.click(screen.getByRole("switch", { name: "Use tags" }));
  visit("#/search?q=bill&tag=invoices");
  expect(await refine().findByRole("button", { name: "Invoices", pressed: true })).toBeTruthy();
});

it.each(["desktop", "phone"] as const)("follows tag links inside the %s Search", (room) => {
  const { address, visit } = mailbox(room);
  const refine = () => within(screen.getByRole("group", { name: "Refine" }));
  const results = () => screen.queryAllByRole("listitem").map((row) => row.textContent);

  visit("#/search?q=bill");
  const writes = address.writes.length;
  expect(results()).toContainEqual(expect.stringContaining("Bill refund"));
  visit("#/search?q=bill&tag=invoices");
  expect(refine().getByRole("button", { name: "Invoices", pressed: true })).toBeTruthy();
  expect(results()).toEqual([expect.stringContaining("Monthly bill")]);
  visit("#/search?q=bill");
  expect(refine().getByRole("button", { name: "Tags" })).toBeTruthy();
  expect(results()).toContainEqual(expect.stringContaining("Bill refund"));
  expect(address.writes).toHaveLength(writes);
});
