/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { issue, mountStreamFrame, receipt } from "./registered-world.js";
beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  HTMLElement.prototype.scrollTo ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

for (const place of ["News", "Receipts"] as const) {
  it(`${place}: the phone dock stays available on the closed feed`, () => {
    const make = place === "News" ? issue : receipt;
    const at = place === "News" ? "#/reads" : "#/receipts";
    mountStreamFrame({ at, phone: true, withReply: true, letters: [make("a", 20, { unread: false })] });
    const dock = within(screen.getByRole("navigation", { name: "Places" }));
    expect(dock.getByRole("button", { name: "More" })).toBeTruthy();
    const feed = within(screen.getByRole("region", { name: `${place} stream` }));
    expect(feed.queryByRole("toolbar", { name: "Actions" })).toBeNull();
    fireEvent.click(feed.getByRole("button", { name: "Read in full" }));
    const reader = within(screen.getByRole("region", { name: "Open message" }));
    expect(reader.getByRole("toolbar", { name: "Actions" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Places" })).toBeNull();
  });
}

it("uses an explicit receipt total in both the list and the preview", () => {
  mountStreamFrame({
    at: "#/receipts",
    letters: [receipt("a", 20, { body: "Two tickets.\nTotal paid: CHF 96.00", snippet: "Two tickets" })],
  });
  const row = screen.getByRole("button", { name: /Order 20/ });
  expect(within(row.parentElement!).getByText("CHF 96.00", { exact: true })).toBeTruthy();
  const preview = screen.getByRole("region", { name: "Receipts stream" });
  expect(within(preview).getByText("CHF 96.00", { exact: true })).toBeTruthy();
});

it("replies to a News card without leaving the compact feed", async () => {
  const { address, mail } = mountStreamFrame({
    at: "#/reads",
    phone: true,
    withReply: true,
    letters: [issue("first", 21), issue("chosen", 20)],
  });
  const feed = within(screen.getByRole("region", { name: "News stream" }));
  const card = feed.getByRole("heading", { name: "Issue 20" }).closest("article")!;
  fireEvent.click(within(card).getByRole("button", { name: "Reply" }));

  const editor = await feed.findByRole("textbox", { name: "Reply body" });
  expect(editor.closest("[data-stream-window-item]")?.getAttribute("data-stream-window-item")).toBe("chosen");
  expect(address.read()).toBe("#/reads");
  expect(feed.getByRole("heading", { name: "Issue 21" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Open message" })).toBeNull();
  await act(async () => {
    (editor as HTMLElement & { editor: Editor }).editor.commands.setContent("<p>Thanks for the news.</p>");
  });
  fireEvent.click(feed.getByRole("button", { name: "Send" }));
  await waitFor(() => {
    expect(mail.mutations.filter((mutation) => mutation.kind === "mail_send")).toMatchObject([
      { inReplyTo: "chosen" },
    ]);
  });
});
