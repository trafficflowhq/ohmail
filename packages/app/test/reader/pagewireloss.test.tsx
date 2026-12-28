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
    onmessageerror: undefined as ((event: MessageEvent) => void) | undefined,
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
  return { view, screen, channel };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("a lost preview connection shows the error and late pages stay out", async () => {
  const { view, screen, channel } = await open();
  const reply = channel.port1.onmessage!;
  act(() => channel.port1.onmessageerror?.(new MessageEvent("messageerror")));
  screen.rerender(<>{view.result.current.content}</>);
  expect(screen.getByRole("status").textContent).toBe("pdfErrorTitle");
  expect(screen.container.querySelector("iframe")).toBeNull();
  expect(channel.port1.close).toHaveBeenCalledTimes(1);
  act(() => reply({ data: { page: 1, total: 2 } }));
  expect(view.result.current.total).toBe(0);
});

it("a normal reply replaces the rendering notice", async () => {
  const { view, screen, channel } = await open();
  act(() => channel.port1.onmessage!({ data: { page: 1, total: 2 } }));
  screen.rerender(<>{view.result.current.content}</>);
  expect(view.result.current.total).toBe(2);
  expect(screen.queryByRole("status")).toBeNull();
});
