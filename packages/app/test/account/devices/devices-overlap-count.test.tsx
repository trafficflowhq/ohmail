/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FactorSlot } from "../../../src/account/contract.js";
import { devicesPane } from "../../../src/account/devices/pane.js";
import type { DeviceLabel } from "../../../src/settings/values.js";
import { FrameContext, type FrameInner } from "../../../src/frame/commands.js";
import { TextProvider } from "../../../src/text/index.js";
import menu from "../../../messages/settings-menu.en.json" with { type: "json" };

afterEach(cleanup);

const frame = {
  api: { host: { engine: {}, session: { scope: "one", account: "one" } }, route: { sub: "general" } },
} as unknown as FrameInner;
const wrapper = ({ children }: { children: ReactNode }) => (
  <TextProvider locale="en" messages={menu} timeZone="UTC">
    <FrameContext.Provider value={frame}>{children}</FrameContext.Provider>
  </TextProvider>
);
const refuse = (): never => {
  throw new Error("the summary does not use this part");
};
const refuseFactor: FactorSlot = refuse;

type Reader = (account: string) => Promise<readonly DeviceLabel[]>;

function held() {
  let settle!: (devices: readonly DeviceLabel[]) => void;
  const promise = new Promise<readonly DeviceLabel[]>((done) => {
    settle = done;
  });
  return { promise, settle };
}

/** One registration: two answers held back, the watcher's refresh caught from the effect. */
function mounted() {
  const answers = [held(), held()];
  let refresh: (() => void) | undefined;
  const readSessions = vi
    .fn<Reader>()
    .mockImplementationOnce(() => answers[0].promise)
    .mockImplementationOnce(() => answers[1].promise);
  const catchRefresh = (next: () => void) => {
    refresh = next;
    return () => {};
  };
  const useWatch = () => catchRefresh;
  const pane = devicesPane({ useDoor: refuse, readSessions, useWatch, factor: refuseFactor });
  const hook = renderHook(() => pane.useSummary!(), { wrapper });
  return { hook, answers, readSessions, pull: () => act(() => refresh?.()) };
}

describe("a watch refresh that overlaps the first read", () => {
  it("the summary shows the count of the newer answer", async () => {
    const { hook, answers, readSessions, pull } = mounted();
    expect(readSessions).toHaveBeenCalledTimes(1);
    pull();
    expect(readSessions).toHaveBeenCalledTimes(1);
    await act(async () => {
      answers[0].settle([{ kind: "ios" }]);
      await answers[0].promise;
    });
    await vi.waitFor(() => expect(readSessions).toHaveBeenCalledTimes(2));
    await act(async () => {
      answers[1].settle([{ kind: "ios" }, { kind: "android" }]);
      await answers[1].promise;
    });
    expect(hook.result.current?.value).toBe("2 devices");
    expect(hook.result.current?.detail).toBe("iOS, Android");
  });

  it("with the answers back in the other order, the same summary appears", async () => {
    const { hook, answers, pull } = mounted();
    pull();
    await act(async () => {
      answers[1].settle([{ kind: "ios" }, { kind: "android" }]);
      await answers[1].promise;
    });
    await act(async () => {
      answers[0].settle([{ kind: "ios" }]);
      await answers[0].promise;
    });
    expect(hook.result.current?.value).toBe("2 devices");
    expect(hook.result.current?.detail).toBe("iOS, Android");
  });
});
