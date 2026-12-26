/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { TextProvider } from "../../src/text/index.js";
import { useReaderWindow } from "../../src/reader/actions/LetterMenu.js";
import readerDe from "../../messages/reader.de.json" with { type: "json" };
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import writeDe from "../../messages/write.de.json" with { type: "json" };
import writeEn from "../../messages/write.en.json" with { type: "json" };

/*
 * A detached letter's window title: an empty or blank subject must say "No subject"/"Kein Betreff", a real subject
 * goes as it stands, and leaving the window restores "ohmail".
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

const locales = [
  { locale: "en" as const, messages: { ...readerEn, ...writeEn }, want: "No subject" },
  { locale: "de" as const, messages: { ...readerDe, ...writeDe }, want: "Kein Betreff" },
];

const bare = (subject: string) => ({ id: "m1", subject }) as unknown as EngineMessage;

beforeEach(() => {
  mocks.title.mockClear();
});

it.each(locales)(
  "a blank subject in $locale says $want, and leaving the window restores ohmail",
  ({ locale, messages, want }) => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <TextProvider locale={locale} messages={messages} timeZone="UTC">
        {children}
      </TextProvider>
    );
    const { rerender, unmount } = renderHook(({ subject }) => useReaderWindow(bare(subject)), {
      initialProps: { subject: "" },
      wrapper,
    });
    expect(mocks.title).toHaveBeenLastCalledWith(want);

    rerender({ subject: "   " });
    expect(mocks.title).toHaveBeenLastCalledWith(want);

    rerender({ subject: "Train" });
    expect(mocks.title).toHaveBeenLastCalledWith("Train");

    unmount();
    expect(mocks.title).toHaveBeenLastCalledWith("ohmail");
  },
);
