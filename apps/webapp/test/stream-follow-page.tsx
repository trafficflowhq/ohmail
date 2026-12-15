import { createRoot } from "react-dom/client";
import { Frame } from "../../../packages/app/src/frame/index.js";
import { MailGround, mailPlaces, mailReader } from "../../../packages/app/src/mail/index.js";
import { TextProvider, type Messages } from "../../../packages/app/src/text/index.js";
import newsEn from "../../../packages/app/messages/news.en.json";
import receiptsEn from "../../../packages/app/messages/receipts.en.json";
import writeEn from "../../../packages/app/messages/write.en.json";
import { bodyDouble, fakeMail, letter, WORDS } from "../../../packages/app/test/reader/support/mail.js";
import { fakeHost } from "../../../packages/app/test/support/fake-host.js";
import { fakeAddress, fakeAppearance, fakeWindow } from "../../../packages/app/test/support/fake-window.js";

/* A News pile long enough to read through: every letter folded, each with its own subject. */
const receipts = new URLSearchParams(location.search).has("receipts");
const words = "The kiln ran through the night and the second batch came out cleaner than the first. ".repeat(14);
const letters = Array.from({ length: 24 }, (_, i) =>
  letter(`news-${i}`, {
    folder: receipts ? "ohmail/Receipts" : "ohmail/News",
    subject: `Issue ${i}`,
    snippet: words,
    unread: false,
    date: new Date(Date.UTC(2026, 10, 20, 9, 59 - i)).toISOString(),
  }),
);
const { engine } = fakeMail(letters);
const { host } = fakeHost({
  engine,
  service: "self",
  scope: "acct-1",
  address: fakeAddress(receipts ? "#/receipts" : "#/reads"),
  window: fakeWindow("desktop"),
  appearance: fakeAppearance({ face: "paper", scheme: "dark" }),
  above: MailGround,
  places: mailPlaces(),
  reader: mailReader({ body: bodyDouble().body, look: "none" }),
});
document.documentElement.dataset.face = "paper";
document.documentElement.dataset.theme = "dark";

createRoot(document.getElementById("root")!).render(
  <TextProvider locale="en" messages={{ ...WORDS.en, ...newsEn, ...receiptsEn, ...writeEn } as Messages} timeZone="UTC">
    <Frame host={host} />
  </TextProvider>,
);
