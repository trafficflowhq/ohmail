/** @vitest-environment jsdom */
/** The empty notice speaks: one status region holds its words for a frame, then updates in place. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import { FromMailList } from "../../src/frommail/FromMailList.js";
import { Empty } from "@ohmail/ui/base";

const flags = vi.hoisted(() => ({ pending: false }));
const create = vi.hoisted(() => vi.fn());

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { wires: { calendar: {} } }, commands: {} }),
}));
vi.mock("../../src/frommail/use-found.js", () => ({
  useFound: () => ({ rows: [], target: null }),
  useAdd: () => ({ busy: false, add: vi.fn() }),
}));
vi.mock("../../src/calendar/use-new-event.js", () => ({ useNewEvent: () => create }));
vi.mock("../../src/invitations/index.js", () => ({ whenOf: () => "10:00" }));
vi.mock("../../src/calendar/patterns.js", () => ({
  CalendarList: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useText: () => (word: string) => word,
}));
vi.mock("@ohmail/app-logic/engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/engine")>()),
  useLocalCopyPending: () => flags.pending,
  useMirrorReplacing: () => false,
  useSyncStatus: () => ({ bootstrapping: false }),
}));

const desktop = {
  route: { place: "frommail" },
  plan: { device: "desktop", rail: "side" },
} as unknown as ComponentProps<typeof FromMailList>;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the detection notice speaks", () => {
  it("one status holds the loading words, then says empty in place, with the action outside", () => {
    vi.useFakeTimers();
    flags.pending = true;
    const view = render(<FromMailList {...desktop} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("loading");
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(status.querySelector("span[aria-hidden]")).toBeTruthy();
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(status.querySelector("span[aria-hidden]")).toBeNull();
    flags.pending = false;
    view.rerender(<FromMailList {...desktop} />);
    expect(screen.getByRole("status").textContent).toBe("empty");
    const button = screen.getByRole("button", { name: "addManually" });
    expect(screen.getByRole("status").contains(button)).toBe(false);
    fireEvent.click(button);
    expect(create).toHaveBeenCalledTimes(1);
  });
  it("an ordinary empty notice is not a status", () => {
    render(<Empty label="Quiet" />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
