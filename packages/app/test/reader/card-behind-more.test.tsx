/** @vitest-environment jsdom */
/**
 * A sender entry that carries a dialog and a Later entry that carries opens="menu" announce it behind More,
 * whatever the picker rule says. A resurface entry without its own word still falls back to the picker's menu,
 * and an ordinary entry says nothing.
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
  const onSender = vi.fn();
  const onLater = vi.fn();
  const onResurface = vi.fn();
  const onRead = vi.fn();
  const behind = [
    { id: "screening", label: "Sender", dialog: { id: "card", open: false }, onPress: onSender },
    { id: "later", label: "Later", opens: "menu", onPress: onLater },
    { id: "resurface", label: "Resurface", onPress: onResurface },
    { id: "read", label: "Read", onPress: onRead },
  ];
  render(
    <TextProvider locale="en" messages={EN} timeZone={readerZone()}>
      <ActionMenus
        {...({
          menu: "more",
          phone: true,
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
  return { button, close, onSender, onLater, onResurface, onRead };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("the entries behind More carry what they open", () => {
  it("Sender says dialog and Later says menu, and pressing Sender closes first and then runs", () => {
    const { button, close, onSender, onLater } = openMenu();
    expect(screen.getByRole("menuitem", { name: "Sender" }).getAttribute("aria-haspopup")).toBe("dialog");
    expect(screen.getByRole("menuitem", { name: "Later" }).getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(screen.getByRole("menuitem", { name: "Sender" }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(onSender).toHaveBeenCalledTimes(1);
    expect(onSender).toHaveBeenCalledWith(button);
    expect(close.mock.invocationCallOrder[0]).toBeLessThan(onSender.mock.invocationCallOrder[0]);
    expect(onLater).not.toHaveBeenCalled();
  });

  it("Resurface without its own word still says menu, and a plain entry says nothing", () => {
    const { onResurface, onRead } = openMenu();
    expect(screen.getByRole("menuitem", { name: "Resurface" }).getAttribute("aria-haspopup")).toBe("menu");
    expect(onResurface).not.toHaveBeenCalled();
    expect(screen.getByRole("menuitem", { name: "Read" }).getAttribute("aria-haspopup")).toBeNull();
    expect(onRead).not.toHaveBeenCalled();
  });
});
