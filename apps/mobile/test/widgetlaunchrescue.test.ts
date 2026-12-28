/**
 * THE LAUNCH URL READERS MAY THROW — a restored Android task's activity is gone, the bridge is busy. Recovery must
 * then return quietly: the app starts as usual, the widgets still open when a readable URL arrives, and a failed read
 * delivers nothing.
 */
import { beforeEach, expect, it, vi } from "vitest";

const scene = vi.hoisted(() => ({
  widgetLaunchUrl: vi.fn(),
  setLive: vi.fn(),
  getLinkingURL: vi.fn(),
}));

vi.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) =>
    name === "ExpoLinking"
      ? { getLinkingURL: scene.getLinkingURL }
      : { widgetLaunchUrl: scene.widgetLaunchUrl, setLive: scene.setLive },
}));

import { calendarLifecycle, recoverWidgetLaunch } from "../src/calendar/calendar-native";
import { watchWidgetLinks } from "../src/calendar/opened";

beforeEach(() => {
  scene.widgetLaunchUrl.mockReset();
  scene.getLinkingURL.mockReset();
  scene.setLive.mockReset().mockResolvedValue(true);
});

it("starts as usual when the widget launch URL read throws", async () => {
  scene.widgetLaunchUrl.mockImplementation(() => {
    throw new Error("activity unavailable");
  });
  const delivered: string[] = [];
  const stop = watchWidgetLinks((next) => { delivered.push(next); });
  try {
    expect(() => recoverWidgetLaunch()).not.toThrow();
    await calendarLifecycle()!.open("phone");
    expect(scene.setLive).toHaveBeenCalledTimes(1);
    expect(scene.setLive).toHaveBeenCalledWith("phone");
    expect(scene.getLinkingURL).not.toHaveBeenCalled();
    expect(delivered).toEqual([]);
  } finally {
    stop();
  }
});

it("falls back to Expo's saved URL and delivers only a readable one", () => {
  scene.widgetLaunchUrl.mockReturnValue(null);
  scene.getLinkingURL.mockImplementation(() => {
    throw new Error("no saved intent");
  });
  const delivered: string[] = [];
  const stop = watchWidgetLinks((next) => { delivered.push(next); });
  try {
    expect(() => recoverWidgetLaunch()).not.toThrow();
    expect(delivered).toEqual([]);
    scene.getLinkingURL.mockReturnValue("ohcal://calendar-widget/11111111-1111-1111-1111-111111111111/d2026-12-28");
    recoverWidgetLaunch();
    expect(delivered).toEqual(["11111111-1111-1111-1111-111111111111/d2026-12-28"]);
  } finally {
    stop();
  }
});