/** @vitest-environment jsdom */
/** Closing the More menu gives the keys back to the More that opened it, not to the foot that holds it. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps, MouseEvent } from "react";
import { SelectionActions } from "../../src/place-list/SelectionFoot.js";

vi.mock("../../src/frame/commands.js", () => ({ useSelectionBar: () => undefined }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key, useLocale: () => "en" }));
vi.mock("@ohmail/ui/mail", async () => {
  const { useLayoutEffect } = await import("react");
  interface BarStub {
    verbs: readonly { id: string }[];
    onFold: (ids: readonly string[]) => void;
    more: {
      label: string;
      onPress?: (at: HTMLElement, event: MouseEvent<HTMLButtonElement>) => void;
    };
  }
  return {
    SelectionBar: ({ onFold, more, verbs }: BarStub) => {
      // The foot draws what it was given: ticked senders are no letters to forward.
      expect(verbs.map(({ id }) => id)).toEqual(["archive"]);
      useLayoutEffect(() => onFold(["archive"]), [onFold]);
      return (
        <button type="button" onClick={(event) => more.onPress?.(event.currentTarget, event)}>
          {more.label}
        </button>
      );
    },
  };
});

afterEach(cleanup);

type FootProps = ComponentProps<typeof SelectionActions>;

function seat({ verb, behind }: { verb?: object; behind?: FootProps["behind"] } = {}) {
  const clear = vi.fn();
  const archive = vi.fn();
  render(
    <SelectionActions
      selection={{ count: 2, clear }}
      verbs={[{ id: "archive", label: "Archive", onPress: archive, ...verb }]}
      behind={behind}
    />,
  );
  const more = screen.getByRole("button", { name: "actionMore" });
  more.focus();
  fireEvent.click(more);
  return { more, clear, archive };
}

const item = () => screen.getByRole("menuitem", { name: "Archive" });
const veil = () => document.querySelector("[data-veil]");

it("a press beside the menu gives the keys back to More, and no verb runs", () => {
  const { more, archive } = seat();
  expect(document.activeElement).toBe(item());
  fireEvent.pointerDown(veil()!, { pointerType: "mouse" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(more);
  expect(archive).not.toHaveBeenCalled();
});

it("an answer from the menu gives the keys back to More, and the verb reads the foot", () => {
  const { more, clear, archive } = seat();
  expect(document.activeElement).toBe(item());
  fireEvent.click(item());
  expect(screen.queryByRole("menu")).toBeNull();
  expect(archive).toHaveBeenCalledTimes(1);
  expect(archive.mock.calls[0]![0]).toBe(document.querySelector(".pl-selection-foot"));
  expect(document.activeElement).toBe(more);
  expect(clear).not.toHaveBeenCalled();
});

it("a resting verb that folded behind More shows its key and says why it rests, and what always stands there comes after it", () => {
  const erase = vi.fn();
  const { archive, more } = seat({
    verb: { keyHint: "A", shortcut: "a", disabled: true, disabledHint: "A reply is still on its way" },
    behind: [{ id: "delete", label: "Delete", shortcut: "d", onPress: erase }],
  });
  const items = screen.getAllByRole("menuitem");
  // A verb at rest answers no key, so only the live one names its own to a reader.
  expect(items.map((each) => each.getAttribute("aria-keyshortcuts"))).toEqual([null, "d"]);
  expect(items[0]!.textContent).toContain("A");
  expect(items[0]!.getAttribute("aria-disabled") ?? items[0]!.hasAttribute("disabled")).toBeTruthy();
  expect(items[0]!.textContent).toContain("A reply is still on its way");
  fireEvent.click(items[0]!);
  expect(archive).not.toHaveBeenCalled();
  fireEvent.click(items[1]!);
  expect(erase.mock.calls[0]![0]).toBe(document.querySelector(".pl-selection-foot"));
  expect(document.activeElement).toBe(more);
});
