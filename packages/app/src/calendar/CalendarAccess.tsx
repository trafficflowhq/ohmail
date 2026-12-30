import { viewOnlyOf } from "@ohmail/app-logic/calendar";
import { faultToShow } from "@ohmail/app-logic/calendar/setup";
import { RefusalLine } from "@ohmail/ui/base";
import { useFrame } from "../frame/commands.js";
import { fragmentOf } from "../frame/route.js";
import { useText } from "../text/index.js";
import { connectionName } from "./connection-notice.js";
import { draftCalendars } from "./event-draft.js";
import type { Props } from "./NewEvent.js";

export function creationChoices({ calendars, connections }: Props) {
  const visible = draftCalendars(calendars, connections);
  return visible.length ? visible : calendars.filter((c) => !viewOnlyOf(c, connections.get(c.connectionId)));
}

export function CalendarAccess({ calendars, connections }: Pick<Props, "calendars" | "connections">) {
  const t = useText("calendar");
  const ts = useText("calsettings");
  const { commands } = useFrame();
  // An account that waits for a sign-in takes no events either, and nobody else can grant that.
  const signedOut = [...connections.values()].find((connection) => {
    if (connection.status !== "reconnect" || connection.provider === "ics") return false;
    const own = calendars.filter((c) => c.connectionId === connection.id);
    return !own.length || own.some((c) => (c.access === "owner" || c.access === "writer") && !c.subscribed);
  });
  const words: { account?: string } = signedOut ? { account: signedOut.id } : {};
  const accounts = { place: "calsettings", sub: "calaccounts", open: null, stage: null, words } as const;
  const loading = [...connections.values()].some(
    (connection) =>
      connection.status === "active" &&
      connection.lastSyncedAt === null &&
      faultToShow(connection.errorCode) === null &&
      !calendars.some((c) => c.connectionId === connection.id),
  );
  // The calendars of an account that was removed stay on screen a moment; nobody has to be asked about those.
  const shared = calendars.some(
    (c) => (connections.get(c.connectionId)?.status ?? "removing") !== "removing",
  );
  if (loading) return <RefusalLine start>{t("create.loadingCalendars")}</RefusalLine>;
  return (
    <>
      <RefusalLine start>
        {signedOut
          ? t("create.signInAgain", { name: connectionName(signedOut, ts) })
          : shared
            ? `${t("create.noWriteAccess")} ${t("edit.askAccess")}`
            : t("create.noWriteAccess")}
      </RefusalLine>
      <a
        href={fragmentOf(accounts)}
        onClick={(event) => {
          // Only an unmodified primary click routes here; the rest goes to the browser (new tab, window).
          if (event.defaultPrevented || event.button !== 0) return;
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          commands.go(accounts);
        }}
      >
        {t("create.openAccounts")}
      </a>
    </>
  );
}
