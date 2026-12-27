/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePdfLook } from "../../src/host/browser/pdf-look.js";

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));

class FakeChannel {
  static latest: FakeChannel | undefined;
  readonly port1 = {
    close: vi.fn(),
    postMessage: vi.fn(),
    onmessage: undefined as ((event: { data: unknown }) => void) | undefined,
  };
  readonly port2 = {};

  constructor() {
    FakeChannel.latest = this;
  }
}

const blob = new Blob(["%PDF-1.4"]);
Object.defineProperty(blob, "arrayBuffer", {
  value: () => Promise.resolve(new TextEncoder().encode("%PDF-1.4").buffer),
  configurable: true,
});

async function open() {
  vi.stubGlobal("MessageChannel", FakeChannel);
  FakeChannel.latest = undefined;
  const view = renderHook(() => usePdfLook(blob));
  const screen = render(<>{view.result.current.content}</>);
  const frame = screen.container.querySelector("iframe")!;
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  fireEvent.load(frame);
  const channel = FakeChannel.latest!;
  act(() => channel.port1.onmessage!({ data: "ready" }));
  await act(async () => {});
  const numeric = () =>
    channel.port1.postMessage.mock.calls
      .map((call) => call[0])
      .filter((data): data is number => typeof data === "number");
  return { view, channel, numeric };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("repeats of the same page post once and the reply still lands", async () => {
  const { view, channel, numeric } = await open();
  act(() => channel.port1.onmessage!({ data: { page: 1, total: 2 } }));
  act(() => view.result.current.step(1));
  act(() => view.result.current.step(1));
  act(() => view.result.current.step(1));
  expect(numeric()).toEqual([2]);
  expect(view.result.current.page).toBe(1);
  act(() => channel.port1.onmessage!({ data: { page: 2, total: 2 } }));
  expect(view.result.current.page).toBe(2);
});

it("steps to different pages and reversal before a reply post each distinct page", async () => {
  const { view, channel, numeric } = await open();
  act(() => channel.port1.onmessage!({ data: { page: 1, total: 3 } }));
  act(() => view.result.current.step(1));
  act(() => view.result.current.step(1));
  act(() => view.result.current.step(-1));
  expect(numeric()).toEqual([2, 3, 2]);
});
