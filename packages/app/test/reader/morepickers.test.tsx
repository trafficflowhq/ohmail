/** @vitest-environment jsdom */
/**
 * Tag, Move and Resurface behind More each replace it with a menu of their own: the item says so with
 * aria-haspopup, and pressing one hands the element it stands on and keeps the menu open. Read is a plain
 * action: no aria-haspopup, and its press closes the menu before it runs.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readerZone } from "@ohmail/app-logic/reader";
import { ActionMenus } from "../../src/reader/actions/ActionMenus.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

const EN: Messages = { ...readerEn, ...sharedEn };

type Props = React.ComponentProps<typeof ActionMenus>;

function openMenu() {
  const anchor = createRef<HTMLElement>();
  const keysFrom = createRef<HTMLElement>();
  const button = document.createElement("button");
  document.body.append(button);
  anchor.current = button;
  keysFrom.current = button;
  const close = vi.fn();
  const onTag = vi.fn();
  const onMove = vi.fn();
  const onResurface = vi.fn();
  const onRead = vi.fn();
  const behind = [
    { id: "tag", label: "Tag", onPress: onTag },
    { id: "move", label: "Move", onPress: onMove },
    { id: "resurface", label: "Resurface", onPress: onResurface },
    { id: "read", label: "Read", onPress: onRead },
  ];
  render(
    <TextProvider locale="en" messages={EN} timeZone={readerZone()}>
      <ActionMenus
        {...({
          menu: "more",
          phone: false,
          armed: false,
          confirm: false,
          hour: { stored: null, store: null },
          tags: [],
          verbs: { moves: [], draft: null, tag: null },
          words: { more: "More", delete: "Delete", move: "Move" },
          anchor,
          keysFrom,
          behind,
          close,
          setMenu: () => {},
          trash: vi.fn(),
          confirmTrash: vi.fn(),
        } as unknown as Props)}
      />
    </TextProvider>,
  );
  return { button, close, onTag, onMove, onResurface, onRead };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("the pickers behind More", () => {
  it("Tag, Move and Resurface say they open a menu, and pressing Tag opens one without closing", () => {
    const { button, close, onTag, onMove, onResurface } = openMenu();
    for (const name of ["Tag", "Move", "Resurface"]) {
      expect(screen.getByRole("menuitem", { name }).getAttribute("aria-haspopup")).toBe("menu");
    }
    fireEvent.click(screen.getByRole("menuitem", { name: "Tag" }));
    expect(onTag).toHaveBeenCalledTimes(1);
    expect(onTag).toHaveBeenCalledWith(button);
    expect(close).not.toHaveBeenCalled();
    expect(onMove).not.toHaveBeenCalled();
    expect(onResurface).not.toHaveBeenCalled();
  });

  it("Read says nothing of a menu, and pressing it closes first and then runs", () => {
    const { button, close, onRead } = openMenu();
    expect(screen.getByRole("menuitem", { name: "Read" }).getAttribute("aria-haspopup")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Read" }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(onRead).toHaveBeenCalledTimes(1);
    expect(onRead).toHaveBeenCalledWith(button);
  });
});
