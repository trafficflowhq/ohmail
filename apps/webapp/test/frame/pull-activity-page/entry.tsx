import { createRoot } from "react-dom/client";
import { EngineContext } from "@ohmail/app-logic/engine";
import { PullContext, usePullNewMail, usePullSyncActivity } from "@ohmail/app-logic/session/pull-new-mail";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import { TextProvider, useText } from "@ohmail/app/text";
import { HttpAdapter, OhmailEngine } from "@ohmail/client-engine";
import "@ohmail/tokens/design.css";
import "@ohmail/tokens/design/motion.css";
import "../../../../../packages/ui/src/base.css";
import frameDe from "../../../../../packages/app/messages/frame.de.json";
import frameEn from "../../../../../packages/app/messages/frame.en.json";
import { MailRailFoot } from "../../../../../packages/app/src/frame/MailRailMenu.js";
import { MailStateContext, useMailStateBinding, type MailboxFacts } from "@ohmail/app-logic/mail-state";
import { FrameContext, type FrameInner } from "../../../../../packages/app/src/frame/commands.js";

const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "/api" }) });

const mode = location.search.slice(1);
const locale = document.documentElement.lang === "de" ? "de" : "en";
const checked = new Date().toISOString();
const rows: MailboxFacts[] = [
  {
    id: "work",
    displayName: "Work",
    address: "work",
    status: "connected",
    errorCode: null,
    disabledReason: null,
    syncBlockedReason: null,
    syncBlockedSince: null,
    createdAt: checked,
    lastSyncAt: checked,
    initialImportCompletedAt: checked,
    fetching: { behind: false, since: checked },
  },
];
if (mode === "loading")
  Object.assign(rows[0]!, {
    lastSyncAt: null,
    initialImportCompletedAt: null,
    messageCount: 12400,
    hostedMessageCount: 31000,
  });
if (mode === "slow") {
  rows.push({ ...rows[0]!, id: "home", displayName: "Home", lastSyncAt: null });
  Object.assign(rows[0]!, { lastSyncAt: null, inboxCheckedAt: checked });
}
if (mode === "failed") Object.assign(rows[0]!, { status: "error", errorCode: "auth" });
if (mode === "offline") Object.assign(rows[0]!, { unreachableSince: checked });
const probe = async () => rows;
const frame = {
  api: {
    plan: { device: "desktop" },
    commands: {
      go: (route: { sub: string; words: { mailbox: string } }) => {
        document.title = route.sub + "/" + route.words.mailbox;
      },
    },
    host: { engine, wires: { mailboxes: { list: async () => ({ ok: true, value: rows }) } } },
  },
} as unknown as FrameInner;

function Activity() {
  const mail = useMailStateBinding({ scope: "account", probe, mirrored: 0 });
  const pull = usePullNewMail(probe);
  if (!mode) return <Foot pull={pull} />;
  return (
    <FrameContext.Provider value={frame}>
      <MailStateContext.Provider value={mail}>
        <PullContext.Provider value={pull}>
          <Foot pull={pull} />
        </PullContext.Provider>
      </MailStateContext.Provider>
    </FrameContext.Provider>
  );
}

function Foot({ pull }: { pull: ReturnType<typeof usePullNewMail> }) {
  const t = useText("sync");
  const syncing = usePullSyncActivity(pull.available);
  return (
    <MailRailFoot
      fed={{
        account: null,
        pull: { label: t("pull"), busy: pull.pulling, syncing, onPress: pull.pull },
      }}
      notice={null}
    />
  );
}

window.addEventListener("sync-mail", () => void engine.syncOnce().catch(() => undefined));

createRoot(document.getElementById("app")!).render(
  <EngineContext.Provider value={{ engine, demo: false, serverDemo: false, sync: SYNC_SETTLED }}>
    <TextProvider locale={locale} messages={locale === "en" ? frameEn : frameDe} timeZone="UTC">
      <Activity />
    </TextProvider>
  </EngineContext.Provider>,
);
