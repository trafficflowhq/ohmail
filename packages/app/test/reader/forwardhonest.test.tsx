/**
 * A FAILED FORWARD DOES NOT SAY IT WENT: the local outgoing copy already opens "Fwd:" and carries its audience, so
 * the head must not announce "Forwarded to …" while the send has not gone. Only the phase the send says moves that
 * line; the refusal, the recipients and the stored letters keep their places.
 */
/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { composeLandingMessage } from "@ohmail/app-logic/writing/writing-of";
import { Letter } from "../../src/reader/Letter.js";
import { PartsContext } from "../../src/reader/parts.js";
import type { LetterProps, PendingSend, ReaderParts } from "../../src/reader/ports.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import readerDe from "../../messages/reader.de.json" with { type: "json" };
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import writeDe from "../../messages/write.de.json" with { type: "json" };
import writeEn from "../../messages/write.en.json" with { type: "json" };

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: {
      device: { appearance: {}, build: { surface: "desktop" } },
      wires: { liveBody: "none" },
      session: { scope: "acct-one", recover: () => {} },
      features: { places: { settings: "none" } },
    },
    commands: { go: () => {} },
    plan: { device: "desktop" },
  }),
}));
vi.mock("../../src/frame/feeds.js", () => ({ useSignal: () => ({ scheme: "light" }) }));
vi.mock("../../src/frame/room.js", () => ({
  useOwnAddresses: () => ["studio@sample.invalid"],
  useMailboxWord: () => () => null,
  useMailboxName: () => () => null,
  useMailboxStatus: () => () => null,
}));

afterEach(cleanup);

const WORDS: Record<"en" | "de", Messages> = {
  en: { ...readerEn, ...writeEn } as Messages,
  de: { ...readerDe, ...writeDe } as Messages,
};

const OWN = "studio@sample.invalid";
const RECIPIENT = { name: "Harbour Desk", address: "harbour@sample.invalid" };
const AUDIENCE = {
  en: /^Forwarded to Harbour Desk/,
  de: /^Weitergeleitet an Harbour Desk/,
};
const REFUSAL = {
  en: writeEn.compose.statusForwardOriginalUnavailable,
  de: writeDe.compose.statusForwardOriginalUnavailable,
};
const SAID_NOT = { en: /Not sent/, de: /Nicht gesendet/ };

function BodyDouble(props: LetterProps) {
  return <p>{props.text}</p>;
}

const PARTS: ReaderParts = {
  body: BodyDouble,
  files: "none",
  pictures: "none",
  look: "none",
  sentCopy: "none",
  reply: "none",
  invitation: "none",
};

/** The local copy a forward leaves behind at the press: `local`, the Sent folder, and the forward's own subject. */
function outgoingForward(): EngineMessage {
  const at = Date.parse("2026-11-12T09:30:00.000Z");
  return composeLandingMessage(
    `outgoing:compose:${at}`,
    {
      at,
      body: "Words of the forward.",
      html: null,
      subject: "Fwd: Plans",
      to: [RECIPIENT],
      cc: [],
      mailboxId: "mb-one",
    },
    "acct-one",
    OWN,
    1,
  );
}

function sendCard(phase: string, refusal: string | null): PendingSend {
  return {
    card: { current: null },
    lane: "compose",
    phase,
    announcement: "The send state.",
    bodyLabel: "The letter's text.",
    controls: null,
    status: refusal === null ? null : <p className="refusal">{refusal}</p>,
  };
}

function stored(over: Partial<EngineMessage> = {}): EngineMessage {
  return {
    id: "m-stored",
    accountId: "acct-one",
    mailboxId: "mb-one",
    threadId: null,
    messageIdHeader: null,
    subject: "Fwd: Plans",
    from: { name: null, address: OWN },
    to: [RECIPIENT],
    cc: [],
    date: "2026-11-10T09:00:00.000Z",
    arrivedAt: "2026-11-10T09:00:00.000Z",
    folder: "Sent",
    snippet: "snippet of the letter",
    unread: false,
    lastReadAt: null,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: "2026-11-10T09:00:00.000Z",
    body: "The text of the stored letter.",
    local: true,
    ...over,
  } as EngineMessage;
}

function card(lang: "en" | "de", message: EngineMessage, pending?: PendingSend) {
  return (
    <TextProvider locale={lang} messages={WORDS[lang]} timeZone="Europe/Zurich">
      <PartsContext.Provider value={PARTS}>
        <Letter
          message={message}
          opened
          current
          unread={false}
          look="dot"
          reading={false}
          presented={false}
          onPerson={() => {}}
          pendingSend={pending}
        />
      </PartsContext.Provider>
    </TextProvider>
  );
}

describe("a failed forward does not say it went", () => {
  it.each(["de", "en"] as const)(
    "keeps the refusal and the recipient without the completed line on the failed card, in %s",
    (lang) => {
      render(card(lang, outgoingForward(), sendCard("failed", REFUSAL[lang])));
      expect(screen.queryByText(AUDIENCE[lang])).toBeNull();
      expect(screen.getByText(SAID_NOT[lang])).toBeTruthy();
      expect(screen.getAllByText(/Harbour Desk/).length).toBeGreaterThan(0);
    },
  );

  it("holds the audience line out through sending, offline and held, and shows it once when sent", async () => {
    const message = outgoingForward();
    const view = render(card("en", message, sendCard("sending", null)));
    expect(screen.queryByText(AUDIENCE.en)).toBeNull();
    view.rerender(card("en", message, sendCard("offline", null)));
    expect(screen.queryByText(AUDIENCE.en)).toBeNull();
    view.rerender(card("en", message, sendCard("held", null)));
    expect(screen.queryByText(AUDIENCE.en)).toBeNull();
    view.rerender(card("en", message, sendCard("sent", null)));
    await vi.waitFor(() => expect(screen.getAllByText(AUDIENCE.en)).toHaveLength(1));
  });

  it("keeps the audience of a stored forward", () => {
    render(card("en", stored()));
    expect(screen.getByText(AUDIENCE.en)).toBeTruthy();
  });

  it("gives the audience line to no reply", () => {
    render(card("en", stored({ subject: "Re: Plans" })));
    expect(screen.queryByText(AUDIENCE.en)).toBeNull();
  });

  it("gives the audience line to no received forward", () => {
    render(
      card(
        "en",
        stored({
          folder: "INBOX",
          local: false,
          from: { name: "Quay Office", address: "quay@sample.invalid" },
        }),
      ),
    );
    expect(screen.queryByText(AUDIENCE.en)).toBeNull();
  });
});
