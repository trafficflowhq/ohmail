/**
 * The letter toolbar says which picker stands open: Tag, Move and Resurface carry the popup's own state, without a
 * caret, while Later stays a plain press.
 */
/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActionPanel } from "@ohmail/ui/mail";
import { actionWords, panelVerbs } from "../../src/reader/actions/panel-verbs.js";

const t = ((key: string) => key) as unknown as Parameters<typeof panelVerbs>[0];

const verbs = {
  act: vi.fn(),
  idle: false,
  done: false,
  readSlot: null,
  readInMenu: false,
  readCount: 0,
  tag: null,
  createTag: null,
  tagged: [],
  moves: ["reads"],
  moving: null,
  replyAll: false,
  draft: null,
  filed: null,
  pendingReplyCopy: false,
  action: null,
} as Parameters<typeof panelVerbs>[3];

/** Desktop, no screening, no key hints, spies for every press. The last argument stays out. */
function closedArgs(): Parameters<typeof panelVerbs> {
  return [
    t,
    actionWords(t, t),
    t,
    verbs,
    true,
    vi.fn(() => vi.fn()),
    "desktop",
    {} as Parameters<typeof panelVerbs>[7],
    false,
  ];
}

function buttonAt(container: HTMLElement, id: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`button[data-id="${id}"]`);
  expect(found, `a button for ${id}`).not.toBeNull();
  return found!;
}

afterEach(cleanup);

it("Tag, Move and Resurface announce their menu and say whether it stands open", () => {
  const closed = render(<ActionPanel label="Tools" items={panelVerbs(...closedArgs())} />);
  for (const id of ["tag", "move", "resurface"]) {
    const button = buttonAt(closed.container, id);
    expect(button.getAttribute("aria-haspopup"), id).toBe("menu");
    expect(button.getAttribute("aria-expanded"), id).toBe("false");
  }
  cleanup();
  const open = render(<ActionPanel label="Tools" items={panelVerbs(...closedArgs(), undefined, "tag")} />);
  expect(buttonAt(open.container, "tag").getAttribute("aria-expanded")).toBe("true");
  expect(buttonAt(open.container, "move").getAttribute("aria-expanded")).toBe("false");
  expect(buttonAt(open.container, "resurface").getAttribute("aria-expanded")).toBe("false");
  expect(open.container.querySelector(".oh-actionpanel-caret")).toBeNull();
});

it("Later stays an immediate action with neither popup attribute", () => {
  const { container } = render(<ActionPanel label="Tools" items={panelVerbs(...closedArgs())} />);
  const later = buttonAt(container, "later");
  expect(later.getAttribute("aria-haspopup")).toBeNull();
  expect(later.getAttribute("aria-expanded")).toBeNull();
});
