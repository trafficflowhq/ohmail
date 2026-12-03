/** @vitest-environment jsdom */
/**
 * THE LETTERS THAT ASK BEFORE THEY GO: a send left inside its undo window too long ago to go by itself is said in the
 * notice slot, calm, and "Show it" opens the letters in the kit's dialog, one row a letter: to whom and what it was,
 * when Send was pressed and that nothing was sent, and its three answers, Send, Edit and Discard. In English and in
 * German, each a whole sentence.
 */
import type { EngineMutation } from "@ohmail/wire";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WaitingSend } from "@ohmail/client-engine";
import { AskingSendsOf, askingNotice, type AskingSendsProps } from "../../src/mail/ground/AskingSends.js";
import { TextProvider, useText, type Messages } from "../../src/text/index.js";
import writeDe from "../../messages/write.de.json" with { type: "json" };
import writeEn from "../../messages/write.en.json" with { type: "json" };

const WORDS = { en: writeEn as unknown as Messages, de: writeDe as unknown as Messages };
const PRESSED = Date.parse("2026-12-01T13:02:00.000Z");
const letter = (id: string, over: Record<string, unknown> = {}): WaitingSend =>
  ({
    id,
    key: `key-${id}`,
    draftId: `draft-${id}`,
    paintId: null,
    wire: false,
    at: PRESSED,
    asks: true,
    mutation: {
      kind: "mail_send",
      inReplyTo: "m-1",
      subject: "Re: Glaze delivery",
      to: [{ name: "Giulia Conti", address: "giulia@fake.test" }],
      body: "Thursday before noon is good.",
      ...over,
    } as unknown as EngineMutation,
  }) as WaitingSend;

const pressed: string[] = [];
function list(over: Partial<AskingSendsProps>, locale: "en" | "de" = "en") {
  const props: AskingSendsProps = {
    open: true,
    onClose: () => pressed.push("close"),
    sends: [letter("a")],
    when: (at) =>
      new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Europe/Zurich",
      }).format(new Date(at)),
    onSend: (send) => pressed.push(`send:${send.key}`),
    onEdit: (send) => pressed.push(`edit:${send.key}`),
    onDiscard: (send) => pressed.push(`discard:${send.key}`),
    ...over,
  };
  render(
    <TextProvider locale={locale} messages={WORDS[locale]} timeZone="Europe/Zurich">
      <AskingSendsOf {...props} />
    </TextProvider>,
  );
}
const rows = () => screen.queryAllByRole("listitem");
const answers = (row: HTMLElement) =>
  within(row)
    .queryAllByRole("button")
    .map((b) => b.textContent);

/** The notice as the ground's feed hands it, in the reader's language. */
function noticeIn(locale: "en" | "de", count: number) {
  let said: ReturnType<typeof askingNotice> = null;
  const Probe = () => {
    const t = useText("write") as (key: string, values?: Record<string, string | number>) => string;
    said = askingNotice(t, count, () => pressed.push("show"));
    return null;
  };
  render(
    <TextProvider locale={locale} messages={WORDS[locale]} timeZone="Europe/Zurich">
      <Probe />
    </TextProvider>,
  );
  return said as ReturnType<typeof askingNotice>;
}

beforeEach(() => {
  pressed.length = 0;
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("the notice of a letter that asks", () => {
  it("says nothing while no letter asks", () => {
    expect(noticeIn("en", 0)).toBeNull();
  });

  it("is calm, says that a message was not sent and why, and its one answer shows the letter", () => {
    const one = noticeIn("en", 1)!;
    expect(one.kind).toBe("notSent");
    expect(one.hot).toBeUndefined();
    expect(one.title).toBe("A message was not sent");
    expect(one.line).toBe("It did not leave when you pressed Send, and it has waited since.");
    expect(one.acts?.map((act) => act.label)).toEqual(["Show it"]);
    one.acts![0]!.onPress();
    expect(pressed).toEqual(["show"]);
    const three = noticeIn("en", 3)!;
    expect(three.title).toBe("3 messages were not sent");
    expect(three.line).toBe("They did not leave when you pressed Send, and they have waited since.");
    expect(three.acts?.map((act) => act.label)).toEqual(["Show them"]);
  });

  it("says it in German, each a whole sentence", () => {
    const one = noticeIn("de", 1)!;
    expect(one.title).toBe("Eine Nachricht wurde nicht gesendet");
    expect(one.line).toBe("Sie ist nach deinem Klick auf Senden nicht rausgegangen und wartet seitdem.");
    expect(one.acts?.map((act) => act.label)).toEqual(["Anzeigen"]);
    const two = noticeIn("de", 2)!;
    expect(two.title).toBe("2 Nachrichten wurden nicht gesendet");
    expect(two.line).toBe("Sie sind nach deinem Klick auf Senden nicht rausgegangen und warten seitdem.");
    expect(two.acts?.map((act) => act.label)).toEqual(["Alle anzeigen"]);
  });
});

describe("the list of the letters that ask", () => {
  it("names each letter, when Send was pressed and that nothing was sent, with Send, Edit and Discard", () => {
    list({
      sends: [letter("a"), letter("b", { subject: "", to: [{ name: null, address: "pia@fake.test" }] })],
    });
    expect(screen.getByRole("dialog").textContent).toContain("2 messages were not sent");
    const [first, second] = rows();
    expect(first!.textContent).toContain("Your message");
    expect(first!.textContent).toContain("To Giulia Conti: Re: Glaze delivery");
    expect(first!.textContent).toContain(
      "You pressed Send on Dec 1, 2026, 2:02 PM. It never left this device, so nothing was sent.",
    );
    expect(second!.textContent).toContain("To pia@fake.test");
    for (const row of rows()) expect(answers(row)).toEqual(["Send", "Edit", "Discard"]);
  });

  it("each answer is that letter's own: Send and Discard keep the list, Edit leaves it for the letter's editor", () => {
    list({ sends: [letter("a"), letter("b")] });
    const second = rows()[1]!;
    fireEvent.click(within(second).getByRole("button", { name: "Send" }));
    fireEvent.click(within(second).getByRole("button", { name: "Discard" }));
    expect(pressed).toEqual(["send:key-b", "discard:key-b"]);
    fireEvent.click(within(rows()[0]!).getByRole("button", { name: "Edit" }));
    expect(pressed.slice(2)).toEqual(["close", "edit:key-a"]);
  });

  it("is not drawn once no letter asks any more", () => {
    list({ sends: [] });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says it in German", () => {
    list({}, "de");
    expect(screen.getByRole("dialog").textContent).toContain("Eine Nachricht wurde nicht gesendet");
    const row = rows()[0]!;
    expect(row.textContent).toContain("Deine Nachricht");
    expect(row.textContent).toContain("An Giulia Conti: Re: Glaze delivery");
    expect(row.textContent).toContain(
      "Du hast am 01.12.2026, 14:02 auf Senden geklickt. Sie hat dieses Gerät nie verlassen, es wurde also nichts gesendet.",
    );
    expect(answers(row)).toEqual(["Senden", "Bearbeiten", "Verwerfen"]);
    expect(screen.getByRole("button", { name: "Nicht jetzt" })).toBeTruthy();
  });
});
