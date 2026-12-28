/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  useGapNotices,
  useOrganizerNotices,
  type OrganizerNoticesInput,
} from "../../../src/mailboxes/pane/notices.js";
import type { PaneNotice } from "../../../src/mailboxes/pane/notices.js";
import { NONE } from "../../../src/mailboxes/pane/calls.js";
import { gapOffers } from "../../../src/mail-state/mail-state.js";

type Facts = OrganizerNoticesInput["facts"];
type GapFacts = Parameters<typeof gapOffers>[0];
const AT = "2026-11-16T08:00:00.000Z";

const stopped = (id: string, address: string) => ({
  id,
  address,
  status: "connected",
  organizerRole: "reader" as const,
  organizedBy: { kind: "local", name: "Pine's MacBook", since: AT },
  organizerState: "stopped" as const,
  organizerEventAt: AT,
  organizerEventSeenAt: null,
});

function factsFor(gapAlpha: number, gapBravo: number): GapFacts {
  const pair = (id: string, gapLetters: number) => ({
    id,
    address: `${id}@example.org`,
    status: "connected",
    organizerRole: "organizer",
    gapLetters,
  });
  return [pair("alpha", gapAlpha), pair("bravo", gapBravo)] as unknown as GapFacts;
}

interface Gate {
  settle(): void;
  fail(err: unknown): void;
}

/** One shared deferred helper: each id gets a promise the test settles or fails by hand. */
function gateFor(gates: Map<string, Gate>, id: string): Promise<unknown> {
  return new Promise((_resolve, reject) => {
    gates.set(id, { settle: () => _resolve(undefined), fail: reject });
  });
}

afterEach(cleanup);

it("clears the offline warning while a retried dismissal is pending", async () => {
  const refresh = vi.fn();
  const gates = new Map<string, Gate>();
  const input: OrganizerNoticesInput = {
    facts: [stopped("a", "first@example.org")] as Facts,
    acknowledge: (mailboxId: string) => gateFor(gates, mailboxId),
    refresh,
    open: NONE,
  };
  const { result } = renderHook(() => useOrganizerNotices(input));
  const press = () => result.current[0]!.acts.find((a) => a.label.key === "noticeDismiss")!.press();
  act(() => press());
  await act(async () => gates.get("a")!.fail(new TypeError()));
  expect(result.current[0]!.line).toEqual({ key: "noticeDismissOffline" });
  act(() => press());
  expect(result.current[0]!.line).toBeUndefined();
  await act(async () => gates.get("a")!.settle());
  expect(result.current.length).toBe(0);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("clears the offline warning while the offer is answered again", async () => {
  const refresh = vi.fn();
  const gates = new Map<string, Gate>();
  const answer = vi.fn((mailboxId: string) => gateFor(gates, mailboxId));
  const { result } = renderHook(() => useGapNotices({ facts: factsFor(3, 3), answer, refresh }));
  const noticeOf = (id: string): PaneNotice => {
    const found = result.current.find((n) => n.id === id);
    expect(found, `notice for ${id}`).toBeDefined();
    return found!;
  };
  const press = (id: string) => noticeOf(id).acts[0]!.press();
  act(() => press("alpha"));
  await act(async () => gates.get("alpha")!.fail({ status: 409 }));
  act(() => press("bravo"));
  await act(async () => gates.get("bravo")!.fail(new TypeError("offline")));
  expect(noticeOf("alpha").line).toEqual({ key: "gapChanged" });
  expect(noticeOf("bravo").line).toEqual({ key: "gapOffline" });
  act(() => press("bravo"));
  expect(noticeOf("bravo").line).toBeUndefined();
  expect(result.current.map((n) => n.id)).toEqual(["alpha", "bravo"]);
  await act(async () => gates.get("bravo")!.settle());
  expect(result.current.map((n) => n.id)).toEqual(["alpha"]);
  expect(noticeOf("alpha").line).toEqual({ key: "gapChanged" });
  expect(refresh).toHaveBeenCalledTimes(3);
});
