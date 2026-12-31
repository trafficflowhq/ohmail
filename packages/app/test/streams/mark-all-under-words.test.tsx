/** @vitest-environment jsdom */
/**
 * "Mark all read" while words stand in the stream's field: it reads the letters the field shows, and the line
 * "Seen up to here" stays, for the letters between the first match and the line were never on screen.
 */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { EngineMutation } from "@ohmail/wire";
import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
import { issue, mountStreamFrame } from "./registered-world.js";

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView ??= () => undefined;
  HTMLElement.prototype.scrollTo ??= () => undefined;
});
afterEach(() => {
  cleanup();
  forgetQuick();
});

const PILE = [
  issue("n0", 20, { unread: true }),
  issue("n1", 19, { unread: true }),
  issue("n2", 18, { unread: true }),
];

function feedCommits(mutations: readonly EngineMutation[]): Array<{ upToId: string }> {
  return mutations
    .filter((m): m is Extract<EngineMutation, { kind: "feed_mark_seen" }> => m.kind === "feed_mark_seen")
    .map((m) => ({ upToId: m.upToId ?? "" }));
}

it("a narrowed press leaves the line where it stands: the unread letters the filter hides stay new", async () => {
  const { mail } = mountStreamFrame({ at: "#/reads", letters: PILE });
  fireEvent.change(screen.getByRole("textbox", { name: "Search News" }), {
    target: { value: "Issue 19" },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Mark the 1 unread message read" }));
  await new Promise((done) => setTimeout(done, 300));
  /* The letter on screen is marked read. */
  expect(mail.mutations.filter((m) => m.kind === "mark_seen").flatMap((m) => m.messageIds)).toEqual(["n1"]);
  expect(feedCommits(mail.mutations), "the line jumped to the first match").toEqual([]);
});

it("the same press without the field still moves the line to the top of the pile", async () => {
  const { mail } = mountStreamFrame({ at: "#/reads", letters: PILE });
  fireEvent.click(await screen.findByRole("button", { name: "Mark all 3 unread messages read" }));
  await new Promise((done) => setTimeout(done, 300));
  expect(mail.mutations.filter((m) => m.kind === "mark_seen").flatMap((m) => m.messageIds)).toEqual([
    "n0",
    "n1",
    "n2",
  ]);
  expect(feedCommits(mail.mutations)).toEqual([{ upToId: "n0" }]);
});
