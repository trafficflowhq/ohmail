import type { EngineMutation } from "@ohmail/wire";
import { useMemo } from "react";
import { createRoot } from "react-dom/client";
import { NONE } from "@ohmail/app/host";
import { NO_PANE_PARTS } from "@ohmail/app/mail";
import { EngineContext } from "@ohmail/app-logic/engine/context";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import { OhmailEngine } from "@ohmail/client-engine";
import { getFixtures } from "@ohmail/testing";
import { FixturesAdapter } from "@ohmail/testing/adapter";
import { demoHost } from "../../../app/(product)/demo/host";
import { WebGeneralPane } from "../../../app/(product)/mailbox/WebGeneralPane";
import { Providers } from "../../../app/(product)/providers";
import { LocaleShell } from "../../../app/(product)/LocaleShell";
import { browserMailParts, MailFrame, useBrowserMail } from "../../../app/shell/browser-mail";
import de from "../../../messages/de.json";
import en from "../../../messages/en.json";
import "../../../app/app.css";
import "../../../app/zero-layout.css";

const fixtures = getFixtures();
const params = new URLSearchParams(location.search);
const locale = params.has("de") ? "de" : "en";
if (params.has("hold")) {
  Object.assign(fixtures.screener.waiting[1]!.ai, {
    dest: "screener", confidence: 0, rationale: "", modelSpam: params.has("suspect"),
  });
}

// Reopen the same fixture mailbox after navigation by replaying only confirmed writes.
class Mailbox extends FixturesAdapter {
  async reopen() {
    const writes: EngineMutation[] = JSON.parse(sessionStorage.getItem("filed") ?? "[]");
    for (const write of writes) await super.mutate(write, { idempotencyKey: crypto.randomUUID() });
  }

  override async mutate(write: EngineMutation, options: { idempotencyKey: string }) {
    const result = await super.mutate(write, options);
    const writes: EngineMutation[] = JSON.parse(sessionStorage.getItem("filed") ?? "[]");
    writes.push(write);
    sessionStorage.setItem("filed", JSON.stringify(writes));
    return result;
  }
}

const letter = params.get("letter");
const sender = fixtures.screener.waiting[0]!;
if (params.has("longSubject")) {
  sender.held.at(-1)!.subject = locale === "de"
    ? "Termin für den nächsten gemeinsamen Ausflug in die Berge"
    : "Plans for the next group trip to the mountains";
}
const adapter = new Mailbox({ fixtures: letter ? {
  ...fixtures, screener: { ...fixtures.screener, waiting: [] },
} : fixtures });
if (letter) {
  // The queue can list a sender whose message falls outside the local window.
  const id = "stored-letter";
  const subject = "Notes from the meeting";
  const snippet = "Here are the notes from the meet";
  const receivedAt = new Date().toISOString();
  const paragraphs = [...Array.from({ length: 80 }, (_, i) => "Discussion point " + i), "End of the minutes."];
  let refused = false;
  Object.assign(adapter, {
    screenerWaiting: async () => ({
      items: [{ messageId: id, ...sender.from, receivedAt, subject, snippet }],
      total: 1, nextCursor: null, inFlight: [],
    }),
    fetchBody: async (messageId: string) => {
      if (messageId !== id) return null;
      if (letter === "retry" && !refused) {
        refused = true;
        throw new Error("Offline");
      }
      return {
        ...(letter === "emptied" ? { withheld: "storage_cap" } : {}),
        text: letter === "emptied" ? "" : paragraphs.join("\n\n"),
        html: letter === "designed"
          ? '<table width="100%"><tr><td><table width="600"><tr><td>' +
            paragraphs.map(line => "<p>" + line + "</p>").join("") +
            "</td></tr></table></td></tr></table>"
          : null,
        loadedRemoteContent: false, unsubscribe: "no_header", unsubscribeUrl: null,
      };
    },
    listAttachments: async (messageId: string) => messageId !== id ? [] : [{
      messageId: id, id: "agenda", filename: "agenda.pdf", contentType: "application/pdf",
      sizeBytes: 1200, inline: false, contentId: null,
    }],
  });
}
const engine = new OhmailEngine({ adapter, storePolicy: { mode: "full" } });
const parts = browserMailParts({ ...NO_PANE_PARTS, general: WebGeneralPane });
function Frame() {
  const frame = useBrowserMail(NONE, parts);
  const host = useMemo(
    () => {
      const host = demoHost(engine, frame, { service: "managed", sendCeiling: "strict" }, NONE);
      if (letter !== "emptied") return host;
      const liveBody = async () => ({ kind: "loaded" as const, text: "The complete minutes.", html: null });
      return { ...host, wires: { ...host.wires, liveBody } };
    },
    [frame],
  );
  return <MailFrame host={host} />;
}

void adapter.reopen().then(() => engine.start()).then(() => {
  document.documentElement.lang = locale;
  createRoot(document.getElementById("app")!).render(
    <Providers>
      <LocaleShell initialLocale={locale} initialMessages={locale === "de" ? de : en}>
        <EngineContext.Provider value={{ engine, demo: !letter, serverDemo: !letter, sync: SYNC_SETTLED }}>
          <Frame />
        </EngineContext.Provider>
      </LocaleShell>
    </Providers>,
  );
});
