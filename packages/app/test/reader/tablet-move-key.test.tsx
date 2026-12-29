/** @vitest-environment jsdom */
/**
 * On a tablet with a keyboard, m on the open letter opens the Move menu: the keys must come into the
 * menu with its first place. A click leaves the keys on the button, as a finger would.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readerZone } from "@ohmail/app-logic/reader";
import { ActionMenus, useActionMenu } from "../../src/reader/actions/ActionMenus.js";
import type { Verbs } from "../../src/reader/actions/use-verbs.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

const EN: Messages = { ...readerEn, ...sharedEn, place: { reads: "News" } };

type Props = React.ComponentProps<typeof ActionMenus>;

function MoveButtonHarness({ act }: { act: () => void }) {
  const stop = useRef<HTMLDivElement | null>(null);
  const verbs = { moves: ["reads"], moving: null, draft: null, tag: null, act } as unknown as Verbs;
  const menus = useActionMenu(stop, verbs);
  return (
    <div ref={stop}>
      <button
        type="button"
        data-id="move"
        onClick={(event) => menus.toggle("move")(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === "m") menus.byKey("move");
        }}
      >
        Move
      </button>
      <ActionMenus
        {...({
          phone: false,
          confirm: false,
          hour: { stored: null, store: null },
          tags: [],
          verbs,
          words: { move: "Move" },
          behind: [],
          ...menus,
        } as unknown as Props)}
      />
    </div>
  );
}

function openHarness() {
  const act = vi.fn();
  render(
    <TextProvider locale="en" messages={EN} timeZone={readerZone()}>
      <MoveButtonHarness act={act} />
    </TextProvider>,
  );
  return { act, button: screen.getByRole("button", { name: "Move" }) };
}

let touch: HTMLStyleElement | null = null;

beforeEach(() => {
  touch = document.createElement("style");
  touch.textContent = "* { --oh-touch: 1; }";
  document.head.append(touch);
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  touch?.remove();
  touch = null;
});

describe("the move menu on a tablet keyboard", () => {
  it("the m key opens it and the keys come into the menu with its first place", async () => {
    const { act, button } = openHarness();
    button.focus();
    fireEvent.keyDown(button, { key: "m" });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "News" }));
    });
    expect(act).not.toHaveBeenCalled();
  });

  it("a click opens it and the keys stay on the button", () => {
    const { button } = openHarness();
    button.focus();
    fireEvent.click(button, { detail: 1 });
    expect(screen.getByRole("menuitem", { name: "News" })).toBeTruthy();
    expect(document.activeElement).toBe(button);
  });
});
