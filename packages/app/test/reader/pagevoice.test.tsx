/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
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

let latest: ReturnType<typeof usePdfLook> | undefined;
function Preview() {
  latest = usePdfLook(blob);
  return <>{latest.content}</>;
}

const frames = new Map<number, FrameRequestCallback>();
let frameId = 0;

function stubFrames() {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frameId += 1;
    frames.set(frameId, cb);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
}

function flushFrames() {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((cb) => cb(0));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  frames.clear();
});

it("the rendering status is hidden from readers until it has stood for two frames", () => {
  stubFrames();
  const screen = render(<Preview />);
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("rendering");
  expect(status.querySelector('[aria-hidden="true"]')).not.toBeNull();
  flushFrames();
  flushFrames();
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("rendering");
  expect(status.querySelector("[aria-hidden]")).toBeNull();
});

it("a failed page shows the error status the same way", () => {
  stubFrames();
  vi.stubGlobal("MessageChannel", FakeChannel);
  FakeChannel.latest = undefined;
  const screen = render(<Preview />);
  const frame = screen.container.querySelector("iframe")!;
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  fireEvent.load(frame);
  const channel = FakeChannel.latest!;
  act(() => channel.port1.onmessage!({ data: "ready" }));
  act(() => channel.port1.onmessage!({ data: { page: 1, total: 2 } }));
  expect(screen.queryByRole("status")).toBeNull();
  act(() => latest!.step(1));
  act(() => channel.port1.onmessageerror?.(new MessageEvent("messageerror")));
  expect(screen.container.querySelector("iframe")).toBeNull();
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("pdfErrorTitle");
  expect(status.querySelector('[aria-hidden="true"]')).not.toBeNull();
  flushFrames();
  flushFrames();
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("pdfErrorTitle");
  expect(status.querySelector("[aria-hidden]")).toBeNull();
});
