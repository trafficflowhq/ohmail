/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { interceptLinkClicks } from "@ohmail/app-logic/session/open-external";
import { browserLinkOut } from "@ohmail/app/host/browser";
import { Button } from "@ohmail/ui/base";
import { BodyText } from "@ohmail/letter-body";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const href = "https://example.test/track?first=one&next=two#read";
it.each([
  ["plain letter", <BodyText text={href} />],
  [
    "event",
    <Button href={href} outside>
      Join
    </Button>,
  ],
  ["about", <Button href={href}>Privacy</Button>],
  [
    "unsubscribe",
    <a href={href} target="_blank" rel="noreferrer">
      Unsubscribe
    </a>,
  ],
  ["view in browser", <a href={href}>View in browser</a>],
  [
    "draft",
    <div contentEditable suppressContentEditableWarning>
      <a href={href}>Draft</a>
    </div>,
  ],
] as const)("opens a %s link synchronously without a handle", (surface, element) => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const stop = interceptLinkClicks(document, { trustSameOrigin: true, write: vi.fn() });
  try {
    const anchor = render(element).getByRole("link");
    if (surface === "draft") fireEvent.click(anchor);
    expect(open).not.toHaveBeenCalled();
    expect(fireEvent.click(anchor, { metaKey: surface === "draft" })).toBe(false);
    expect(open.mock.calls).toEqual([[href, "_blank", "noopener,noreferrer"]]);
  } finally {
    stop();
  }
});

it("hands a Help address to Write and leaves app routes alone", () => {
  const write = vi.fn();
  const stop = interceptLinkClicks(document, { trustSameOrigin: true, write });
  try {
    const view = render(<Button href="mailto:?subject=Help">Write</Button>);
    expect(fireEvent.click(view.getByRole("link"))).toBe(false);
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ subject: "Help" }));
    view.rerender(<a href="#/settings">Settings</a>);
    expect(fireEvent.click(view.getByRole("link"))).toBe(true);
  } finally {
    stop();
  }
});

it("refuses non-browser destinations from a device action", () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const visit = browserLinkOut(window);
  for (const raw of [
    "javascript:void(0)",
    "file:///tmp",
    "data:,test",
    "ohmail:home",
    "tauri://localhost",
    "cid:part",
  ])
    visit(raw);
  expect(open).not.toHaveBeenCalled();
});
