/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useDraftPlace } from "../../src/calendar/DraftPlace.js";

const spies = vi.hoisted(() => ({ close: vi.fn(), open: vi.fn() }));

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ plan: { device: "phone" } }),
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));
vi.mock("../../src/calendar/use-place-suggestions.js", () => ({
  PLACE_CREDIT: "credit",
  useMaps: () => null,
  usePlaceSuggestions: () => ({
    field: {},
    anchor: { current: null },
    keys: () => false,
    open: spies.open,
    close: spies.close,
    list: {},
    credit: null,
    unavailable: false,
  }),
}));
vi.mock("@ohmail/ui/base", () => ({
  Overlay: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Button: () => null,
  Icon: () => null,
  SuggestionList: () => null,
  SuggestionCredit: () => null,
  useSaidOnArrival: () => false,
}));

function Harness() {
  const place = useDraftPlace("京都", vi.fn());
  return (
    <>
      <button type="button" onClick={place.open}>
        open
      </button>
      {place.overlay}
    </>
  );
}

beforeEach(() => {
  spies.close.mockClear();
});

afterEach(cleanup);

describe("place field and an input method", () => {
  it("an Enter from a composing method keeps the sheet open", () => {
    const { getByText, getByRole } = render(<Harness />);
    fireEvent.click(getByText("open"));
    const input = getByRole("textbox");
    const notCancelled = fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: false });
    expect(notCancelled).toBe(true);
    expect(spies.close).not.toHaveBeenCalled();
    expect(getByRole("textbox")).toBe(input);
  });

  it("a plain Enter closes the sheet once", () => {
    const { getByText, getByRole, queryByRole } = render(<Harness />);
    fireEvent.click(getByText("open"));
    const input = getByRole("textbox");
    const cancelled = fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    expect(cancelled).toBe(false);
    expect(spies.close).toHaveBeenCalledTimes(1);
    expect(queryByRole("textbox")).toBeNull();
  });
});
