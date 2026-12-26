/**
 * When the browser refuses a replacement notice, the earlier notice that is still listed keeps its
 * tap: the failed replacement's handle answers false and the still-visible one opens once.
 */
import { expect, it, vi } from "vitest";
import { browserNoticePage, subscribeBrowserNoticeOpening } from "../app/shell/notice-emitter";

const TAG = "ohmail-cal-alert";

function fakePage(refuse: (calls: number) => Promise<void>) {
  const controller = {};
  const listening = vi.fn();
  let calls = 0;
  const showNotification = vi.fn(async (_title: string, _options: NotificationOptions) => {
    calls += 1;
    await refuse(calls);
  });
  vi.stubGlobal("navigator", { serviceWorker: {
    controller,
    getRegistration: async () => ({ showNotification, getNotifications: async () => [] }),
    addEventListener: listening,
    removeEventListener: vi.fn(),
  } });
  const stop = subscribeBrowserNoticeOpening();
  const send = (handle: string) => {
    const posted = vi.fn();
    listening.mock.calls[0]![1]({
      source: controller, data: { type: "ohmail:notice-open", open: handle },
      ports: [{ postMessage: posted }],
    });
    return posted;
  };
  const handleOf = (call: number) => showNotification.mock.calls[call - 1]![1].data.open as string;
  return { send, handleOf, stop };
}

it("the earlier notice still opens after the browser refuses its replacement", async () => {
  await browserNoticePage.closeAll();
  const fake = fakePage(async calls => { if (calls === 2) throw new Error("refused"); });
  try {
    const firstOpen = vi.fn(() => true);
    const secondOpen = vi.fn(() => true);
    expect(await browserNoticePage.show("First", "text", TAG, () => true, firstOpen)).toBe(true);
    expect(await browserNoticePage.show("Second", "text", TAG, () => true, secondOpen)).toBe(false);
    expect(fake.send(fake.handleOf(2))).toHaveBeenCalledWith(false);
    expect(secondOpen).not.toHaveBeenCalled();
    expect(fake.send(fake.handleOf(1))).toHaveBeenCalledWith(true);
    expect(firstOpen).toHaveBeenCalledOnce();
    expect(fake.send(fake.handleOf(1))).toHaveBeenCalledWith(false);
    expect(firstOpen).toHaveBeenCalledOnce();
  } finally {
    fake.stop();
    await browserNoticePage.closeAll();
    vi.unstubAllGlobals();
  }
});

it("a refusal arriving after a newer acceptance restores nothing over the newer one", async () => {
  await browserNoticePage.closeAll();
  let entered: () => void = () => undefined;
  const waitForEntry = new Promise<void>(resolve => { entered = resolve; });
  let refuseLate: (reason: Error) => void = () => undefined;
  const held = new Promise<void>((_resolve, reject) => { refuseLate = reject; });
  const fake = fakePage(async calls => {
    if (calls === 2) {
      entered();
      await held;
    }
  });
  try {
    const opens = [vi.fn(() => true), vi.fn(() => true), vi.fn(() => true)];
    expect(await browserNoticePage.show("First", "text", TAG, () => true, opens[0]!)).toBe(true);
    const middle = browserNoticePage.show("Second", "text", TAG, () => true, opens[1]!);
    await waitForEntry;
    expect(await browserNoticePage.show("Third", "text", TAG, () => true, opens[2]!)).toBe(true);
    refuseLate(new Error("refused"));
    expect(await middle).toBe(false);
    expect(fake.send(fake.handleOf(1))).toHaveBeenCalledWith(false);
    expect(fake.send(fake.handleOf(3))).toHaveBeenCalledWith(true);
    expect(opens[2]!).toHaveBeenCalledOnce();
    expect(fake.send(fake.handleOf(3))).toHaveBeenCalledWith(false);
    expect(opens[0]!).not.toHaveBeenCalled();
    expect(opens[1]!).not.toHaveBeenCalled();
  } finally {
    fake.stop();
    await browserNoticePage.closeAll();
    vi.unstubAllGlobals();
  }
});