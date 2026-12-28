/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { MouseEvent, ReactNode } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { TextProvider } from "../../src/text/index.js";
import { useReaderWindow } from "../../src/reader/actions/LetterMenu.js";
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import writeEn from "../../messages/write.en.json" with { type: "json" };

/*
 * The column menu follows the window action: when the action is withdrawn the menu folds away, and when the action
 * comes back the folded menu must stay gone — only a new press opens it again.
 */
const mocks = vi.hoisted(() => ({ present: true, action: { onPress: () => {} } }));

vi.mock("../../src/frame/windows.js", async (load) => {
  const real = await load<typeof import("../../src/frame/windows.js")>();
  return {
    ...real,
    useWindowHost: (() => null) as unknown as typeof real.useWindowHost,
    useMessageWindow: (() =>
      mocks.present ? mocks.action : undefined) as unknown as typeof real.useMessageWindow,
  };
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <TextProvider locale="en" messages={{ ...readerEn, ...writeEn }} timeZone="UTC">
    {children}
  </TextProvider>
);

const message = { id: "letter-one", subject: "Train" } as unknown as EngineMessage;

const pressOn = (target: HTMLDivElement) =>
  ({
    target,
    currentTarget: target,
    clientX: 10,
    clientY: 20,
    defaultPrevented: false,
    preventDefault: vi.fn(),
  }) as unknown as MouseEvent<HTMLDivElement>;

beforeEach(() => {
  mocks.present = true;
});

it("withdrawing the window action folds the menu away and it stays gone", () => {
  const opener = document.createElement("div");
  document.body.append(opener);
  const { result, rerender } = renderHook(() => useReaderWindow(message), { wrapper });
  act(() => result.current.onContextMenu?.(pressOn(opener)));
  expect(result.current.menu).not.toBeNull();

  mocks.present = false;
  rerender({});
  expect(result.current.menu).toBeNull();

  mocks.present = true;
  rerender({});
  expect(result.current.menu).toBeNull();
  opener.remove();
});

it("a new press opens the menu again while the action is available", () => {
  const opener = document.createElement("div");
  document.body.append(opener);
  const { result, rerender, unmount } = renderHook(() => useReaderWindow(message), { wrapper });
  act(() => result.current.onContextMenu?.(pressOn(opener)));
  mocks.present = false;
  rerender({});
  expect(result.current.menu).toBeNull();
  mocks.present = true;
  rerender({});
  act(() => result.current.onContextMenu?.(pressOn(opener)));
  rerender({});
  expect(result.current.menu).not.toBeNull();
  unmount();
  opener.remove();
});
