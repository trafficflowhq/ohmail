import { useMemo } from "react";
import { createRoot } from "react-dom/client";
import { NONE } from "@ohmail/app/host";
import { NO_PANE_PARTS } from "@ohmail/app/mail";
import { EngineContext } from "@ohmail/app-logic/engine/context";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import { OhmailEngine, type SyncParams } from "@ohmail/client-engine";
import { getFixtures } from "@ohmail/testing";
import { FixturesAdapter } from "@ohmail/testing/adapter";
import { demoHost } from "../../../app/(product)/demo/host";
import { WebGeneralPane } from "../../../app/(product)/mailbox/WebGeneralPane";
import { Providers } from "../../../app/(product)/providers";
import { LocaleShell } from "../../../app/(product)/LocaleShell";
import { browserMailParts, MailFrame, useBrowserMail } from "../../../app/shell/browser-mail";
import en from "../../../messages/en.json";
import "../../../app/app.css";
import "../../../app/zero-layout.css";

const fixtures = getFixtures();
const original = fixtures.ohbox.find(({ id }) => id === "giulia")!;
const subject = original.subject + " — delivery and installation at the new ceramics workshop".repeat(5);
const copies = Array.from({ length: 24 }, (_, index) => ({
  ...original,
  id: `giulia-long-${index}`,
  subject,
  unread: false,
}));
const thread = new Set([original.id, ...copies.map(({ id }) => id)]);

class LongConversationAdapter extends FixturesAdapter {
  override async sync(params: SyncParams) {
    const result = await super.sync(params);
    result.changes.creates = result.changes.creates.map((change) =>
      change.type === "message" && thread.has(change.id)
        ? { ...change, entity: { ...(change.entity as object), threadId: "long-glaze-thread" } }
        : change,
    );
    return result;
  }
}

const adapter = new LongConversationAdapter({
  fixtures: {
    ...fixtures,
    ohbox: [
      ...fixtures.ohbox.map((message) =>
        message === original
          ? { ...message, subject, attachment: { filename: "Delivery details.pdf", size: "1 MB" } }
          : message,
      ),
      ...copies,
    ],
  },
});
const engine = new OhmailEngine({ adapter, storePolicy: { mode: "full" } });
const parts = browserMailParts({ ...NO_PANE_PARTS, general: WebGeneralPane });
const mailboxFacts = async () =>
  fixtures.mailboxes.map(({ id, address, name }, index) => ({
    id,
    address,
    displayName: index === 0 ? "Ceramics workshop orders and deliveries" : name,
    status: "connected",
  }));

function Frame() {
  const frame = useBrowserMail(NONE, parts);
  const host = useMemo(() => {
    const demo = demoHost(engine, frame, { service: "managed", sendCeiling: "strict" }, NONE);
    return { ...demo, reads: { ...demo.reads, mailboxes: mailboxFacts } };
  }, [frame]);
  return <MailFrame host={host} />;
}

void engine.start().then(() => {
  document.documentElement.lang = "en";
  createRoot(document.getElementById("app")!).render(
    <Providers>
      <LocaleShell initialLocale="en" initialMessages={en}>
        <EngineContext.Provider value={{ engine, demo: true, serverDemo: true, sync: SYNC_SETTLED }}>
          <Frame />
        </EngineContext.Provider>
      </LocaleShell>
    </Providers>,
  );
});
