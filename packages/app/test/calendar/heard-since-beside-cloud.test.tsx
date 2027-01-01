/** @vitest-environment jsdom */
/** Beside Cloud the desktop's copy answers for the account, not the mail state's own last answer. */
import type { ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnectionRecord } from "@ohmail/wire";
import { MailStateContext, type MailStateBinding } from "@ohmail/app-logic/mail-state/mail-state-binding";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const stamp = (offset: number) => new Date(NOW + offset * 60_000).toISOString();

vi.mock("../../src/frame/commands.js", async (load) => {
  const real = await load<typeof import("../../src/frame/commands.js")>();
  return {
    ...real,
    useFrame: (() => ({
      host: {
        engine: {
          subscribe: () => () => undefined,
          freshness: () => ({ state: "current" as const, asOf: stamp(0) }),
        },
        reads: { copyAge: async () => undefined },
      },
    })) as unknown as typeof real.useFrame,
  };
});

import { useOverdueChecks } from "../../src/calendar/connection-notice.js";

const connection: CalendarConnectionRecord = {
  id: "one",
  provider: "caldav",
  label: "One",
  status: "active",
  errorCode: null,
  grantMailboxId: null,
  serverHost: null,
  consentedAt: null,
  lastSyncedAt: stamp(-23 * 60),
  nextPollAt: stamp(-31),
  createdAt: stamp(-1440),
  updatedAt: stamp(-1440),
};

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function withCopy(asOf: string, state: "current" | "stale") {
  const value = { freshness: { state, asOf } } as unknown as MailStateBinding;
  return ({ children }: { children: ReactNode }) => (
    <MailStateContext.Provider value={value}>{children}</MailStateContext.Provider>
  );
}

describe("beside Cloud the copy's last answer says whether a check is missed", () => {
  it("follows the copy, not the engine", () => {
    const stale = renderHook(() => useOverdueChecks([connection]), {
      wrapper: withCopy(stamp(-180), "stale"),
    });
    expect(stale.result.current(connection)).toBe(false);

    const fresh = renderHook(() => useOverdueChecks([connection]), {
      wrapper: withCopy(stamp(0), "current"),
    });
    expect(fresh.result.current(connection)).toBe(true);

    const none = renderHook(() => useOverdueChecks([connection]));
    expect(none.result.current(connection)).toBe(false);
  });
});
