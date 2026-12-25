/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { letter, page, search, settle, wideWindow } from "./search-world.js";

/**
 * WHAT A FOUND ROW SAYS, as the lists say it: a letter that carries a file wears the paper-clip, and a letter the
 * account sent itself names whom it went to, never the sender's own address. Everything is read by role and name.
 */
const WITH_FILE = letter({ id: "with-file", subject: "Glaze order 2291", file: true });
const PLAIN = letter({ id: "plain", subject: "Glaze samples" });
const OURS = letter({
  id: "our-sent",
  subject: "Kiln booking",
  folder: "Sent",
  to: [{ name: "Ben Arnold", address: "ben@kiln.example" }],
});
const THEIRS = letter({
  id: "their-letter",
  subject: "Glaze order",
  from: "Ben Arnold",
  address: "ben@kiln.example",
});

const box = () => screen.getByRole("textbox", { name: "Search" });
const type = async (q: string) => {
  await act(async () => {
    fireEvent.change(box(), { target: { value: q } });
  });
};
const results = () => screen.queryAllByRole("listitem").filter((li) => li.hasAttribute("data-hit"));
const rowOf = (id: string) => results().find((li) => li.getAttribute("data-hit") === id) ?? null;

beforeEach(() => {
  wideWindow();
  window.localStorage.clear();
});
afterEach(() => cleanup());

describe("the rows say what the lists say", () => {
  it("a found letter with a file has the clip, one without has none", async () => {
    await search([WITH_FILE, PLAIN], { store: page([WITH_FILE, PLAIN]) });
    await type("glaze");
    await settle();
    const filed = rowOf("with-file");
    const plain = rowOf("plain");
    expect(results()).toHaveLength(2);
    expect(filed).not.toBeNull();
    expect(within(filed!).queryByRole("img", { name: "Has an attachment" })).not.toBeNull();
    expect(within(plain!).queryByRole("img", { name: "Has an attachment" })).toBeNull();
  });

  it("a found letter of our own names the recipient as the list does", async () => {
    await search([OURS], { store: page([OURS]) });
    await type("kiln");
    await settle();
    const [row] = results();
    expect(within(row!).getByText("Me → Ben Arnold")).not.toBeNull();
    expect(within(row!).getByText("ben@kiln.example")).not.toBeNull();
    expect(row!.textContent).not.toContain("Giulia");
  });

  it("a found letter from somebody else is as before", async () => {
    await search([THEIRS], { store: page([THEIRS]) });
    await type("glaze");
    await settle();
    const [row] = results();
    expect(within(row!).getByText("Ben Arnold")).not.toBeNull();
    expect(within(row!).getByText("ben@kiln.example")).not.toBeNull();
    expect(row!.textContent).not.toContain("Me →");
  });
});