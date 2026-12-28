import { viewOnlyOf } from "@ohmail/app-logic/calendar";
import { faultToShow } from "@ohmail/app-logic/calendar/setup";
import { RefusalLine } from "@ohmail/ui/base";
import { useFrame } from "../frame/commands.js";
import { fragmentOf } from "../frame/route.js";
import { useText } from "../text/index.js";
import { draftCalendars } from "./event-draft.js";
import type { Props } from "./NewEvent.js";

export function creationChoices({ calendars, connections }: Props) {
  const visible = draftCalendars(calendars, connections);
  return visible.length ? visible : calendars.filter((c) => !viewOnlyOf(c, connections.get(c.connectionId)));
}

export function CalendarAccess({ calendars, connections }: Pick<Props, "calendars" | "connections">) {
  const t = useText("calendar");
  const { commands } = useFrame();
  const accounts = { place: "calsettings", sub: "calaccounts", open: null, stage: null, words: {} } as const;
  const loading = [...connections.values()].some(
    (connection) =>
      connection.status === "active" &&
      connection.lastSyncedAt === null &&
      faultToShow(connection.errorCode) === null &&
      !calendars.some((c) => c.connectionId === connection.id),
  );
  if (loading) return <RefusalLine start>{t("create.loadingCalendars")}</RefusalLine>;
  return (
    <>
      <RefusalLine start>
        {calendars.length ? `${t("create.noWriteAccess")} ${t("edit.askAccess")}` : t("create.noWriteAccess")}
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
