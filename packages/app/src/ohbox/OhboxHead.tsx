/**
 * THE OHBOX'S HEAD: its name with the hot dot while something waits, and its own tools: Action's circle while the
 * setting is on and something there is unread, the Screener's doorbell, and the list's menu with Pull new mail and
 * Mark all read.
 */
import { useState } from "react";
import type { OhboxListModel } from "@ohmail/app-logic/ohbox";
import { sharedNotOrganizedWhy } from "@ohmail/app-logic/mail-state/mail-state";
import { useAccountDisplay } from "../mail-state/account-display.js";
import { organizingNoticeKey, usePersistedIdSet } from "@ohmail/app-logic/storage/persisted-ui";
import { Button, guardRepeatPress, Menu, MenuItem } from "@ohmail/ui/base";
import { useActivityTrigger } from "../frame/sync-activity.js";
import { PhoneActivity } from "../frame/SyncActivity.js";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import { Doorbell, ListHead } from "@ohmail/ui/mail";
import type { FrameNotice, LayoutPlan } from "../frame/contract.js";
import { useFrame, useNotice } from "../frame/index.js";
import { useLastMailCheckLabel } from "../place-list/ListMenu.js";
import { QuickFind } from "../place-list/QuickFind.js";
import { useShortcutsMenu } from "../keys/ShortcutsMenuItem.js";
import { NONE } from "../host/index.js";
import { useLocale, useText } from "../text/index.js";
import type { OhboxBeside } from "./beside.js";
import { ActionCircle } from "../action/ActionCircle.js";

export function OhboxHead({
  model,
  beside,
  plan,
  onMarkAllRead,
  displayOnly = false,
  elsewhere,
}: {
  model: OhboxListModel;
  beside: OhboxBeside;
  plan: LayoutPlan;
  displayOnly?: boolean;
  counts?: boolean;
  elsewhere: number;
  /** Mark every unread letter of the Ohbox read; absent where the shell has no such verb. */
  onMarkAllRead: ((ids: string[]) => void) | null;
}) {
  const t = useText("ohbox");
  const ts = useText("sync");
  const { commands } = useFrame();
  const locale = useLocale();
  const all = useText("markAll");
  const [menuOpen, setMenuOpen] = useState(false);
  const close = () => setMenuOpen(false);
  const shortcuts = useShortcutsMenu(close);
  const activity = useActivityTrigger();
  const menuButton = activity.trigger;
  if (displayOnly && menuOpen) setMenuOpen(false);
  /* The engine's unread letters: Mark all read names them as soon as rows stand, as the shipped head did. The hot
     dot is a claim about the mailbox and waits until the Ohbox may say it. */
  const unread = model.unreadIds.length;
  const pull = beside.pull;
  const failedMailbox = pull === NONE ? undefined : pull.result?.mailboxId;
  const checked = useLastMailCheckLabel(menuOpen && pull !== NONE);
  const markAll = onMarkAllRead && unread > 0 ? () => onMarkAllRead(model.unreadIds) : null;
  const phone = plan.device === "phone";
  const showSync = !displayOnly && pull !== NONE;
  const menuSync = showSync && (phone || (plan.device === "fold" && plan.pointer === "coarse"));
  if (!menuSync && activity.open) activity.close();
  return (
    <>
      {!displayOnly ? <NotOrganizingNotice beside={beside} /> : null}
      <ListHead
        title={t("title")}
        hot={model.mayState && unread > 0}
        lead={plan.rail === "dock" ? <ProductSwitch kind="round" /> : undefined}
        below={showSync && plan.device === "fold" && !menuSync ? <PhoneActivity /> : null}
        search={
          displayOnly ? undefined : (
            <QuickFind place="ohbox" matched={model.navRows.length} phone={phone} elsewhere={elsewhere} />
          )
        }
        aside={
          <>
            {displayOnly ? null : <ActionCircle />}
            <OhboxDoor model={model} beside={beside} />
            <OhboxActions
              activity={activity}
              menuSync={menuSync}
              open={menuOpen}
              toggle={() => setMenuOpen((open) => !open)}
            />
          </>
        }
      />
      <Menu
        open={!displayOnly && menuOpen}
        portal={plan.device === "phone"}
        onClose={close}
        onKey={shortcuts.onKey}
        anchor={menuButton}
        right
        label={t("list.menu")}
        title={checked}
      >
        {pull !== NONE ? (
          <MenuItem
            icon="pull"
            disabled={pull.busy}
            onPress={(event) => {
              guardRepeatPress(event);
              setMenuOpen(false);
              if (failedMailbox)
                commands.go({ place: "settings", sub: "mailboxes", words: { mailbox: failedMailbox } });
              else pull.run();
            }}
          >
            {pull.busy ? ts("pulling") : failedMailbox ? ts("pullMailboxFailed") : t("list.pull")}
          </MenuItem>
        ) : null}
        {menuSync && (
          <MenuItem
            icon="clock"
            onPress={() => {
              close();
              activity.toggle();
            }}
          >
            {ts("activity")}
          </MenuItem>
        )}
        {onMarkAllRead !== null ? (
          <MenuItem
            icon="read"
            disabled={markAll === null}
            note={model.mayState && unread > 0 ? unread.toLocaleString(locale) : undefined}
            onPress={(event) => {
              guardRepeatPress(event);
              close();
              markAll?.();
            }}
          >
            {all("label")}
          </MenuItem>
        ) : null}
        {shortcuts.item}
      </Menu>
    </>
  );
}

function OhboxActions({
  activity,
  menuSync,
  open,
  toggle,
}: {
  activity: ReturnType<typeof useActivityTrigger>;
  menuSync: boolean;
  open: boolean;
  toggle: () => void;
}) {
  const t = useText("ohbox");
  const actions = (
    <Button
      ref={activity.trigger}
      kind="quiet"
      icon="more"
      label={t("list.menu")}
      opens="menu"
      expanded={open}
      onPress={toggle}
    />
  );
  if (!menuSync) return actions;
  return (
    <span className="ob-actions">
      {actions}
      <PhoneActivity menu={activity} />
    </span>
  );
}

function NotOrganizingNotice({ beside }: { beside: OhboxBeside }): null {
  const t = useText("ohbox");
  const { host } = useFrame();
  const scope = host.session.scope;
  const preferences = useAccountDisplay();
  const ids = preferences?.values.organizingNotice;
  const dismissed = usePersistedIdSet(scope === null ? null : organizingNoticeKey(scope));
  const no = beside.notOrganizing;
  const first = no?.mailboxes[0];
  let notice: FrameNotice | null = null;
  if (no && first) {
    const why = no.every ? sharedNotOrganizedWhy(no) : (first.why ?? "never_agreed");
    const setup = why === "never_agreed";
    const address = beside.words.mailbox(first.address);
    const one = no.mailboxes.length === 1;
    const id = JSON.stringify([
      why,
      no.every,
      no.mailboxes.map(({ id, event }) => (event === undefined ? id : id + ":" + event)).sort(),
    ]);
    const legacy = JSON.stringify([why, no.every, no.mailboxes.map((box) => box.id).sort()]);
    const hidden = (key: string) => dismissed.has(key) || (Array.isArray(ids) && ids.includes(key));
    if (!hidden(id) && !hidden(legacy)) {
      const title =
        no.every && setup
          ? t("organizingNotice.notYet")
          : why === "handed_back" && one
            ? t("organizingNotice.handedBack", { address })
            : no.every
              ? t("organizingNotice.mailboxes")
              : one
                ? t("organizingNotice.mailbox", { address })
                : t("organizingNotice.someMailboxes", { count: no.mailboxes.length });
      const line =
        why === "handed_back" && one
          ? t("organizingNotice.handedBackLine")
          : no.every
            ? t("organizingNotice.line")
            : one
              ? t("organizingNotice.mailboxLine")
              : t("organizingNotice.someMailboxesLine");
      notice = {
        kind: "notOrganizing",
        id,
        title,
        line,
        hot: true,
        acts: [
          {
            label: t(setup ? "organizingNotice.setup" : "organizingNotice.manage"),
            onPress: () => (setup ? beside.go.organize(first.id) : beside.go.mailboxes()),
          },
          {
            label: t("organizingNotice.dismiss"),
            onPress: () => dismissOrganizingNotice(preferences, id, dismissed),
          },
        ],
      };
    }
  }
  useNotice(notice);
  return null;
}

/** The number it prints is grouped as its accessible name groups it. */
function OhboxDoor({ model, beside }: { model: OhboxListModel; beside: OhboxBeside }) {
  const t = useText("ohbox");
  const locale = useLocale();
  if (!model.mayState || !beside.doorbell.settled || beside.doorbell.count === 0) return null;
  /* The number it prints is the number its name says, grouped as the name groups it ("1,042"), as the shipped head
     printed it: a raw figure beside a grouped name reads as two numbers. */
  return (
    <Doorbell
      count={beside.doorbell.count.toLocaleString(locale)}
      icon="screener"
      label={t("doorbellAria", { count: beside.doorbell.count })}
      onPress={beside.go.screener}
    />
  );
}

export function dismissOrganizingNotice(
  preferences: ReturnType<typeof useAccountDisplay>,
  id: string,
  dismissed: Pick<ReturnType<typeof usePersistedIdSet>, "set">,
) {
  return preferences
    ? preferences.change({
        member: "organizingNotice",
        action: "add",
        mode: "edit",
        value: id,
      })
    : dismissed.set(id, true);
}
