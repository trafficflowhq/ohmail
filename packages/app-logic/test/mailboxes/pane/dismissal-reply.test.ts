/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useOrganizerNotices, type OrganizerNoticesInput } from "../../../src/mailboxes/pane/notices.js";
import { NONE } from "../../../src/mailboxes/pane/calls.js";

type Facts = OrganizerNoticesInput["facts"];
const AT = "2026-11-16T08:00:00.000Z";

const stopped = (id: string, address: string) => ({
  id,
  address,
  status: "connected",
  organizerRole: "reader" as const,
  organizedBy: { kind: "local", name: "Mila's MacBook", since: AT },
  organizerState: "stopped" as const,
  organizerEventAt: AT,
  organizerEventSeenAt: null,
});

interface Gate {
  settle(): void;
  fail(err: unknown): void;
}

afterEach(cleanup);

it("keeps the later press's refusal when an earlier one fails after it", async () => {
  const refresh = vi.fn();
  const gates: Gate[] = [];
  const input: OrganizerNoticesInput = {
    facts: [stopped("a", "first@example.org")] as Facts,
    acknowledge: () =>
      new Promise((_resolve, reject) => {
        gates.push({ settle: () => _resolve(undefined), fail: reject });
      }),
    refresh,
    open: NONE,
  };
  const { result } = renderHook(() => useOrganizerNotices(input));
  const press = () => result.current[0]!.acts.find((a) => a.label.key === "noticeDismiss")!.press();
  act(() => press());
  act(() => press());
  await act(async () => gates[1]!.fail({ status: 402 }));
  await act(async () => gates[0]!.fail(new TypeError()));
  expect(result.current[0]!.line).toEqual({ key: "noticeDismissInactive" });
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("a later press that succeeds still clears the notice", async () => {
  const refresh = vi.fn();
  const gates: Gate[] = [];
  const input: OrganizerNoticesInput = {
    facts: [stopped("a", "first@example.org")] as Facts,
    acknowledge: () =>
      new Promise((_resolve, reject) => {
        gates.push({ settle: () => _resolve(undefined), fail: reject });
      }),
    refresh,
    open: NONE,
  };
  const { result } = renderHook(() => useOrganizerNotices(input));
  act(() => result.current[0]!.acts.find((a) => a.label.key === "noticeDismiss")!.press());
  await act(async () => gates[0]!.fail({ status: 402 }));
  expect(result.current[0]!.line).toEqual({ key: "noticeDismissInactive" });
  act(() => result.current[0]!.acts.find((a) => a.label.key === "noticeDismiss")!.press());
  await act(async () => gates[1]!.settle());
  expect(result.current).toEqual([]);
  expect(refresh).toHaveBeenCalledTimes(2);
});
