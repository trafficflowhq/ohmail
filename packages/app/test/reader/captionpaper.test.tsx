/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { TextProvider } from "../../src/text/index.js";
import { useReaderWindow } from "../../src/reader/actions/LetterMenu.js";
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import writeEn from "../../messages/write.en.json" with { type: "json" };

/*
 * A detached letter whose subject is only invisible mail filler (zero-width space and soft hyphen) must still be
 * named "No subject"; a visible subject, even padded with spaces, goes to the window unchanged.
 */
const mocks = vi.hoisted(() => {
  const title = vi.fn();
  return { title, host: { current: { kind: "reader" as const, id: "m1" }, title } };
});

vi.mock("../../src/frame/windows.js", async (load) => {
  const real = await load<typeof import("../../src/frame/windows.js")>();
  return {
    ...real,
    useWindowHost: (() => mocks.host) as unknown as typeof real.useWindowHost,
    useMessageWindow: (() => undefined) as unknown as typeof real.useMessageWindow,
  };
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <TextProvider locale="en" messages={{ ...readerEn, ...writeEn }} timeZone="UTC">
    {children}
  </TextProvider>
);

const bare = (subject: string) => ({ id: "m1", subject }) as unknown as EngineMessage;

beforeEach(() => {
  mocks.title.mockClear();
});

it("filler-only subjects say No subject, padded visible subjects stay as written", () => {
  const filler = `${String.fromCharCode(0x200b)}${String.fromCharCode(0xad)}`;
  const { rerender } = renderHook(({ subject }) => useReaderWindow(bare(subject)), {
    initialProps: { subject: filler },
    wrapper,
  });
  expect(mocks.title).toHaveBeenLastCalledWith("No subject");

  rerender({ subject: "  Train 🚆  " });
  expect(mocks.title).toHaveBeenLastCalledWith("  Train 🚆  ");
});
