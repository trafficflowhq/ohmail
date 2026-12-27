/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { civilDay } from "@ohmail/app-logic/search/dates";

const go = vi.fn();
const quick = { state: { words: " pottery ", widened: false } };

vi.mock("@ohmail/app-logic/lists/quick-find", () => ({
  useQuickState: () => quick.state,
}));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { features: { places: { search: true } } }, commands: { go } }),
}));
vi.mock("../../src/host/index.js", () => ({ NONE: Symbol("none") }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("@ohmail/ui/base", () => ({
  Button: ({ onPress, children }: { onPress: () => void; children: unknown }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));

import { letter } from "../reader/support/fake-mail.js";
import { OlderReceipts } from "../../src/stream/OlderReceipts.js";

const ARRIVAL = "2026-11-22T12:00:00.000Z";
const HEADER = "2026-11-21T12:00:00.000Z";

beforeEach(() => {
  go.mockClear();
  quick.state = { words: " pottery ", widened: false };
});
afterEach(cleanup);

function clickOlder(oldest: Parameters<typeof letter>[1]): void {
  render(<OlderReceipts oldest={letter("older", { folder: "ohmail/Receipts", ...oldest })} />);
  fireEvent.click(screen.getByRole("button", { name: "search.older" }));
}

it("falls back to the recorded arrival when the header cannot be read", () => {
  clickOlder({ date: "bad", sortAt: undefined, arrivedAt: ARRIVAL });
  expect(go).toHaveBeenCalledWith({
    place: "search",
    words: {
      folder: "ohmail/Receipts",
      q: "pottery",
      before: ARRIVAL,
      until: civilDay(new Date(ARRIVAL)),
    },
  });
});

it("keeps an earlier readable header over the arrival", () => {
  clickOlder({ date: HEADER, sortAt: undefined, arrivedAt: ARRIVAL });
  expect(go).toHaveBeenCalledWith({
    place: "search",
    words: {
      folder: "ohmail/Receipts",
      q: "pottery",
      before: HEADER,
      until: civilDay(new Date(HEADER)),
    },
  });
});
