/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { consentVia, useConsentState } from "@ohmail/app-logic/consent";

it("stops while a withdrawal is in flight and never restores agreement from the boot cache", async () => {
  const pending = Promise.withResolvers<Response>();
  const get = vi.fn(async (_: string, init?: RequestInit) => {
    if (init?.method === "PATCH") return pending.promise;
    return Response.json({ dormancyDays: 60, faultReports: true, faultReportsAsked: true });
  });
  const transport = { ...consentVia(get), foldersStorable: true };
  const hook = renderHook(() => useConsentState(true, "reports-session", transport));
  await waitFor(() => expect(hook.result.current.faultReports).toBe(true));
  let saved: Promise<void>;
  act(() => {
    saved = hook.result.current.setFaultReports!(false);
  });
  expect(hook.result.current.faultReports).toBe(false);
  await act(async () => {
    pending.resolve(Response.json({ faultReports: false, faultReportsAsked: true }));
    await saved;
  });
  hook.unmount();
  const old = { ...consentVia(async () => Response.json({ dormancyDays: 60 })), foldersStorable: true };
  const again = renderHook(() => useConsentState(true, "reports-session", old));
  expect(again.result.current.faultReports).toBeUndefined();
  await waitFor(() => expect(again.result.current.onboardingKnown).toBe(true));
  expect(again.result.current.setFaultReports).toBeUndefined();
  again.unmount();
});

it("rechecks the capability when the session renews and unsubscribes on exit", async () => {
  const { watchReportCapability } = await import("../app/hello");
  const check = vi.fn();
  const stop = watchReportCapability(vi.fn(), check);
  window.dispatchEvent(new Event("ohmail:session-minted"));
  stop();
  window.dispatchEvent(new Event("ohmail:session-minted"));
  expect(check).toHaveBeenCalledTimes(1);
});

it("waits for paint and idle, then imports the hook only with both permissions", async () => {
  const { ReportOffer } = await import("../../../packages/app/src/mail/ground/report-offer");
  const { render } = await import("@testing-library/react");
  for (const [enabled, agreed] of [
    [false, true],
    [true, false],
    [true, true],
  ] as const) {
    let paint: () => void = vi.fn();
    let idle: () => void = vi.fn();
    const view = {
      requestAnimationFrame: (fn: () => void) => {
        paint = fn;
        return 1;
      },
      requestIdleCallback: (fn: () => void) => {
        idle = fn;
        return 2;
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      cancelAnimationFrame: vi.fn(),
      cancelIdleCallback: vi.fn(),
    } as unknown as Window;
    const fetch = vi.fn(async () => Response.json({ features: { clientReports: enabled } }));
    const offer = vi.fn();
    const load = vi.fn(async () => ({ ReportSender: () => null }));
    const mounted = render(<ReportOffer {...{ view, fetch, offer, agreed, load }} />);
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => paint());
    expect(fetch).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    await act(async () => idle());
    expect(fetch).toHaveBeenCalledWith("/hello");
    expect(offer).toHaveBeenLastCalledWith(enabled);
    expect(load).toHaveBeenCalledTimes(enabled && agreed ? 1 : 0);
    mounted.unmount();
  }
});
