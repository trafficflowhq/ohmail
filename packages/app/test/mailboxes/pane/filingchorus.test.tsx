/**
 * Two waiting groups side by side announce themselves: each names the folder it waits for, so a screen reader
 * hears “waiting · Travel” and “waiting · Studio” instead of the same “waiting” twice.
 */
/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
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

describe("waiting filing groups named for their folder", () => {
  it("announces each group with its folder", () => {
    render(<WaitingFilings {...props} />);
    expect(screen.getByRole("group", { name: "waiting · Travel" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "waiting · Studio" })).toBeTruthy();
  });

  it("keeps the retry press inside the studio group", () => {
    render(<WaitingFilings {...props} />);
    const studio = screen.getByRole("group", { name: "waiting · Studio" });
    expect(within(studio).getByRole("button", { name: "retry · Studio" })).toBeTruthy();
  });
});
