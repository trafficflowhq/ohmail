/** @vitest-environment jsdom */
/**
 * A closed sender card stays closed: while the open letter moves away, the card is dropped, so returning to the
 * earlier letter does not raise it again without a press.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OhboxGroup, type OhboxGroupProps } from "../../src/ohbox/OhboxGroup.js";

vi.mock("../../src/frame/commands.js", async () => {
  const { createContext } = await import("react");
  return {
    FrameContext: createContext({
      api: { host: { session: { scope: null }, features: { reader: { Screening: true } } } },
    }),
  };
});
vi.mock("../../src/frame/windows.js", () => ({ useMessageWindowOf: () => ({}) }));
vi.mock("../../src/reader/contact/Screening.js", () => ({ Contact: () => <div>Card A</div> }));
vi.mock("../../src/reader/contact/route-sender.js", () => ({ useHeldRowRoutes: () => ({}) }));
vi.mock("../../src/reader/thread-order.js", () => ({ useThreadOrder: () => ["bottom"] }));
vi.mock("../../src/ohbox/mailbox-chip.js", () => ({ readMailboxChip: () => false }));
vi.mock("../../src/ohbox/OhboxRowMenu.js", () => ({ OhboxRowMenu: () => null }));
vi.mock("../../src/ohbox/OhboxRowItem.js", () => ({
  OhboxRowItem: ({
    row,
    onContact,
  }: {
    row: { openTarget: { id: string } };
    onContact?: (letter: { id: string }, anchor: HTMLElement) => void;
  }) => <button onClick={(event) => onContact?.(row.openTarget, event.currentTarget)}>open row</button>,
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/write/above.js", () => ({ useWritingIfMounted: () => null }));
vi.mock("@ohmail/app-logic/consent", () => ({ useDisplayChoice: () => [false] }));
vi.mock("@ohmail/app-logic/writing/writing-of", () => ({ useLandingRowKey: () => (key: string) => key }));

const propsFor = (openId: string): OhboxGroupProps =>
  ({
    model: { selected: { id: openId }, picked: new Set(), rowUnread: () => false },
    beside: { words: { name: () => "A" } },
    name: "Mail",
    rows: [{ key: "a", openTarget: { id: "a", from: { name: "A", address: "a@example.invalid" } } }],
    from: 0,
    to: 1,
    heading: false,
  }) as unknown as OhboxGroupProps;

afterEach(cleanup);

describe("the sender card and the open letter", () => {
  it("stays with its letter while that letter stays open", () => {
    const { rerender } = render(<OhboxGroup {...propsFor("a")} />);
    fireEvent.click(screen.getByRole("button", { name: "open row" }));
    expect(screen.getByText("Card A")).toBeDefined();
    rerender(<OhboxGroup {...propsFor("a")} />);
    expect(screen.getByText("Card A")).toBeTruthy();
  });

  it("does not return to a letter with the card raised; a fresh press opens it again", () => {
    const { rerender } = render(<OhboxGroup {...propsFor("a")} />);
    fireEvent.click(screen.getByRole("button", { name: "open row" }));
    expect(screen.getByText("Card A")).toBeTruthy();
    rerender(<OhboxGroup {...propsFor("b")} />);
    expect(screen.queryByText("Card A")).toBeNull();
    rerender(<OhboxGroup {...propsFor("a")} />);
    expect(screen.queryByText("Card A")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "open row" }));
    expect(screen.getByText("Card A")).toBeTruthy();
  });
});
