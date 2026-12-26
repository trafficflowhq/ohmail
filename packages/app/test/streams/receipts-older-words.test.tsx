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

const ISO = "2026-11-21T12:00:00.000Z";
const date = new Date(ISO);

beforeEach(() => {
  go.mockClear();
  quick.state = { words: " pottery ", widened: false };
});
afterEach(cleanup);

function clickOlder(): void {
  render(<OlderReceipts oldest={letter("older", { folder: "ohmail/Receipts", date: ISO, sortAt: ISO })} />);
  fireEvent.click(screen.getByRole("button", { name: "search.older" }));
}

it("carries the quick filter's words into the older-receipts search", () => {
  clickOlder();
  expect(go).toHaveBeenCalledWith({
    place: "search",
    words: { folder: "ohmail/Receipts", q: "pottery", until: civilDay(date), before: ISO },
  });
});

it("leaves the words out when the filter holds only spaces", () => {
  quick.state = { words: "   ", widened: false };
  clickOlder();
  expect(go).toHaveBeenCalledWith({
    place: "search",
    words: { folder: "ohmail/Receipts", until: civilDay(date), before: ISO },
  });
});
