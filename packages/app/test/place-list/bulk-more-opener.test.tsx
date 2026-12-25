/** @vitest-environment jsdom */
/** Closing the More menu gives the keys back to the More that opened it, not to the foot that holds it. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentProps, MouseEvent } from "react";
import { PickedFoot } from "../../src/place-list/SelectionFoot.js";

vi.mock("../../src/frame/commands.js", () => ({ useSelectionBar: () => undefined }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/place-list/use-forward-selection.js", () => ({ useForwardSelection: () => null }));
vi.mock("@ohmail/ui/mail", async () => {
  const { useLayoutEffect } = await import("react");
  interface BarStub {
    onFold: (ids: readonly string[]) => void;
    more: {
      label: string;
      onPress?: (at: HTMLElement, event: MouseEvent<HTMLButtonElement>) => void;
    };
  }
  return {
    SelectionBar: ({ onFold, more }: BarStub) => {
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

type FootProps = ComponentProps<typeof PickedFoot>;

function seat() {
  const clear = vi.fn();
  const archive = vi.fn();
  render(
    <PickedFoot
      selection={{ ids: ["a"], pickedRows: [{ id: "a" }], clear } as FootProps["selection"]}
      verbs={[{ id: "archive", label: "Archive", onPress: archive }]}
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
