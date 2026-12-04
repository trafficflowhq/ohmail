/**
 * Ohbox — mail from people you said Yes to.
 *
 * The list splits new / previously seen and never re-sorts under the reader.
 * The split is the engine's own rows (`ohboxRows`), one per conversation —
 * new-for-you / earlier, plus the resurfaced pin group above both (mail whose
 * "show me this again" moment has come). The screen renders what `useWorld()` answers and holds no logic of
 * its own. An empty mailbox renders an honest empty state, never sample mail.
 * The rows go through `MailList`, which mounts a window of them, not the mailbox.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState, View } from "react-native";
import { router, useIsFocused, useNavigation } from "expo-router";
import { OHBOX_UNSCREENED_MESSAGES_MAX } from "@ohmail/app-logic/screener";
import { Copy } from "../../src/copy";
import { useTheme } from "../../src/theme";
import { mailSize } from "../../src/theme/mail";
import {
  onOrganizerState, organizerStateVersion, readingAtConnectSaid, sayReadingAtConnect,
} from "../../src/engine/organizer-session";
import { heldWhileHidden } from "../../src/state/held-while-hidden";
import { usePullToSync } from "../../src/state/pull";
import { listSurface, metaWhen } from "../../src/state/surface";
import { useWorld, type World, type WorldMail, type WorldUnscreened } from "../../src/state/world";
import {
  firstSyncReadingSaid, ohboxVisitStep, type FiledSince, type OhboxVisitEvent, type OhboxVisitState,
} from "../../src/state/live";
import { OhboxWhere } from "../../src/ui/OhboxWhere";
import { Button, Empty, Panel, Screen, Tail, Tap, Txt, ViewHead } from "../../src/ui/base";
import { Doorbell, StateKnock, TopBar } from "../../src/ui/chrome";
import { ListDetail, useListDetail } from "../../src/ui/list-detail";
import { MailList, type ListGroup } from "../../src/ui/MailList";
import { MailRow } from "../../src/ui/MailRow";
import { MarkAllRead } from "../../src/ui/MarkAllRead";
import { MessageReader } from "../../src/ui/MessageReader";
import { OrganizerStrip, useStandaloneClaim } from "../../src/ui/OrganizerStrip";
import { knockSlotOf, noneOrganizedWhy, notOrganizingSay } from "../../src/ui/not-organizing";
import { WaitingStrip } from "../../src/ui/WaitingStrip";
import { useSeedOffer } from "../../src/ui/SeedOfferCard";
import { unscreenedOffered } from "../../src/state/seed-offer";
import { FilingStrip } from "../../src/ui/FilingStrip";
import { MailListMenu } from "../../src/ui/MailListMenu";
import { MailCalendarSwitch } from "../../src/ui/MailCalendarSwitch";
import { Icon } from "../../src/ui/Icon";
import { FullMailboxNotice } from "../../src/ui/FullMailboxNotice";
import { LateStrip } from "../../src/ui/LateStrip";
import { SkeletonList } from "../../src/ui/Skeleton";
import { readingAtConnectLine, readingAtConnectNow } from "../../src/ui/standalone-form";
import { useLocale } from "../../src/i18n/LocaleProvider";
import { SurfaceBoundary } from "../../src/ui/ErrorBoundary";
import { pressThreadPlace, stripOf, threadPlaceOf, useThreadPlace } from "../../src/state/thread-place";
import { railItemsOf } from "../../src/ui/reader-marks";
import { useRetainedList } from "../../src/ui/use-retained-list";

export default function OhboxScreen() {
  return (
    <SurfaceBoundary surface="ohbox">
      <OhboxBody />
    </SurfaceBoundary>
  );
}

function OhboxBody() {
  /* Subscribed to the language, so a switch in Settings redraws this screen instead of
     waiting for the next navigation — see `src/i18n/LocaleProvider.tsx`. */
  useLocale();
  const w = useWorld();
  const t = useTheme();
  const pull = usePullToSync();
  useOhboxVisit(w.actions.markOhboxVisit);
  /* Two panes: a row SELECTS and the reader opens beside the list; one pane: it pushes, as
     ever. The selection is the route's `open` param — `src/ui/list-detail.tsx` is the rule. A press
     opens what the engine's row answers for it (`World.rowOpenTarget`), decided here once: the route
     and the pane carry that id, and no fold, unfold or rotation asks the row again. */
  const { open, openRow, close } = useListDetail((id) => `/message/${id}?member=thread`);
  /* Under a pushed reader this screen is hidden: it keeps what it showed (`held-while-hidden.ts`). */
  const focused = useIsFocused();
  const kept = useRef<{ worldKey: World["worldKey"]; ohbox: World["ohbox"]; doorbell: World["doorbell"] } | null>(null);
  const shown = heldWhileHidden(focused, kept.current?.worldKey === w.worldKey ? kept.current : null, () => ({
    worldKey: w.worldKey, ohbox: w.ohbox, doorbell: w.doorbell,
  }));
  useLayoutEffect(() => { kept.current = shown; }, [shown]);
  const { resurfaced, fresh, seen, total, meta } = shown.ohbox;
  /* THE ROW FOLLOWS THE READER: the conversation an Ohbox reader showed last carries its squares,
     ringed where the reader is or stopped. A press jumps the reader beside the list; with none
     mounted it opens the row, and that reader lands on the pressed message. */
  const thread = useThreadPlace();
  /* Its squares are the conversation AS IT STANDS, read the way the reader's rail reads it, so a reply
     or a Mark unread after Back shows; only the ring is the place's (`stripOf`). Asked again when the
     row changes (its members and marks are on it, and the row object is kept while nothing it shows
     moved) or the reader's squares do (a body or a file landed: no row fact), never per ring step. */
  const threadRow = thread === null ? null
    : [...resurfaced, ...fresh, ...seen].find((m) => threadPlaceOf(thread, m) !== null) ?? null;
  const threadLive = useMemo(() => {
    const now = threadRow === null ? undefined : w.message(threadRow.id);
    return now === undefined ? undefined : railItemsOf(now);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadRow, thread?.items]);
  /* WHO ORGANIZES THIS MAILBOX, said where the connect lands when it is not this phone. Scoped to
     the standalone session: the notice is about the engine in this app, never another account. */
  useSyncExternalStore(
    useCallback((cb: () => void) => onOrganizerState(cb), []),
    organizerStateVersion,
    organizerStateVersion,
  );
  /* The notice and the knock follow the live claim the strip reads, not the connect's answer alone:
     a hand-back drops the notice, and the knock gives way to the state. */
  const { claim, strip } = useStandaloneClaim();
  const reading = readingAtConnectNow(w.standalone ? readingAtConnectSaid() : null, claim);
  const knock = knockSlotOf(w.mailboxes.known ? noneOrganizedWhy(w.mailboxes.rows) : null, strip !== null);
  const bell = knock.k === "knock" ? <Doorbell {...shown.doorbell} compact={t.mail} /> : null;
  const seed = useSeedOffer();

  // Unknown ≠ empty: before this mirror has ever settled a drain, a zero-row Ohbox shows
  // the shape of what is coming, never "All quiet" — `state/surface.ts` is the whole rule.
  const surface = listSurface({ settled: w.boot.settled, count: total });

  const groups: ListGroup<WorldMail>[] = [
    { key: "resurfaced", title: Copy.groupResurfaced, rows: resurfaced, count: resurfaced.length, hot: resurfaced.some((m) => m.unread) },
    { key: "fresh", title: Copy.groupNew, rows: fresh, count: fresh.length, hot: fresh.some((m) => m.unread) },
    { key: "seen", title: Copy.groupSeen, rows: seen, count: seen.length, hot: seen.some((m) => m.unread) },
  ];

  const list = (
    <Screen>
      <TopBar />
      <MailList
        jumpToTop
        groups={groups}
        rowKey={(m) => m.rowKey ?? m.id}
        renderRow={(m) => {
          const press = () => openRow(w.rowOpenTarget(m.id));
          const at = thread !== null && m === threadRow ? stripOf(thread, threadLive) : null;
          const strip = at === null ? null
            : { items: at.items, here: at.here, onPress: (id: string) => { if (!pressThreadPlace(id)) press(); } };
          return <MailRow m={m} onPress={press} strip={strip} swipe ohbox />;
        }}
        rowInset={6}
        refresh={pull}
        head={
          <>
            <LateStrip />
            {t.mail ? <FullMailboxNotice /> : null}
            <ViewHeadOhbox
              meta={metaWhen(surface, meta)}
              unread={shown.ohbox.unreadIds.length}
              onMarkAll={() => w.actions.markAllSeen(shown.ohbox.unreadIds)}
              filed={shown.ohbox.filed}
              calendar={t.mail ? <MailCalendarSwitch /> : undefined}
              bell={t.mail ? bell : undefined}
            />
            {reading ? (
              <Panel style={{ paddingVertical: 14, paddingHorizontal: 18, marginBottom: 12 }}>
                <Txt variant="note" tone="ink2" accessibilityRole="text">
                  {readingAtConnectLine(reading)}
                </Txt>
                <Button
                  label={Copy.stripDismiss}
                  variant="quiet"
                  onPress={() => sayReadingAtConnect(null)}
                  style={{ marginTop: 8, alignSelf: "flex-start" }}
                />
              </Panel>
            ) : null}
            {/* The mailbox opened at its first page; the first sync runs on behind it. */}
            {firstSyncReadingSaid(w.boot.firstSync) !== null ? (
              <Txt variant="note" tone="ink3" accessibilityLiveRegion="polite" style={{ paddingHorizontal: 14, paddingBottom: 8 }}>
                {firstSyncReadingSaid(w.boot.firstSync)}
              </Txt>
            ) : null}
            {/* Only once the sent-mail seed is settled: pressed first it holds whom the seed lets through. */}
            <UnscreenedOffer offer={unscreenedOffered(seed.offer, shown.ohbox.unscreened)} screen={w.actions.screenUnscreened} />
            {/* Who organizes this mailbox, where it is news — the Settings card's own claim. */}
            <OrganizerStrip />
            {/* What waits on the computer that organizes this mailbox — the web's Rules list. */}
            <WaitingStrip />
            {/* The filings the mail server has not taken yet — the web's strip, linking to Settings. */}
            <FilingStrip link />
            {knock.k === "state" ? <StateKnock say={notOrganizingSay(knock.why)} />
              : t.mail ? null : bell}
          </>
        }
        empty={
          surface === "skeleton" ? (
            <View style={{ paddingHorizontal: 6, paddingTop: 8 }}>
              <SkeletonList stalled={w.boot.syncFailure} />
            </View>
          ) : surface === "empty" ? (
            <Empty title={Copy.ohboxEmptyTitle}
              /* NO MAIL AND NOTHING READABLE ARE NOT THE SAME EMPTY SCREEN. The hint below
                 promised that mail "lands here as it syncs", which is false for a mailbox whose
                 first sync produced nothing — and that mailbox looked exactly like a quiet one.
                 The engine's own answer chooses (`live.ts#firstSyncSay`); `null` and every other
                 verdict keep the ordinary line. */
              hint={w.boot.firstSync === "nothingReadable"
                ? Copy.ohboxEmptyNothingReadable
                : Copy.ohboxEmptyHint}
            />
          ) : null
        }
        foot={surface === "content" ? (
          t.mail ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: mailSize.rowInset, padding: mailSize.edge }}>
              <Txt tone="ink2">{Copy.ohboxOlderMail} ·</Txt>
              <Tap
                accessibilityRole="button"
                accessibilityLabel={Copy.history}
                onPress={() => router.push("/history")}
                style={{
                  flexDirection: "row", alignItems: "center", gap: mailSize.rowInset,
                  backgroundColor: t.c.tint2, borderRadius: t.radius.keycap, paddingHorizontal: mailSize.rowInset,
                }}
              >
                <Txt variant="button">{Copy.history}</Txt>
                <Icon name="down" size={mailSize.inset + mailSize.rowInset} color={t.c.ink2} />
              </Tap>
            </View>
          ) : <Tail>{Copy.ohboxTail(total)}</Tail>
        ) : null}
      />
    </Screen>
  );

  const shownList = useRetainedList(list, focused, w.worldKey);

  return (
    <ListDetail
      open={open}
      onClose={close}
      toRoute={(id) => `/message/${id}?member=thread`}
      list={shownList}
      renderDetail={(id, ctx) => <MessageReader id={id} inPane={ctx.inPane} wholeThread onClose={ctx.onClose} />}
    />
  );
}

/**
 * MAIL FROM SENDERS NOBODY DECIDED ABOUT, STILL IN THE INBOX ON THE SERVER — the web's offer, in the
 * card the reading notice above uses. Mail that was in the Inbox when the phone connected stays in
 * the Ohbox; nothing moves until this is pressed, and the press is the web's route.
 */
function UnscreenedOffer({ offer, screen }: { offer: WorldUnscreened | null; screen: () => Promise<boolean> }) {
  const [pressing, setPressing] = useState(false);
  if (offer === null) return null;
  const press = (): void => {
    if (pressing) return;
    setPressing(true);
    void screen().finally(() => setPressing(false));
  };
  return (
    <Panel style={{ paddingVertical: 14, paddingHorizontal: 18, marginBottom: 12 }}>
      <Txt variant="note" tone="ink2" accessibilityRole="text">{Copy.unscreenedLead(offer.total, offer.atLeast === true)}</Txt>
      <Button
        label={Copy.unscreenedAll(Math.min(offer.total, OHBOX_UNSCREENED_MESSAGES_MAX))}
        variant="solid"
        disabled={pressing}
        onPress={press}
        style={{ marginTop: 8, alignSelf: "flex-start" }}
      />
    </Panel>
  );
}

/**
 * THE OHBOX VISIT ENDS when the selected tab leaves the Ohbox or the app goes to the background on
 * it, after it was active (`live.ts#ohboxVisitStep`); then its mark moves. A pushed reader changes
 * no tab, so it is not a leave.
 */
function useOhboxVisit(mark: () => void): void {
  const navigation = useNavigation();
  useEffect(() => {
    const onOhbox = (): boolean => {
      const s = navigation.getState();
      return s?.routes[s.index]?.name === "index";
    };
    let v: OhboxVisitState = { onOhbox: onOhbox(), seenActive: onOhbox() && AppState.currentState === "active" };
    const step = (ev: OhboxVisitEvent): void => {
      const r = ohboxVisitStep(v, ev);
      v = r.next;
      if (r.leave) mark();
    };
    const off = navigation.addListener("state", () => {
      step({ kind: "tab", ohbox: onOhbox(), active: AppState.currentState === "active" });
    });
    const sub = AppState.addEventListener("change", (state) => step({ kind: "app", state }));
    return () => {
      off();
      sub.remove();
    };
  }, [navigation, mark]);
}

function ViewHeadOhbox({
  meta,
  unread,
  onMarkAll,
  filed,
  bell,
  calendar,
}: {
  meta: string | undefined;
  unread: number;
  onMarkAll: () => void;
  filed: FiledSince | null;
  bell?: React.ReactNode;
  calendar?: React.ReactNode;
}) {
  const theme = useTheme();
  return (
    <ViewHead
      style={{ paddingTop: 8, paddingBottom: 14 }}
      aboveSheet
      title={Copy.ohbox}
      leading={calendar}
      attention={unread > 0}
      /* Silenced over a skeleton (`metaWhen`): "0 unread of 0" about an unread mirror
         would be an invented count. The line keeps its slot so nothing shifts. */
      meta={theme.mail ? undefined : meta ?? " "}
      inline={theme.mail ? undefined : (oneLine) => <OhboxWhere filed={filed} inline={oneLine} />}
      /* Renders nothing over a cleared list — the component's own rule. */
      right={theme.mail ? (
        <View style={{ marginLeft: "auto", flexDirection: "row", alignItems: "center" }}>
          {bell}
          <MailListMenu unread={unread} onMarkAll={onMarkAll} anchored={false} />
        </View>
      ) : <MarkAllRead unreadCount={unread} onPress={onMarkAll} />}
    />
  );
}
