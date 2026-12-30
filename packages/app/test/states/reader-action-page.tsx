import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { PresentedMirrorContext } from "@ohmail/app-logic/reading";
import { portalRenderer } from "@ohmail/ui/portal-renderer";
import { Frame } from "../../src/frame/Frame.js";
import { browserClipboard } from "../../src/host/browser/index.js";
import { readerEntry } from "../../src/reader/index.js";
import { TextProvider } from "../../src/text/index.js";
import { WriteAbove } from "../../src/write/above.js";
import { writeEntry } from "../../src/write/entry.js";
import type { WriteBeside, WriteParts, Writing } from "../../src/write/ports.js";
import writeEn from "../../messages/write.en.json" with { type: "json" };
import { fakeMail, letter, READER_PLACE, WORDS } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";

const who = { name: "Robin", address: "robin@sample.invalid" };
const longAudience = new URLSearchParams(location.search).has("longAudience");
const message = letter("source", {
  ...(longAudience
    ? {
        folder: "Sent",
        subject: "Fwd: Plans",
        to: [{ name: "W".repeat(85), address: "recipient@sample.invalid" }],
      }
    : {}),
  from: who,
  sensitivity: {
    sensitive: true,
    category: "security_alert",
    no_ai: true,
    no_forward: true,
    no_kb: true,
    priority: false,
  },
});

function ForwardWriter({ children }: { children: ReactNode }) {
  const [forward, setForward] = useState<string | null>(null);
  const writing = {
    openForward: setForward,
    reply: forward === null ? null : { mode: "forward", messageId: forward },
    forwardAsk: forward === null ? null : message.sensitivity?.category,
    draftReply: { offered: false },
    replyBody: { text: "", html: "" },
    replySendState: () => ({ phase: "idle" }),
    closeReply: () => setForward(null),
    outgoing: () => null,
  } as Writing;
  return (
    <WriteAbove writing={writing} beside={{} as WriteBeside}>
      {children}
    </WriteAbove>
  );
}

document.documentElement.dataset.face = "paper";
document.documentElement.dataset.theme = "light";
const mail = fakeMail([message]);
const { host } = fakeHost({
  engine: mail.engine,
  service: "self",
  scope: "workshop",
  places: { ohbox: READER_PLACE },
  reader: readerEntry({
    body: ({ text }) => <p>{text}</p>,
    files: "none",
    pictures: "none",
    look: "none",
    sentCopy: "none",
    reply: writeEntry({} as WriteParts).reply,
    invitation: "none",
    copy: browserClipboard(window),
  }),
  window: fakeWindow(window.innerWidth < 600 ? "phone" : "desktop"),
  address: fakeAddress("#/ohbox/m/source"),
});
createRoot(document.getElementById("root")!).render(
  <TextProvider locale="en" messages={{ ...WORDS.en, ...writeEn }} timeZone="Europe/Zurich">
    <portalRenderer.Provider value={createPortal}>
      <ForwardWriter>
        <PresentedMirrorContext.Provider value={mail.engine.read()}>
          <Frame host={host} />
        </PresentedMirrorContext.Provider>
      </ForwardWriter>
    </portalRenderer.Provider>
  </TextProvider>,
);
