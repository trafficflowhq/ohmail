/**
 * THE CAPTION ON THE PHONE'S LATEST LETTER: when the letter's own subject has no words — empty or only spaces —
 * the sheet shows the caption the column handed it, not nothing and not blanks.
 */
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Letter } from "../../src/reader/Letter.js";

vi.mock("@ohmail/ui/mail", () => ({
  Message: ({ subject }: { subject?: string }) => createElement("div", null, subject || "(none)"),
  MessageHead: () => null,
  LetterViews: () => null,
  TextNotKept: () => null,
  LetterHistory: () => null,
}));
vi.mock("@ohmail/app-logic/reader", () => ({
  useLetterBody: () => ({ state: "full", text: "ok" }),
  useJunkRefill: () => false,
  emptiedForSpace: () => false,
  letterReady: () => true,
  letterPictures: () => ({}),
  letterStampInstant: () => null,
  readIsItsRelease: () => false,
  withheldKeyOf: () => "withheld",
}));
vi.mock("@ohmail/app-logic/reading", () => ({ useLiveBody: () => ({ live: {} }) }));
vi.mock("@ohmail/app-logic/session/ui-vitals", () => ({}));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { device: {}, wires: {}, session: {} } }),
}));
vi.mock("../../src/frame/feeds.js", () => ({ useSignal: () => ({}) }));
vi.mock("../../src/frame/room.js", () => ({}));
vi.mock("../../src/host/index.js", () => ({ NONE: "none" }));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../src/reader/parts.js", () => ({
  useParts: () => ({ sentCopy: "none", invitation: "none", body: () => null }),
}));
vi.mock("../../src/reader/files/use-files-ahead.js", () => ({ useFilesAhead: () => undefined }));
vi.mock("../../src/reader/files/Files.js", () => ({ LetterFiles: () => null }));
vi.mock("../../src/reader/InlineArtBody.js", () => ({ inlineArtBody: () => null }));
vi.mock("../../src/reader/LetterHead.js", () => ({}));
vi.mock("../../src/reader/BodyLoadStatus.js", () => ({}));
vi.mock("../../src/reader/CopyCode.js", () => ({}));
vi.mock("../../src/reader/DamageNote.js", () => ({}));

/** One letter drawn as the latest sheet of a threaded conversation: the column's caption is "Rail". */
function sheet(subject: string): string {
  const message = { id: "m", subject } as import("@ohmail/wire").EngineMessage;
  const props = {
    message,
    showSubject: true,
    subject: "Rail",
    opened: true,
    look: "dot",
    reading: false,
    presented: false,
    unread: false,
    onPerson: () => {},
  } as unknown as ComponentProps<typeof Letter>;
  return renderToStaticMarkup(createElement(Letter, props));
}

describe("the caption on the phone's latest letter", () => {
  it("shows the column's caption when the letter's subject is empty", () => {
    expect(sheet("")).toContain(">Rail</div>");
  });
  it("shows the column's caption when the subject is only spaces", () => {
    expect(sheet("  ")).toContain(">Rail</div>");
  });
  it("shows the letter's own subject when it has words", () => {
    expect(sheet("Trip")).toContain(">Trip</div>");
  });
});
