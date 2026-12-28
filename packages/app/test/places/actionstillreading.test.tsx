/** @vitest-environment jsdom */
/**
 * ACTION above the meeting withholds its summary while the count is withheld: an unread row with no
 * settled count (undefined) must hand no blank at all, never the "all read" line.
 */
import type { ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionSeat } from "../../src/action/Seat.js";

const h = vi.hoisted(() => ({
  model: {
    list: { visit: null, rows: [{ id: "a", unread: true }] },
    unread: undefined as number | undefined,
    loading: false,
    empty: false,
  },
  blanks: [] as Array<{ label: string; hot: boolean } | null>,
}));

vi.mock("@ohmail/app-logic/action", async () => {
  const React = await import("react");
  return {
    ActionModelContext: React.createContext(null),
    useActionLive: () => h.model,
  };
});
vi.mock("@ohmail/app-logic/session/ui-vitals", () => ({ useSwitchEnded: () => {} }));
vi.mock("../../src/frame/place-live.js", () => ({ usePlaceLiveArgs: () => ({ route: {} }) }));
vi.mock("../../src/place-list/index.js", () => ({
  PlaceMeeting: (props: { blank: { label: string; hot: boolean } | null }): ReactNode => {
    h.blanks.push(props.blank);
    return null;
  },
}));
vi.mock("../../src/place-list/own.js", () => ({
  usePlaceListOwn: () => ({}),
  usePlaceLabel: () => (name: string) => name,
}));
vi.mock("../../src/action/wire.js", () => ({ useActionWire: () => null }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

afterEach(cleanup);

describe("action above while mail is owed", () => {
  it("hands no blank while the count is withheld, even with an unread row", () => {
    h.blanks.length = 0;
    render(<ActionSeat>{null}</ActionSeat>);
    expect(h.blanks.at(-1)).toBeNull();
  });

  it("a settled read list with count zero gets the quiet clear label", () => {
    h.model = {
      list: { visit: null, rows: [{ id: "a", unread: false }] },
      unread: 0,
      loading: false,
      empty: false,
    };
    h.blanks.length = 0;
    const { rerender } = render(<ActionSeat>{null}</ActionSeat>);
    rerender(<ActionSeat>{null}</ActionSeat>);
    expect(h.blanks.at(-1)).toEqual({ label: "blank.clear", hot: false });
  });
});
