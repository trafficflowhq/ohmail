/** Composing keys (isComposing or the legacy 229 code) leave the proposal panel and the resize key alone. */
/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { type ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ProposalQuestion } from "../../src/calendar/use-event-proposals.js";
import { timedResizeProps } from "../../src/calendar/view.js";

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ plan: { device: "desktop" } }),
  useReport: () => () => {},
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
  useLocale: () => "en",
  useTimeZone: () => "UTC",
}));
vi.mock("../../src/calendar/event-words.js", () => ({ calendarInterval: () => "some day" }));
vi.mock("@ohmail/ui/mail", () => ({ ActionPanel: () => null }));
vi.mock("../../src/calendar/own-addresses.js", () => ({}));
vi.mock("../../src/calendar/editable-event.js", () => ({}));
vi.mock("../../src/calendar/event-time-change.js", () => ({}));
vi.mock("../../src/frame/route.js", () => ({}));

afterEach(cleanup);
const signals = [{ isComposing: true }, { keyCode: 229 }];

function press(target: HTMLElement, init: KeyboardEventInit & { keyCode?: number }) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "keyCode", { value: init.keyCode ?? 0 });
  target.dispatchEvent(event);
  return event;
}

function proposalFixture(cancel: () => void, adjust: () => void) {
  const draft = { start: { kind: "instant" }, title: "gather", tone: null };
  const proposal = { draft, adjust, cancel };
  return { proposal, today: "2026-11-10", zones: {} } as unknown as ComponentProps<typeof ProposalQuestion>;
}

it("the proposal panel leaves composing keys alone", () => {
  const cancel = vi.fn();
  const adjust = vi.fn();
  const bubbled = vi.fn();
  const { getByTestId } = render(
    <div onKeyDown={bubbled} data-testid="wrap">
      <ProposalQuestion {...proposalFixture(cancel, adjust)} />
    </div>,
  );
  const panel = getByTestId("wrap").querySelector("[data-proposal]") as HTMLElement;
  for (const signal of signals) {
    expect(press(panel, { key: "Escape", ...signal }).defaultPrevented).toBe(false);
    expect(press(panel, { key: "ArrowRight", shiftKey: true, ...signal }).defaultPrevented).toBe(false);
  }
  expect(cancel).not.toHaveBeenCalled();
  expect(adjust).not.toHaveBeenCalled();
  expect(bubbled).toHaveBeenCalledTimes(4);
});

type ResizeProps = Parameters<typeof timedResizeProps>;
function pressResizeKey(nativeEvent: unknown) {
  const onResizeTime = vi.fn();
  const target = document.createElement("button");
  const view = timedResizeProps(
    { openId: null, onResizeTime } as unknown as ResizeProps[0],
    { before: false, after: false, item: { id: "m", timeEditable: true } } as unknown as ResizeProps[1],
    { start: "Start", end: "End" },
  );
  const event = {
    altKey: true,
    key: "ArrowDown",
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    nativeEvent,
    currentTarget: target,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as Parameters<NonNullable<ReturnType<typeof timedResizeProps>["onResizeKey"]>>[0];
  view.onResizeKey?.(event);
  return { onResizeTime, event, target };
}

it("the resize key leaves composing keys alone", () => {
  for (const nativeEvent of signals) {
    const { onResizeTime, event } = pressResizeKey(nativeEvent);
    expect(onResizeTime).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
  }
});

it("an ordinary alt down on the resize key still moves the end", () => {
  const { onResizeTime, event, target } = pressResizeKey({});
  expect(onResizeTime).toHaveBeenCalledTimes(1);
  expect(onResizeTime).toHaveBeenCalledWith("m", "end", 15, target);
  expect(event.preventDefault).toHaveBeenCalledTimes(1);
  expect(event.stopPropagation).toHaveBeenCalledTimes(1);
});
