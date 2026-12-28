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
  organizedBy: { kind: "local", name: "Pine's MacBook", since: AT },
  organizerState: "stopped" as const,
  organizerEventAt: AT,
  organizerEventSeenAt: null,
});

interface Gate {
  settle(): void;
  fail(err: unknown): void;
}

afterEach(cleanup);

it("a failed dismissal shows while another mailbox's is still waiting", async () => {
  const refresh = vi.fn();
  const gates = new Map<string, Gate>();
  const input: OrganizerNoticesInput = {
    facts: [stopped("a", "first@example.org"), stopped("b", "second@example.org")] as Facts,
    acknowledge: (mailboxId: string) =>
      new Promise((_resolve, reject) => {
        gates.set(mailboxId, { settle: () => _resolve(undefined), fail: reject });
      }),
    refresh,
    open: NONE,
  };
  const { result } = renderHook(() => useOrganizerNotices(input));
  act(() => result.current[0]!.acts.find((a) => a.label.key === "noticeDismiss")!.press());
  await act(async () => gates.get("a")!.fail(new TypeError()));
  expect(result.current[0]!.line).toEqual({ key: "noticeDismissOffline" });
  expect(refresh).toHaveBeenCalledTimes(0);
  await act(async () => gates.get("b")!.settle());
  expect(result.current.length).toBe(1);
  expect(result.current[0]!.line).toEqual({ key: "noticeDismissOffline" });
  expect(result.current[0]!.title.values?.address).toBe("first@example.org");
  expect(refresh).toHaveBeenCalledTimes(1);
});
