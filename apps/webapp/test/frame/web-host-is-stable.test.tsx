/** @vitest-environment jsdom */
/**
 * THE WEB HANDS THE FRAME ONE HOST WHILE NOTHING CHANGED. Today's views are fed from the host once per host object;
 * an entry that built a new record on every render would draw the whole old shell again on every poll of the page.
 */
import type { ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { TextProvider } from "@ohmail/app/text";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NONE, type FrameSupplies, type HostContract } from "@ohmail/app/host";
import { useCloudMailHost as useWebHost } from "../../app/(product)/mailbox/CloudShell";
import { type WebWords } from "../../app/(product)/mailbox/web-supplies";
import messages from "../../messages/en.json";

/** The words' provider the page's every entry stands under (`LocaleShell`), as the frame's tests mount it. */
const Words = ({ children }: { children: ReactNode }) => (
  <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
    <TextProvider locale="en" messages={messages} timeZone="UTC">{children}</TextProvider>
  </NextIntlClientProvider>
);

const named = <T,>(name: string) => ({ named: name }) as unknown as T;
const frame = {
  places: named("places"), stages: named("stages"), overs: named("overs"), address: named("address"), window: named("window"),
  appearance: named("appearance"), recover: NONE,
} as FrameSupplies;
const engine = named<HostContract["engine"]>("engine");
const words: WebWords = {
  server: { pairing: true, remoteImages: false, searchPeople: false }, invites: false, subscriptionPage: true, withdrawManage: () => undefined,
  storageBlock: false, account: "acct-1", firstRun: undefined, mailboxFacts: async () => [],
  resolve: async () => ({ kind: "none" }) as never, confirmed: () => undefined,
};

afterEach(() => vi.restoreAllMocks());

describe("the web's host", () => {
  it("is the same record on a render with nothing changed, and a new one when an answer moves", () => {
    const view = renderHook((w: WebWords) => useWebHost(engine, w, frame), { initialProps: words, wrapper: Words });
    const first = view.result.current;
    view.rerender(words);
    expect(view.result.current).toBe(first);
    view.rerender({ ...words, account: "acct-2" });
    expect(view.result.current).not.toBe(first);
    expect(view.result.current.session.account).toBe("acct-2");
  });

  it("answers the connect form's key with its own wire, one wire for the page's life", () => {
    const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
    const view = renderHook((w: WebWords) => useWebHost(engine, w, frame), { initialProps: words, wrapper: Words });
    const { connect: wire, mailboxes } = view.result.current.wires;
    expect(mailboxes).not.toBe(NONE);
    if (wire === NONE) throw new Error("the web connects mailboxes");
    expect(Object.keys(wire).sort()).toEqual(["connect", "discover", "edit", "localServerWait", "probe", "signIn"]);
    expect(wire.localServerWait).toBe(false);
    expect(wire.edit).not.toBe(NONE);
    expect(wire.signIn).not.toBe(NONE);
    view.rerender({ ...words, account: "acct-2" });
    expect(view.result.current.wires.connect).toBe(wire);
    // Nothing is read or taken by standing the wire: a return is read only when a form asks.
    expect(view.result.current.wires.mailboxes).toBe(mailboxes);
    expect(fetched).not.toHaveBeenCalled();
  });
});
