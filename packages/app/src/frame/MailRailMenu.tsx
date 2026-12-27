import { useState, type ReactNode } from "react";
import { usePull } from "@ohmail/app-logic/session/pull-new-mail";
import { RailEntry, RailFoot } from "@ohmail/ui/mail";
import { SyncActivity } from "./SyncActivity.js";
import { useFramePull } from "./rail-pull.js";
import { MailRowMenu, type MenuTarget } from "./ContextMenu.js";
import { useText } from "../text/index.js";
import type { RailFootModel } from "./contract.js";

/**
 * The menu is opened on one render and can stand across others: the place it names may change its words or lose its
 * press while it stands. Only the id is kept; the name and the press are read from the lookup at the render the menu
 * draws.
 */
export function usePlaceContextMenu(
  lookup: (id: string) => { label: string; onPress?: (() => void) | undefined } | undefined,
) {
  const [target, setTarget] = useState<(MenuTarget & { id: string }) | null>(null);
  const t = useText("ohbox");
  const fed = useFramePull();
  const ground = usePull();
  const pull = fed ?? (ground ? { label: t("list.pull"), busy: ground.pulling, onPress: ground.pull } : null);
  const entry = target ? lookup(target.id) : undefined;
  const open = entry?.onPress;
  /* Gone or without a press: the menu is over, cleared so it cannot come back on a later render. */
  if (target && !open) setTarget(null);
  return {
    show: (id: string) => (at: MenuTarget["at"], anchor: HTMLElement) => setTarget({ at, anchor, id }),
    menu:
      target && entry && open ? (
        <MailRowMenu
          target={target}
          label={entry.label}
          onClose={() => setTarget(null)}
          items={[
            { label: t("row.open"), icon: "mail", onPress: open },
            ...(pull
              ? [{ label: pull.label, icon: "pull" as const, disabled: pull.busy, onPress: pull.onPress }]
              : []),
          ]}
        />
      ) : null,
  };
}

export function MailPlaceButton({ name, ...props }: Parameters<typeof RailEntry>[0] & { name: string }) {
  const menu = usePlaceContextMenu(() => ({ label: name, onPress: props.onPress }));
  return (
    <>
      <RailEntry {...props} onMenu={props.onPress ? menu.show("place") : undefined} />
      {menu.menu}
    </>
  );
}

/** The rail built by the mail frame can also have a foot without an account. */
export function MailRailFoot({ fed, notice }: { fed: RailFootModel | null; notice: ReactNode }) {
  const ground = usePull();
  const activity = ground && fed?.pull ? <SyncActivity pull={ground} syncing={fed.pull.syncing} /> : null;
  const pull = activity ? undefined : (fed?.pull ?? undefined);
  /* The kit's foot always draws an account line; where nobody is known the frame draws the notice and Pull alone. */
  const accountMenu = usePlaceContextMenu((id) =>
    id === "account" && fed?.account ? { label: fed.account.title, onPress: fed.account.onPress } : undefined,
  );
  return fed?.account ? (
    <>
      <RailFoot
        notice={
          <>
            {notice}
            {activity}
          </>
        }
        pull={pull}
        account={{ ...fed.account, onMenu: accountMenu.show("account") }}
        tools={fed.tools}
      />
      {accountMenu.menu}
    </>
  ) : (
    <div className="fr-railfoot">
      {notice}
      {activity}
      {pull ? (
        <RailEntry
          kind="tool"
          icon="pull"
          keyHint={pull.keyHint}
          busy={pull.busy}
          syncing={pull.syncing}
          title={pull.label}
          onPress={pull.onPress}
        >
          {pull.label}
        </RailEntry>
      ) : null}
    </div>
  );
}
