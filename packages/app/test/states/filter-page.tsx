/** A long list and a small queue on the same mail frame used by the phone and desktop. */
import { createRoot } from "react-dom/client";
import { Frame } from "../../src/frame/Frame.js";
import { NONE, type ConsentWire } from "../../src/host/index.js";
import { MailGround, mailPlaces, mailReader } from "../../src/mail/index.js";
import { letterBody } from "../../src/reader/body/index.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeMail, letter } from "../reader/support/fake-mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";
import { FRAME_WORDS } from "../support/frame-words.js";
import folders from "../../messages/folder.en.json" with { type: "json" };
import historyWords from "../../messages/history.en.json" with { type: "json" };
import trash from "../../messages/trash.en.json" with { type: "json" };
import news from "../../messages/news.en.json" with { type: "json" };
import receipts from "../../messages/receipts.en.json" with { type: "json" };
import reader from "../../messages/reader.en.json" with { type: "json" };
import shared from "../../messages/shared.en.json" with { type: "json" };
import deutsch from "../../messages/shared.de.json" with { type: "json" };
import piles from "../../messages/piles.de.json" with { type: "json" };

const query = new URLSearchParams(location.search);
const place = query.get("place");
const phone = innerWidth < 600;
const screened = place === "screened";
const later = place === "later";
const locale = later || screened ? "de" : "en";
const path =
  place === "folder"
    ? "folder/workshops"
    : place === "history"
      ? "history"
      : screened
        ? "screener/screened"
        : later
          ? "triage"
          : place === "news"
            ? "reads"
            : "receipts";
const folder =
  place === "folder"
    ? "Workshops"
    : later || place === "history"
      ? "INBOX"
      : place === "news"
        ? "ohmail/News"
        : "ohmail/Receipts";
const long = query.has("long");
const original = long ? 19 : 1;
const extra: Record<string, unknown> = {};
const letters = Array.from({ length: long ? 85 : 5 }, (_, i) => {
  const date = new Date(Date.UTC(2026, 10, 28, 12, -i * 5)).toISOString();
  const id = "note" + i;
  const from = letter(id).from;
  const subject = i === 0 || i === (long ? 42 : 3) ? "Glaze " + i : "Workshop " + i;
  if (screened)
    extra["screener_sender:" + id] = {
      id,
      segment: "screened_out",
      from,
      initial: "W",
      time: "10:30",
      scope: "sender",
      derived: true,
      ai: null,
      held: [{ id: "held" + i, subject, time: "10:30", body: "", snippet: subject }],
    };
  else
    extra["rule:" + id] = {
      id,
      kind: "sender",
      match: from.address,
      destination: folder,
      priority: 0,
      provenance: "manual",
      enabled: true,
      stats: { hits: 0, lastHitAt: null, demotions: 0 },
      createdAt: date,
      updatedAt: date,
    };
  return letter(id, {
    date,
    arrivedAt: date,
    subject,
    folder,
    unread: i === 0,
    body: "Bring the new colour samples and sketches to the workshop on Friday.",
    ...(later
      ? { triage: { messageId: id, state: "reply_later", setAt: date, updatedAt: date, bubbleUpAt: null } }
      : {}),
  });
});
if (place === "folder")
  extra["folder:workshops"] = {
    id: "workshops",
    name: folder,
    mailboxId: letters[0]!.mailboxId,
    mailbox: letters[0]!.from.address,
  };
const mail = fakeMail(screened ? [] : letters, [], {}, extra);
const device = fakeWindow(phone ? "phone" : "desktop");
device.resize(innerWidth, innerHeight);
const address = fakeAddress("#/" + path + (phone || screened ? "" : "/m/note" + original));
const { host } = fakeHost({
  engine: Object.assign(mail.engine, { hydrateBodies: async () => {}, storePagesAvailable: () => false }),
  service: "self",
  scope: "acct-1",
  places: mailPlaces(),
  ...(place === "folder"
    ? {
        wires: {
          consent: {
            state: async () => ({
              foldersEnabledAt: letters[0]!.date,
              seedConfirmedAt: letters[0]!.date,
              dormancyDays: 30,
              blockRemoteImagesAt: null,
              loadTrackingPixelsAt: null,
            }),
          } as unknown as ConsentWire,
        },
      }
    : {}),
  above: MailGround,
  reader: mailReader({ body: letterBody, look: NONE }),
  window: device,
  address,
});
const messages =
  locale === "de"
    ? { ...FRAME_WORDS.de, ...deutsch, ...piles }
    : {
        ...FRAME_WORDS.en,
        ...shared,
        ...news,
        ...receipts,
        ...reader,
        ...folders,
        ...historyWords,
        ...trash,
      };
createRoot(document.getElementById("root")!).render(
  <TextProvider locale={locale} messages={messages} timeZone="Europe/Zurich">
    <Frame host={host} />
  </TextProvider>,
);
