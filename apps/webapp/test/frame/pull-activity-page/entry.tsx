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

import { createFeed } from "../../../../../packages/app/src/frame/feeds.js";
import { ListHead } from "@ohmail/ui/mail";
import { PhoneActivity } from "../../../../../packages/app/src/frame/SyncActivity.js";
import mailboxEn from "../../../../../packages/app/messages/mailboxes.en.json";
import mailboxDe from "../../../../../packages/app/messages/mailboxes.de.json";

const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "/api" }) });

const mode = location.search.slice(1);
const phone = innerWidth < 600;
const locale = document.documentElement.lang === "de" ? "de" : "en";
const checked = new Date(Date.now() + (mode === "skew" ? 3000 : 0)).toISOString();
const rows: MailboxFacts[] = [
  {
    id: "work",
    displayName: "Work",
    address: ["work", "mail.example"].join("@"),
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
if (["steady", "skew", "auth", "server", "behind", "disconnected"].includes(mode)) {
  const first = rows[0]!;
  rows.length = 0;
  for (let i = 0; i < 8; i++) {
    const local = i === 3 ? "projects-and-international-cooperations" : "box" + i;
    rows.push({ ...first, id: String(i), displayName: "Box " + i, address: [local, "mail.example"].join("@") });
  }
}
if (mode === "auth") Object.assign(rows[6]!, { status: "error", errorCode: "auth" });
if (mode === "server") Object.assign(rows[6]!, { status: "error", errorCode: "timeout" });
if (mode === "behind") {
  for (const row of rows) row.fetching = { behind: true, since: checked };
  rows[2]!.hostedLastSyncAt = null;
}
if (mode === "loading")
  Object.assign(rows[0]!, {
    lastSyncAt: null,
    initialImportCompletedAt: null,
    messageCount: 12400,
    hostedMessageCount: 31000,
  });
if (mode === "download" || mode === "unknown" || mode === "confirmed") {
  rows.push({ ...rows[0]!, id: "home", address: ["home", "mail.example"].join("@") });
  rows.push({ ...rows[0]!, id: "old", address: ["old", "mail.example"].join("@"), lastSyncAt: new Date(Date.now() - 120000).toISOString() });
  Object.assign(rows[0]!, {
    lastSyncAt: null, initialImportCompletedAt: null, messageCount: 138,
    hostedMessageCount: mode === "unknown" ? undefined : 326,
  });
}
if (mode === "slow") {
  rows.push({ ...rows[0]!, id: "home", displayName: "Home", lastSyncAt: null });
  Object.assign(rows[0]!, { lastSyncAt: null, inboxCheckedAt: checked });
}
if (mode === "failed") Object.assign(rows[0]!, { status: "error", errorCode: "auth" });
if (mode === "offline") Object.assign(rows[0]!, { unreachableSince: checked });
if (mode === "late") {
  rows[0]!.lastSyncAt = new Date(Date.now() - 600_000).toISOString();
  rows.push({ ...rows[0]!, id: "home" });
  window.addEventListener("finish-checks", () => {
    for (const row of rows) row.inboxCheckedAt = new Date().toISOString();
  });
}
if (mode === "manual") {
  for (const id of ["home", "away", "retry"]) rows.push({ ...rows[0]!, id, lastSyncAt: null });
}
if (mode === "manual") rows[2]!.displayName = "International correspondence and archived business projects";
let reads = 0;
const probe = async (opts?: { pull?: boolean }) => {
  if (mode !== "manual" || !opts?.pull) return rows;
  reads++;
  return rows.map((row) => {
    if (row.id === "home" && reads === 1) return row;
    if (row.id === "away" || row.id === "retry")
      return { ...row, status: "error" as const, errorCode: row.id === "away" ? "auth" : "timeout", failedAt: new Date().toISOString() };
    return { ...row, inboxCheckedAt: new Date().toISOString() };
  });
};
const frame = {
  api: {
    plan: { device: phone ? "phone" : "desktop" },
    commands: {
      go: (route: { place: string; sub: string; words?: { mailbox?: string } }) => {
        document.title = route.words?.mailbox ? route.sub + "/" + route.words.mailbox : route.place + "/" + route.sub;
      },
    },
    host: { engine, wires: { mailboxes: { list: async () => ({ ok: true, value: rows }) } } },
  },
  foot: createFeed(null),
} as unknown as FrameInner;

function Activity() {
  const mail = useMailStateBinding({ scope: "account", probe, mirrored: 0 });
  const binding = usePullNewMail(probe);
  const pull = mode === "checking" ? {...binding, pulling:true} : mode === "done" ? {...binding,result:{key:"pullCurrent"}} : binding;
  if (mode === "confirmed") {
    pull.checks = new Map([["work", {since:Date.parse(checked), answer:{...rows[0]!, inboxCheckedAt:checked}}]]);
  }
  if (!mode) return <Foot pull={pull} />;
  return (
    <FrameContext.Provider value={frame}>
      <MailStateContext.Provider value={mail}>
        <PullContext.Provider value={pull}>
          {phone ? <ListHead title="Ohbox" below={<PhoneActivity />} search={<input type="search" />} /> : <Foot pull={pull} />}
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
    <TextProvider locale={locale} messages={locale === "en" ? { ...frameEn, ...mailboxEn } : { ...frameDe, ...mailboxDe }} timeZone="UTC">
      <Activity />
    </TextProvider>
  </EngineContext.Provider>,
);
