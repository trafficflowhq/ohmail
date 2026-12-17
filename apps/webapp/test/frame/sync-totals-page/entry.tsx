import { createRoot } from "react-dom/client";
import { EngineContext } from "@ohmail/app-logic/engine";
import { MailStateContext, useMailStateBinding, type MailboxFacts } from "@ohmail/app-logic/mail-state";
import { PullContext, usePullNewMail } from "@ohmail/app-logic/session/pull-new-mail";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import { TextProvider } from "@ohmail/app/text";
import { HttpAdapter, OhmailEngine } from "@ohmail/client-engine";
import "@ohmail/tokens/design.css";
import "@ohmail/tokens/design/motion.css";
import "../../../../../packages/ui/src/base.css";
import frameDe from "../../../../../packages/app/messages/frame.de.json";
import frameEn from "../../../../../packages/app/messages/frame.en.json";
import mailboxDe from "../../../../../packages/app/messages/mailboxes.de.json";
import mailboxEn from "../../../../../packages/app/messages/mailboxes.en.json";
import { FrameContext, type FrameInner } from "../../../../../packages/app/src/frame/commands.js";
import { createFeed } from "../../../../../packages/app/src/frame/feeds.js";
import { MailRailFoot } from "../../../../../packages/app/src/frame/MailRailMenu.js";

const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "/api" }) });
const locale = document.documentElement.lang === "de" ? "de" : "en";
const created = new Date(Date.now() - 3_600_000).toISOString();

const box = (i: number, messageCount: number, hostedMessageCount?: number): MailboxFacts => ({
  id: String(i),
  displayName: "Box " + i,
  address: String(i),
  status: "connected",
  errorCode: null,
  disabledReason: null,
  syncBlockedReason: null,
  syncBlockedSince: null,
  createdAt: created,
  lastSyncAt: null,
  initialImportCompletedAt: null,
  messageCount,
  ...(hostedMessageCount === undefined ? {} : { hostedMessageCount }),
});

const rows: MailboxFacts[] = [box(1, 12000, 30000), box(2, 24000, 48000)];
let failing = false;
let refresh = () => undefined as unknown;
Object.assign(window, {
  syncTotals: {
    // Adding a mailbox refreshes the mail state, as the Mailboxes pane does.
    add: () => {
      rows.push(box(3, 7));
      void refresh();
    },
    fail: (on: boolean) => {
      failing = on;
    },
  },
});

const probe = async () => rows.map((row) => ({ ...row }));
const frame = {
  api: {
    plan: { device: "desktop" },
    host: {
      engine,
      wires: {
        mailboxes: {
          list: async () => (failing ? { ok: false, error: { kind: "network" } } : { ok: true, value: await probe() }),
        },
      },
    },
  },
  foot: createFeed(null),
} as unknown as FrameInner;

function Activity() {
  const mail = useMailStateBinding({ scope: "account", probe, mirrored: 0 });
  refresh = mail.refresh;
  const pull = usePullNewMail(probe);
  Object.assign(window, { checkMail: (mode: string) => {
    for (const row of rows) row.lastSyncAt = new Date(Date.now() + 1000).toISOString();
    if (mode === "slow") rows[1]!.lastSyncAt = null;
    if (mode === "failed") rows[1]!.unreachableSince = created;
    pull.pull();
  } });
  return (
    <FrameContext.Provider value={frame}>
      <MailStateContext.Provider value={mail}>
        <PullContext.Provider value={pull}>
          <MailRailFoot
            fed={{ account: null, pull: { label: "", busy: false, syncing: false, onPress: () => undefined } }}
            notice={null}
          />
        </PullContext.Provider>
      </MailStateContext.Provider>
    </FrameContext.Provider>
  );
}

createRoot(document.getElementById("app")!).render(
  <EngineContext.Provider value={{ engine, demo: false, serverDemo: false, sync: SYNC_SETTLED }}>
    <TextProvider
      locale={locale}
      messages={locale === "en" ? { ...frameEn, ...mailboxEn } : { ...frameDe, ...mailboxDe }}
      timeZone="UTC"
    >
      <Activity />
    </TextProvider>
  </EngineContext.Provider>,
);
