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

it("raises a Calendar window that is still loading instead of opening a second one", () => {
  const loading = blankWindow();
  requestWindow.mockReturnValue(loading);
  const target = { kind: "cal", owner: "loading" } as const;
  expect(reserveBrowserWindow(target)!.open()).toBe(true);
  expect(reserveBrowserWindow(target)!.open()).toBe(true);
  expect(requestWindow).toHaveBeenCalledOnce();
  expect(loading.location.replace).toHaveBeenCalledOnce();
  expect(loading.focus).toHaveBeenCalledOnce();
});

it("leaves a Mail window alone that now shows another account", () => {
  const first = blankWindow();
  const second = blankWindow();
  requestWindow.mockReturnValueOnce(first).mockReturnValueOnce(second);
  const target = { kind: "mail", owner: "here" } as const;
  expect(reserveBrowserWindow(target)!.open()).toBe(true);
  const other = new URL(first.location.replace.mock.calls[0]![0]);
  other.searchParams.set("windowOwner", "elsewhere");
  first.location.href = other.href;
  first.location.hash = other.hash;
  expect(reserveBrowserWindow(target)!.open()).toBe(true);
  expect(requestWindow).toHaveBeenCalledTimes(2);
  expect(first.focus).not.toHaveBeenCalled();
});

it("treats a Mail window that moved to another page as gone and raises its replacement", () => {
  const first = blankWindow();
  const second = blankWindow();
  requestWindow.mockReturnValueOnce(first).mockReturnValueOnce(second);
  const target = { kind: "mail", owner: "away" } as const;
  expect(reserveBrowserWindow(target)!.open()).toBe(true);
  first.location.href = new URL("/help", window.location.href).href;
  first.location.hash = "";
  expect(reserveBrowserWindow(target)!.open()).toBe(true);
  expect(requestWindow).toHaveBeenCalledTimes(2);
  expect(first.focus).not.toHaveBeenCalled();
  second.location.href = second.location.replace.mock.calls[0]![0];
  second.location.hash = "#/news";
  expect(reserveBrowserWindow(target)!.open()).toBe(true);
  expect(second.focus).toHaveBeenCalledOnce();
  expect(first.focus).not.toHaveBeenCalled();
});
