/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Junk } from "../src/screener/list/Junk.js";

/**
 * A Junk row says who filed the letter — or the refused "not junk" — to the screen reader as its spoken
 * description; its visible name stays the sender and the subject alone.
 */

vi.mock("../src/text/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/text/index.js")>();
  return { ...actual, useText: () => (key: string) => key, useLocale: () => "en" };
});
vi.mock("../src/frame/commands.js", () => ({ useFrame: () => ({ plan: { device: "desktop" } }) }));
vi.mock("../src/place-list/WindowRows.js", () => ({
  WindowRows: ({
    items,
    children,
  }: {
    items: unknown[];
    children: (item: unknown, index: number) => unknown;
  }) => children(items[0], 0),
}));
vi.mock("../src/place-list/MailRowMenu.js", async () => {
  const ui = await import("@ohmail/ui/mail");
  return { MailRow: ui.Row };
});

afterEach(cleanup);

const junkProps = (rescue?: "refused"): Parameters<typeof Junk>[0] => {
  const item = {
    mailboxId: "m",
    uidValidity: "1",
    uid: 2,
    origin: "provider",
    from: { name: "Pat", address: "p@example.test" },
    date: null,
    subject: "Bill",
    ...(rescue ? { rescue } : {}),
  };
  return {
    junk: {
      supported: true,
      phase: "ready",
      items: [item],
      visible: [item],
      mailboxes: [],
      nextCursor: null,
      olderLoading: false,
      reload: () => {},
      loadOlder: () => {},
      bodyFor: () => ({ phase: "idle" }),
      openBody: () => {},
      rescue: () => {},
      rescuing: () => false,
      dismissRescue: () => {},
      search: {
        query: "",
        setQuery: () => {},
        phase: "idle",
        hits: [],
        localCount: 1,
        mailboxes: [],
        truncated: false,
        searchServer: () => {},
      },
    },
    view: { openKey: "m:1:2", open: item, full: false, select: () => {}, close: () => {} },
    scroller: { current: null },
  } as unknown as Parameters<typeof Junk>[0];
};

describe("the Junk row speaks who filed the letter", () => {
  it("the provider's filing is the row's spoken description", () => {
    render(<Junk {...junkProps()} />);
    expect(screen.getByRole("button", { name: "Pat: Bill" }).getAttribute("aria-description")).toBe(
      "junkOriginProvider",
    );
  });

  it("a refused not-junk is spoken instead, keeping the name and the current mark", () => {
    const { rerender } = render(<Junk {...junkProps()} />);
    rerender(<Junk {...junkProps("refused")} />);
    const button = screen.getByRole("button", { name: "Pat: Bill" });
    expect(button.getAttribute("aria-description")).toBe("junkRowRefused");
    expect(button.getAttribute("aria-current")).toBe("true");
  });
});
