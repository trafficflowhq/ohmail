import { fragmentAddress } from "@ohmail/app/host/browser";
import type { CalendarPort } from "@ohmail/app-logic/calendar";
import { calendarSetupPortOf } from "@ohmail/app-logic/calendar/setup";
import { NoticeCaller, noticeReadsOf } from "@ohmail/app-logic/notices/use-notices";
import { MemoryMirrorStore, noticeChoicesOf, type CalendarSetupTransport } from "@ohmail/client-engine";
import { openCalendarNotice } from "../../app/(product)/mailbox/web-notice-open";
import {
  browserNoticePage,
  noticeWordingOf,
  subscribeBrowserNoticeOpening,
  webNoticeEmitter,
} from "../../app/shell/notice-emitter";
import messages from "../../messages/en.json";

const event = {
  id: "garden-visit",
  title: "Garden visit",
  private: false,
  heldBack: false,
  start: { kind: "date", value: "20270112" },
  // As every stored record has them: without them it would read as an occurrence of a series.
  repeat: null,
  recurrenceId: "",
};
const mirror = new MemoryMirrorStore();
let invited = false;
const tab = document.body;
const calendar = {
  events: () => (invited ? [{ record: event }] : []),
} as unknown as CalendarPort;
const address = fragmentAddress(window);
const words = messages.frame.systemNotice as Record<string, string>;
const wording = noticeWordingOf((key, values) =>
  (words[key] ?? "").replace(/\{(\w+)\}/g, (match, name: string) => String(values?.[name] ?? match)),
);
const platform = webNoticeEmitter(
  browserNoticePage,
  () => wording,
  (notice) =>
    notice.kind === "cal_invitation"
      ? () => openCalendarNotice(address, calendar, notice.eventId, "UTC")
      : undefined,
);
const caller = new NoticeCaller(
  {
    ...platform,
    post(...args) {
      if (args[0].kind === "cal_invitation") tab.dataset.posts = String(Number(tab.dataset.posts ?? 0) + 1);
      const taken = platform.post(...args);
      if (args[0].kind === "cal_invitation") {
        void Promise.resolve(taken).then((shown) => {
          tab.dataset.shown = String(shown);
        });
      }
      return taken;
    },
  },
  noticeReadsOf(
    { read: () => mirror },
    { permission: () => Notification.permission },
    {
      atDevices: () => false,
      choices: () =>
        noticeChoicesOf({ master: true }, { cal_invitation: true, showTitles: true }, { ohcalPhone: false }),
      calendar: {
        liveScope: () => "account",
        changes: () => ({
          sample: {
            invitations: new Set(invited ? [event.id] : []),
            standing: new Map(
              invited ? [[event.id, { startMs: Date.UTC(2027, 0, 12), status: "confirmed" as const }]] : [],
            ),
            answers: new Map(),
            found: new Set(),
          },
          look: {
            event: (id) => (id === event.id && invited ? { noticed: event, allDay: true } : null),
            found: () => null,
            clock: () => ({ hour: 9, minute: 0, day: "tomorrow" }),
          },
        }),
        ahead: () => null,
        clock: () => null,
      },
    },
  ),
);

function settle() {
  caller.settle("account", mirror);
}

async function sync() {
  const snapshot: { invited: boolean; connection: { lastSyncedAt: string | null } } = await (
    await fetch("/sync")
  ).json();
  invited = snapshot.invited;
  tab.dataset.lastSynced = snapshot.connection.lastSyncedAt ?? "";
  settle();
  tab.dataset.invited = String(invited);
  tab.dataset.reads = String(Number(tab.dataset.reads ?? 0) + 1);
}

const transport = {
  checkCalendarConnection: async () => (await fetch("/check", { method: "POST" })).json(),
} as unknown as CalendarSetupTransport;
const { check } = calendarSetupPortOf(transport, sync, () => "unused", {
  hidden: () => document.visibilityState === "hidden",
  current: () => true,
});

if (check === "none") throw new Error("The calendar check is unavailable.");
subscribeBrowserNoticeOpening();
document.querySelector("button")!.onclick = () => {
  void check("provider").then(() => {
    tab.dataset.accepted = "true";
  });
};
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void sync();
});
void navigator.serviceWorker.register("/sw.js").then(() => {
  settle();
  tab.dataset.ready = "true";
});
