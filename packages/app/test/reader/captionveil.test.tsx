/**
 * THE CAPTION WHEN THE SUBJECT HOLDS ONLY INVISIBLE MARKS: zero-width spaces, combining marks and soft hyphens draw
 * no words, so a subject of them alone must fall through to the column's caption — and never blank the heading.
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

/** One letter drawn as the latest sheet of a threaded conversation, with a chosen column caption. */
function sheet(subject: string, caption: string | undefined = "Rail"): string {
  const message = { id: "m", subject } as import("@ohmail/wire").EngineMessage;
  const props = {
    message,
    showSubject: true,
    subject: caption,
    opened: true,
    look: "dot",
    reading: false,
    presented: false,
    unread: false,
    onPerson: () => {},
  } as unknown as ComponentProps<typeof Letter>;
  return renderToStaticMarkup(createElement(Letter, props));
}

describe("the caption when the subject holds only invisible marks", () => {
  it("shows the caption when the subject is a zero-width space", () => {
    expect(sheet("\u200b")).toContain(">Rail</div>");
  });
  it("shows the caption when the subject is space, a combining mark and a soft hyphen", () => {
    expect(sheet(" \u034f\u00ad")).toContain(">Rail</div>");
  });
  it("shows nothing when the subject is empty and the caption draws nothing either", () => {
    expect(sheet("", "\u200b")).toContain(">(none)</div>");
  });
  it("keeps the letter's own subject whole when a mark hides among its words", () => {
    expect(sheet("A\u200bB")).toContain(`>A\u200bB</div>`);
  });
});
