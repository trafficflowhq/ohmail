/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ScreenerState, ScreenerView } from "@ohmail/app-logic/screener";
import { afterEach, expect, it, vi } from "vitest";
import { Tools } from "../../src/screener/list/Tools.js";

const { control } = vi.hoisted(() => ({
  control: {
    phase: "closed",
    progress: null,
    disabled: false,
    available: 2,
    resuggestable: 0,
    sizes: [] as number[],
    notice: null,
    quote: null,
    open: vi.fn(),
    cancel: vi.fn(),
  },
}));

vi.mock("../../src/screener/contract.js", () => ({
  useNoAdvice: () => ({}),
  useScreenerBeside: () => ({ facts: {}, suggest: { control } }),
}));
vi.mock("../../src/place-list/ListMenu.js", () => ({ ListMenu: () => null }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

const model = {
  role: { mode: "organizer", name: null, reason: null, oauthOnly: false },
  applying: null,
  waitingCount: 2,
  queueSettled: true,
} as unknown as ScreenerState;
const view = {
  segment: "waiting",
  filter: { choices: [] },
  bulk: { suggestedCount: 0 },
} as unknown as ScreenerView;

afterEach(cleanup);

it("tells a screen reader the Suggest button opens a dialog, and one press asks once", () => {
  render(<Tools model={model} view={view} />);
  const button = screen.getByRole("button", { name: "suggest.open" });
  expect(button.getAttribute("aria-haspopup")).toBe("dialog");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  expect(control.open).toHaveBeenCalledTimes(1);
});

it("shows no inline Suggest button on touch", () => {
  const tree = render(<Tools model={model} view={view} />);
  tree.rerender(<Tools model={model} view={view} touch />);
  expect(screen.queryByRole("button", { name: "suggest.open" })).toBeNull();
});
