/**
 * ACTION'S SEAT: what stands above its two columns, and the value of its registration's `Above`. It hands the
 * frame's side and what only this package can read to the place's live hook (`useActionLive`, called here once), and
 * stands the model and the reading column's meeting. With nothing open the reading column says how many are unread.
 */
import { useMemo, type ReactNode } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { ActionModelContext, useActionLive, type ActionModel } from "@ohmail/app-logic/action";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { useSwitchEnded } from "@ohmail/app-logic/session/ui-vitals";
import { senderName } from "@ohmail/app-logic/text/format";
import { usePlaceLiveArgs } from "../frame/place-live.js";
import { PlaceMeeting } from "../place-list/index.js";
import { usePlaceLabel, usePlaceListOwn } from "../place-list/own.js";
import { useText } from "../text/index.js";
import { useActionWire } from "./wire.js";

export function ActionSeat({ children }: { readonly children: ReactNode }): ReactNode {
  const args = usePlaceLiveArgs();
  const own = usePlaceListOwn();
  const wire = useActionWire();
  const t = useText("action");
  const placeLabel = usePlaceLabel();
  const actionWords = useMemo(
    () => ({
      done: t("report.done"),
      undo: t("report.undo"),
      failed: t("report.failed"),
      refused: t("report.refused"),
      returned: (sender: string, place: string) => t("report.returned", { sender, place }),
      keyDone: t("key.done"),
      keyNotAction: t("key.notAction"),
      keyToOhbox: t("key.toOhbox"),
      verbs: { done: t("verb.done"), toOhbox: t("verb.toOhbox"), notAction: t("verb.notAction") },
    }),
    [t],
  );
  const origin = useStableCallback((m: EngineMessage) => placeLabel(m.needsAction?.place ?? m.folder ?? ""));
  const model = useActionLive(args, { ...own, wire, actionWords, sender: senderName, origin });
  useSwitchEnded(args.route, model.list.rows.length > 0 || model.empty);
  return <ActionAbove model={model}>{children}</ActionAbove>;
}

function ActionAbove({ model, children }: { model: ActionModel; children: ReactNode }) {
  const t = useText("action");
  const unread = model.unread;
  // The empty list already says so; so does a count still withheld — no guess beside it.
  const blank =
    model.loading || model.list.rows.length === 0 || unread === undefined
      ? null
      : { label: unread > 0 ? t("blank.unread", { count: unread }) : t("blank.clear"), hot: unread > 0 };
  return (
    <ActionModelContext.Provider value={model}>
      <PlaceMeeting visit={model.list.visit} blank={blank} steps={{ up: t("step.up"), down: t("step.down") }}>
        {children}
      </PlaceMeeting>
    </ActionModelContext.Provider>
  );
}
