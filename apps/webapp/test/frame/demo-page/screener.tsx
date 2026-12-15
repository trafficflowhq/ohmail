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

const adapter = new Mailbox({ fixtures });
const engine = new OhmailEngine({ adapter, storePolicy: { mode: "full" } });
const parts = browserMailParts({ ...NO_PANE_PARTS, general: WebGeneralPane });
function Frame() {
  const frame = useBrowserMail(NONE, parts);
  const host = useMemo(
    () => demoHost(engine, frame, { service: "managed", sendCeiling: "strict" }, NONE),
    [frame],
  );
  return <MailFrame host={host} />;
}

void adapter.reopen().then(() => engine.start()).then(() => {
  document.documentElement.lang = locale;
  createRoot(document.getElementById("app")!).render(
    <Providers>
      <LocaleShell initialLocale={locale} initialMessages={locale === "de" ? de : en}>
        <EngineContext.Provider value={{ engine, demo: true, serverDemo: true, sync: SYNC_SETTLED }}>
          <Frame />
        </EngineContext.Provider>
      </LocaleShell>
    </Providers>,
  );
});
