/** @vitest-environment jsdom */
/**
 * The More info link in the sync footer answers a plain press only: with Ctrl, Command, Shift or Alt held the
 * browser handles the link (new tab, window), so nothing is closed and no routing happens.
 */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SyncFooter } from "../../src/frame/SyncFooter.js";

const go = vi.fn(() => undefined) as unknown as ReturnType<typeof vi.fn>;
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ commands: { go } }),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("@ohmail/ui/base", () => ({ MenuItem: () => null }));

function renderFooter(close: () => void) {
  const container = document.createElement("div");
  render(<SyncFooter close={close} sheet={false} busy={false} run={vi.fn(() => undefined)} />, { container });
  const link = container.querySelector<HTMLAnchorElement>("a.sync-more");
  if (!link) throw new Error("no sync-more link");
  return link;
}

afterEach(() => {
  cleanup();
  go.mockClear();
});

describe("the More info link in the sync footer", () => {
  it("points at the mailboxes settings fragment", () => {
    const link = renderFooter(vi.fn(() => undefined));
    expect(link.getAttribute("href")).toBe("#/settings/mailboxes");
  });

  it("lets the browser take modified clicks and leaves the footer alone", () => {
    const close = vi.fn(() => undefined);
    const link = renderFooter(close);
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true);
    expect(fireEvent.click(link, { metaKey: true })).toBe(true);
    expect(fireEvent.click(link, { shiftKey: true })).toBe(true);
    expect(fireEvent.click(link, { altKey: true })).toBe(true);
    expect(close).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
  });

  it("routes a plain click to the mailboxes place after closing", () => {
    const close = vi.fn(() => undefined);
    const link = renderFooter(close);
    expect(fireEvent.click(link)).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith({
      place: "settings",
      sub: "mailboxes",
      words: {},
      open: null,
      stage: null,
    });
  });
});
