/**
 * The resurfaced letter's Done verb speaks its own binding: with a live hint it carries that key as its
 * aria-keyshortcuts and a compact keycap built from it, and with none it claims nothing of the sort.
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
  done: true,
  readSlot: "markUnread",
  readInMenu: false,
  readCount: 0,
  tag: null,
  createTag: null,
  tagged: [],
  moves: [],
  moving: null,
  replyAll: false,
  draft: null,
  filed: null,
  pendingReplyCopy: false,
  action: null,
} as Parameters<typeof panelVerbs>[3];

/** Desktop, a resurfaced letter, the read slot of mark-unread, no screening, spies for every press. */
function closedArgs(hints: Parameters<typeof panelVerbs>[7]): Parameters<typeof panelVerbs> {
  return [t, actionWords(t, t), t, verbs, true, vi.fn(() => vi.fn()), "desktop", hints, false];
}

function buttonAt(container: HTMLElement, id: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`button[data-id="${id}"]`);
  expect(found, `a button for ${id}`).not.toBeNull();
  return found!;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("Done and the read slot speak their live binding as a shortcut and a compact keycap", () => {
  const { container } = render(
    <ActionPanel
      label="Tools"
      items={panelVerbs(
        ...closedArgs({
          actionDone: { keyHint: "⇧ i", shortcut: "Shift+I" },
          read: { keyHint: "u", shortcut: "u" },
        } as Parameters<typeof panelVerbs>[7]),
      )}
    />,
  );
  const done = buttonAt(container, "done");
  const read = buttonAt(container, "read");
  expect(done.getAttribute("aria-keyshortcuts")).toBe("Shift+I");
  expect(read.getAttribute("aria-keyshortcuts")).toBe("u");
  expect(done.querySelector("kbd")?.textContent).toBe("⇧I");
});

it("without a hint Done carries no shortcut and no keycap, and still releases the letter", () => {
  const { container } = render(
    <ActionPanel
      label="Tools"
      items={panelVerbs(...closedArgs({ actionDone: {} } as Parameters<typeof panelVerbs>[7]))}
    />,
  );
  const done = buttonAt(container, "done");
  expect(done.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(done.querySelector("kbd")).toBeNull();
  done.click();
  expect(verbs.act).toHaveBeenCalledTimes(1);
  expect(verbs.act).toHaveBeenCalledWith("resurface_done");
});
