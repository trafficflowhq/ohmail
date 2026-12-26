/**
 * The presses of a waiting filing name the folder they act on, so a person moving by button can tell the two pairs
 * apart: “retry · Travel” and “retry · Studio” are not the same press.
 */
/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WaitingFilings } from "../../../src/mailboxes/pane/Checks.js";
import type { RowProps } from "../../../src/mailboxes/pane/Row.js";

const groups = vi.hoisted(() => [
  {
    folder: "Travel",
    count: 1,
    deletes: 0,
    through: "x",
    since: "2026-12-01T09:00:00.000Z",
    nextAttemptAt: "2026-12-02T09:00:00.000Z",
    at: null,
    reasons: [{ reason: null, count: 1 }],
  },
  {
    folder: "Studio",
    count: 1,
    deletes: 0,
    through: "x",
    since: "2026-12-01T09:00:00.000Z",
    nextAttemptAt: "2026-12-02T09:00:00.000Z",
    at: null,
    reasons: [{ reason: null, count: 1 }],
  },
]);

vi.mock("@ohmail/app-logic/mailboxes/pane/filings", () => ({ filingWaits: () => true }));
vi.mock("@ohmail/app-logic/mailboxes/pane/use-checks", () => ({
  useFilings: () => ({
    read: { k: "read", groups },
    busy: false,
    note: null,
    retry: () => {},
    leave: () => {},
  }),
  useSelfChecks: () => ({}),
}));
vi.mock("@ohmail/app-logic/reader", () => ({ placeOfFolder: () => null }));
vi.mock("../../../src/frame/index.js", () => ({
  useFrame: () => ({ route: { place: "settings", sub: null } }),
}));
vi.mock("../../../src/mailboxes/pane/say.js", () => ({
  useStamps: () => ({ when: (iso: string) => iso }),
}));
vi.mock("../../../src/text/index.js", () => ({
  useText: () => Object.assign((key: string) => key, { has: () => false }),
}));
vi.mock("../../../src/host/index.js", () => ({ NONE: Symbol("none") }));

afterEach(cleanup);

const props = {
  m: { id: "m", address: "someone@example.test" },
  model: {
    wire: { filings: {} },
    list: { now: Date.parse("2026-12-23T09:00:00.000Z") },
    refreshMailState: () => {},
  },
} as unknown as RowProps;

describe("the presses of a waiting filing", () => {
  it("names the folder each pair acts on", () => {
    render(<WaitingFilings {...props} />);
    expect(screen.getByRole("button", { name: "retry · Travel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "leave · Travel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "retry · Studio" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "leave · Studio" })).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(4);
  });

  it("keeps the four words in order, drawn as before", () => {
    render(<WaitingFilings {...props} />);
    const words = screen.getAllByRole("button").map((b) => b.textContent?.split(" ")[0]);
    expect(words).toEqual(["retry", "leave", "retry", "leave"]);
  });
});
