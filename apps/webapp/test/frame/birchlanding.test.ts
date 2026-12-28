/** @vitest-environment jsdom */
/** @vitest-environment-options {"url":"https://localhost/"} */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reserveBrowserWindow } from "../../app/shell/browser-mail";

const requestWindow = vi.fn();

const blankWindow = () => ({
  closed: false,
  opener: null,
  location: { href: "about:blank", hash: "", replace: vi.fn() },
  focus: vi.fn(),
  close: vi.fn(),
});

beforeEach(() => {
  requestWindow.mockReset();
  vi.spyOn(window, "open").mockImplementation(requestWindow);
});

afterEach(() => {
  for (const { value } of requestWindow.mock.results) {
    if (value) value.closed = true;
  }
  vi.restoreAllMocks();
});

const loadingRoutes = [
  { kind: "mail", route: "#/history" },
  { kind: "cal", route: "#/cal/week" },
] as const;

it.each(loadingRoutes)("raises the still loading window for the $kind route $route", ({ kind, route }) => {
  const owner = `loading-${kind}`;
  const first = blankWindow();
  const second = blankWindow();
  requestWindow.mockReturnValueOnce(first).mockReturnValueOnce(second);
  const target = { kind, owner, route } as const;
  expect(reserveBrowserWindow(target)!.open()).toBe(true);
  expect(reserveBrowserWindow(target)!.open()).toBe(true);
  expect(requestWindow).toHaveBeenCalledOnce();
  expect(first.location.replace).toHaveBeenCalledOnce();
  expect(first.focus).toHaveBeenCalledOnce();
});

it("asks for a second window once the first moved to another route", () => {
  const owner = "moved";
  const first = blankWindow();
  const second = blankWindow();
  requestWindow.mockReturnValueOnce(first).mockReturnValueOnce(second);
  const target = { kind: "mail", owner, route: "#/history" } as const;
  expect(reserveBrowserWindow(target)!.open()).toBe(true);
  const arrived = new URL(first.location.replace.mock.calls[0]![0] as string);
  arrived.hash = "#/ohbox";
  first.location.href = arrived.href;
  first.location.hash = arrived.hash;
  expect(reserveBrowserWindow(target)!.open()).toBe(true);
  expect(requestWindow).toHaveBeenCalledTimes(2);
  expect(first.focus).not.toHaveBeenCalled();
});