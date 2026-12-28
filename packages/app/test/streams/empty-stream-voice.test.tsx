/** @vitest-environment jsdom */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { letter, mountStream, said, streamInput } from "./world.js";

afterEach(cleanup);

/** The statuses of one exact text inside a region, so other notices do not count. */
function statusWithText(list: HTMLElement, text: string): HTMLElement[] {
  return within(list)
    .queryAllByRole("status")
    .filter((node) => node.textContent === text);
}

describe("An empty news or receipts list says so once", () => {
  it("announces the empty label of an empty news list as one status", () => {
    mountStream({ place: "news", input: streamInput([], said()) });
    const list = screen.getByRole("region", { name: "News" });
    expect(statusWithText(list, "Nothing here")).toHaveLength(1);
  });

  it("announces the empty label of an empty receipts list in German", () => {
    mountStream({ place: "receipts", input: streamInput([], said()), lang: "de" });
    const list = screen.getByRole("region", { name: "Belege" });
    expect(statusWithText(list, "Nichts hier")).toHaveLength(1);
  });

  it("says nothing when the news stream holds letters", () => {
    mountStream({
      place: "news",
      input: streamInput([letter("n1", { subject: "Issue 41", unread: true })], said(), { fresh: 1 }),
    });
    const list = screen.getByRole("region", { name: "News" });
    expect(statusWithText(list, "Nothing here")).toHaveLength(0);
  });
});
