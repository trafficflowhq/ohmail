/**
 * One mail row — the prototype's `.row`, at thumb scale.
 *
 * Four lines at most, and the fourth only when the mail has something true to
 * say about itself (a blocked tracker, a protected class, a conversation).
 * Blanc's row hierarchy survives the narrower column intact: weight carries
 * unread, colour carries seen, and the dot is the only mark.
 */
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, PanResponder, Platform, Text, View } from "react-native";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { Copy } from "../copy";
import { useTheme, type Theme } from "../theme";
import { mailColors, mailSize } from "../theme/mail";
import { MailAvatar } from "./MailAvatar";
import { MailboxChip } from "./MailboxChip";
import { MailRowByline } from "./MailRowByline";
import { ReceiptTitle } from "./ReceiptTitle";
import type { Mail } from "../state/model";
import { useWorld } from "../state/world";
import { folderName, moveTargetsFor, type WorldMail, type WorldPileState } from "../state/live";
import { Badge, Tap, TagChip, TapRow, Txt } from "./base";
import { Icon } from "./Icon";
import { mailRowSpoken, marksOfRow, threadBadgeOf, trackerShort } from "./row-spoken";
import { faceLabel, rowActionVerb, rowActions, type RowActionVerb } from "./row-actions";
import {
  readFaceOf, swipeClaims, swipeOffset, swipeVerbFor, SWIPE_FIRE_DX,
} from "./row-swipe";
import { rowSubjectLine } from "./row-subject";
import { MARK_HOLD_MS, ROW_MARK_STEP, STRIP_END, STRIP_FACE_IN, STRIP_HIT_SLOP, STRIP_MORE, STRIP_SLOT, STRIP_START, marksShown, slotOf, type RailItem } from "./reader-marks";
import { MARK_RING, MarkRing, MarkSheet, MarkSquare, ringRest, rowSquareRadius, useMarkHold, useSquaresWindow } from "./MarkSquare";
import { letterChanges } from "./item-change";
import { ItemChangeNotice } from "./ItemChangeNotice";

/** The open conversation's squares on its row: the reader's, its ring, and a press on one. */
export interface RowStripFacts {
  items: readonly RailItem[];
  here: string | null;
  onPress: (id: string) => void;
}

export function MailRow({
  m,
  searchTerm,
  onPress,
  /**
   * THE ROW'S OWN VERBS — off unless a list asks for them. Trash does not: a
   * deleted row has no Done, no Later and no Junk, and a verb the row cannot take is worse than
   * no verb. Where they are on, they are on BOTH doors: the swipe gesture and the accessibility
   * actions, which is the only one a screen reader can reach. Every verb is on the row's own
   * sheet too, so the gesture is a shortcut and never the only way.
   */
  swipe,
  receipt = false,
  receiptDetail,
  receiptHead,
  receiptBody,
  ohbox = false,
  /**
   * THE READER'S SQUARES, on the row of the conversation an Ohbox reader showed last
   * (`state/thread-place.ts`): ringed where the reader is or stopped; a press scrolls the reader there.
   * They take the place of the row's small marks.
   */
  strip,
}: {
  m: Mail & Pick<WorldMail, "pendingReplyCopy" | "recipients"> & { pile?: WorldPileState; presentedFolder?: WorldMail["presentedFolder"]; folder?: WorldMail["folder"] };
  searchTerm?: string;
  onPress: () => void;
  swipe?: boolean;
  receipt?: boolean;
  receiptDetail?: ReactNode;
  receiptHead?: ReactNode;
  receiptBody?: ReactNode;
  ohbox?: boolean;
  strip?: RowStripFacts | null;
}) {
  const t = useTheme();
  const w = useWorld();
  const changes = letterChanges(w, m.memberIds ?? [m.id]);
  const seen = !m.unread;
  const ohboxPaper = ohbox && t.mail === true;
  const mailbox = ohboxPaper ? undefined : m.mailboxLabel;
  const fromAddress = m.sentTo === undefined && m.from.address !== m.from.name ? m.from.address : undefined;
  const byline = ohboxPaper ? m.rowByline : undefined;
  const hintAddress = byline ? byline.address : fromAddress;
  const address = ohboxPaper && hintAddress ? displayAddress(hintAddress) : hintAddress;
  const readInk = t.mail ? mailColors(t)["ink-read"] : t.c.ink2;
  const thread = threadBadgeOf(m);
  const marks = marksOfRow(m);
  // A list row carries no body (the world's lists key on the stamp that ignores bodies); the snippet is the preview.
  const preview = m.protected ? Copy.protectedPreview : (m.snippet ?? "");
  /* EVERY BADGE INSIDE THE STRIP DECIDES WHETHER THE STRIP IS DRAWN. `newSince` was missing, and
     a Resurfaced row wears nothing else in a list — so the chip saying somebody wrote since this
     came back rendered for no row on this phone. `test/mail-row-badges-spoken.test.ts` reads
     this condition against the badges below rather than trusting the next person to remember. */
  const searchPlace = searchTerm === undefined ? undefined : m.gateHeld ? Copy.screener
    : m.place === "reads" ? Copy.reads : m.place === "receipts" ? Copy.receipts
      : m.folder && m.folder !== "INBOX" ? folderName(m.folder) : Copy.ohbox;
  const badges = !!m.protected || !!m.trackerNote || thread > 1 || !!m.historyPlace || !!m.newSince
    || !!m.tags || !!m.senderCheck;

  /* THE READ SLOT'S FACE, from the one rule the reader's bar uses (`row-swipe.ts#readFaceOf`):
     Done on a resurfaced row, otherwise Mark as read / Mark unread. The swipe must press the
     verb the sheet is showing — two spellings of this would let a gesture do the other one. */
  const face = readFaceOf({ pile: m.pile ?? null, unread: !!m.unread });
  /* WHETHER THIS ROW CAN BE JUNKED, by the reader's own rule: the spam target is offered on
     every message except one already presented there. A row whose list hands it no presented
     folder is not offered it — an unanswered fact is never a yes. */
  const facts = {
    face,
    pendingReplyCopy: m.pendingReplyCopy,
    junkOffered:
      m.presentedFolder !== undefined
      && moveTargetsFor({ presentedFolder: m.presentedFolder }).includes("spam"),
  };
  const press = (verb: RowActionVerb) => {
    /* The SAME acts the sheet presses, so the toast and its undo pill ride the verb's own arm
       (`state/live.ts`: Later, Junk and the read slot all carry the engine's inverse where the
       wire has one). Nothing about undo is re-implemented here — a second undo mechanism is a
       second contract. Junk takes the world's projected row, because the move's retarget is
       measured against where the message is PRESENTED, which only the projection knows. */
    /* A FOLDED ROW IS ITS WHOLE CONVERSATION, as the web's pick of a row is: every verb takes
       `memberIds` (absent on an unfolded row), and the press says one sentence. */
    const members = m.memberIds;
    if (verb === "later") {
      if (!m.pendingReplyCopy) void w.actions.pileToggle(m.id, "replyLater", members);
      return;
    }
    if (verb === "junk") {
      const row = w.message(m.id);
      if (row) w.actions.move(row, "spam", members);
      return;
    }
    if (face === "done") { void w.actions.resurfaceDone(m.id, members); return; }
    // The row's own read is a read in ohmail: the engine files it at the top of Earlier.
    w.actions.markRowSeen(m.id, face === "markUnread", members);
  };

  const pan = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const dxNow = useRef(0);
  /* A touch that started on the strip is the squares': the row never claims its drag. */
  const onStrip = useRef(false);
  const settle = () => {
    dxNow.current = 0;
    Animated.spring(pan, { toValue: { x: 0, y: 0 }, useNativeDriver: true, bounciness: 0 }).start();
  };
  const responder = useMemo(
    () =>
      PanResponder.create({
        /* Every touch starts off the strip; the strip's own touch start, after this, says otherwise. */
        onStartShouldSetPanResponderCapture: () => { onStrip.current = false; return false; },
        /* Claimed at the MOVE and never at the start: a row that takes the touch down owns every
           tap, and the list must go on scrolling under a finger that only meant to scroll. A drag
           that started on the strip is never a swipe. */
        onMoveShouldSetPanResponder: (_e, g) => swipe === true && !onStrip.current && swipeClaims(g.dx, g.dy),
        onPanResponderMove: (_e, g) => {
          dxNow.current = g.dx;
          pan.setValue({ x: swipeOffset(g.dx), y: 0 });
        },
        onPanResponderRelease: () => {
          const verb = swipeVerbFor(dxNow.current);
          settle();
          if (verb !== null) press(verb);
        },
        /* A gesture the system takes away (a modal, a call) fires no verb and leaves no row
           half-open — the same ending as a drag that stopped short, which is the honest one. */
        onPanResponderTerminate: settle,
        onPanResponderTerminationRequest: () => true,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [swipe, m.id, m.memberIds, face, m.pendingReplyCopy],
  );

  const receiptPaper = receipt && t.mail === true;
  const receiptTitle = receiptPaper ? "streamTitle" : "h2";
  const readInFull = receipt && !receiptPaper ? (
    <View style={{
      backgroundColor: t.c.tint2, borderRadius: t.radius.pill, paddingHorizontal: 16, paddingVertical: 12,
      flexDirection: "row", alignItems: "center", gap: 7,
    }}>
      <Txt variant="button">{Copy.readsReadInFull}</Txt>
    </View>
  ) : null;
  const tap = (
    <TapRow
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={mailRowSpoken(m, byline?.spokenName)}
      accessibilityHint={swipe && m.pendingReplyCopy ? Copy.replyCopyWaiting : undefined}
      /* THE ROW'S VERBS, FOR A READER WHO CANNOT SWIPE. A gesture is invisible to a screen
         reader, so they are published as actions on the row itself — VoiceOver's rotor and
         TalkBack's actions menu reach them directly, Junk among them, which no gesture carries.
         The list and the dispatch are one rule (`row-actions.ts`), so a name the row did not
         publish cannot press anything. Absent where the list offers no verbs, as the gesture is. */
      {...(swipe === true
        ? {
          accessibilityActions: rowActions(facts).map(({ name, label }) => ({ name, label })),
          onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => {
            const verb = rowActionVerb(e.nativeEvent.actionName, facts);
            if (verb !== null) press(verb);
          },
        }
        : {})}
      style={{
        paddingHorizontal: receipt ? 20 : mailSize.edge - mailSize.rowInset,
        paddingTop: receiptPaper ? 16 : receipt ? 24 : mailSize.inset,
        paddingBottom: receiptPaper ? 10 : receipt ? 24 : mailSize.inset,
        flexDirection: receipt ? "column" : "row",
        alignItems: receipt ? "stretch" : "center",
        gap: receiptPaper ? 0 : receipt ? 16 : mailSize.inset,
        minHeight: receiptPaper ? undefined : mailSize.row,
      }}
    >
      {receipt ? (
        <>
          {!receiptPaper ? <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            <MailAvatar person={m.from} unread={m.unread} mailbox={m.mailbox} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Txt variant="rowSender" numberOfLines={1}>{m.sentTo ?? m.from.name}</Txt>
              {address ? <Txt variant="caption" tone="ink2" numberOfLines={1}>{address}</Txt> : null}
            </View>
            {mailbox ? <MailboxChip label={mailbox} withinRow /> : null}
            <Txt variant="caption" tone="ink2" numberOfLines={1} tabular
              style={{ flexShrink: 0 }}>{m.time}</Txt>
          </View> : null}
          {rowSubjectLine(m.subject, m.amount) ? (
            <View style={{ flexDirection: "row", alignItems: "baseline", gap: 12 }}>
              {receiptPaper && Platform.OS === "ios"
                ? <ReceiptTitle subject={m.subject}>{searchTerm ? highlightSearch(m.subject, searchTerm, t) : m.subject}</ReceiptTitle>
                : <Txt variant={receiptTitle} textBreakStrategy={receiptPaper ? "balanced" : undefined} style={{ flex: 1 }}>
                    {searchTerm ? highlightSearch(m.subject, searchTerm, t) : m.subject}
                  </Txt>}
              {m.amount ? <Txt variant={receiptTitle} tabular>{m.amount}</Txt> : null}
            </View>
          ) : null}
          {!receiptPaper ? receiptDetail : null}
          {!receiptPaper && preview ? <Txt variant="streamBody" numberOfLines={3}>{preview}</Txt> : null}
        </>
      ) : (
        <MailAvatar person={ohboxPaper ? m.rowPeople?.[0] ?? m.from : m.from}
          unread={m.unread} mailbox={ohboxPaper ? undefined : m.mailbox}
          companion={ohboxPaper && !m.additionalPeople ? m.rowPeople?.[1] : undefined}
          additionalPeople={m.additionalPeople} />
      )}
      <View style={receipt ? { gap: 6, alignItems: "center" } : { flex: 1, minWidth: 0, gap: 2 }}>
        {!receipt ? <>

        <MailRowByline name={byline?.name ?? m.sentTo ?? m.from.name} address={m.senderCheck ? undefined : address}
          time={m.time} seen={seen} mailbox={mailbox}>
          {t.mail && marks && !strip ? <RowMarks marks={marks} /> : null}
          {searchPlace ? <Txt variant="caption" tone="ink2" numberOfLines={1}
            style={{ flexShrink: 1, maxWidth: "26%" }}>{searchPlace}</Txt> : null}
          {m.hasAttachments ? <Icon name="clip" size={13} color={t.c.ink2} /> : null}
        </MailRowByline>

        {rowSubjectLine(m.subject, m.amount) ? (
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: mailSize.inset }}>
            <Txt
              variant={seen ? "rowSubjectSeen" : "rowSubject"}
              numberOfLines={1}
              style={{ flexShrink: 1, color: seen ? readInk : t.c.ink }}
            >
              {searchTerm ? highlightSearch(m.subject, searchTerm, t) : <>{m.subject}</>}
            </Txt>
            {m.amount ? (
              <Txt variant="button" tone={seen ? "ink2" : "ink"} tabular style={{ marginLeft: "auto" }}>
                {m.amount}
              </Txt>
            ) : null}
          </View>
        ) : null}

        {preview ? <Txt variant="body" tone="ink2" numberOfLines={1}>{highlightSearch(preview, searchTerm, t)}</Txt> : null}
        {!t.mail && marks && !strip ? <RowMarks marks={marks} /> : null}
        </> : null}

        {badges ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center", marginTop: 7 }}>
            {m.senderCheck && m.sentTo === undefined ? (
              <Badge icon="shield" tone="accent">{Copy.senderCheckChip(m.senderCheck.brand)}</Badge>
            ) : null}
            {m.protected ? (
              <Badge icon="shield" tone="accent">
                {Copy.protectedLead}
              </Badge>
            ) : null}
            {thread > 1 && (!t.mail || !marks) ? <Badge>{thread}</Badge> : null}
            {/* NEW SINCE YOU ASKED TO SEE THIS AGAIN — a resurfaced conversation that has been
                written to. Not the unread dot: the dot says "not read", this says the conversation
                moved on while it was waiting, and a row can have either without the other. */}
            {m.newSince ? <Badge tone="new">{Copy.newSinceResurfaced(m.newSince)}</Badge> : null}
            {/* WHERE IT ACTUALLY IS — a History row only. Not a pile label: History is not a
                folder, and the only honest badge is the server's own (the webapp row's `place`). */}
            {m.historyPlace ? <Badge tone="place">{m.historyPlace}</Badge> : null}
            {m.trackerNote && !receiptPaper ? <Badge icon="shield">{trackerShort(m.trackerNote)}</Badge> : null}
            {/* THE TAGS, in the web row's hue capsule — the same marks its list draws. */}
            {m.tags
              ? m.tags.map((tag) => (
                <TagChip key={tag.id} name={tag.name} ink={t.c.tag[tag.hue].ink} bg={t.c.tag[tag.hue].bg} />
              ))
              : null}
          </View>
        ) : null}

        {readInFull}
      </View>
    </TapRow>
  );
  /* The strip stands under the row's press target, never inside it: its squares are presses of their own. */
  const body = receiptPaper ? (
    <View>
      {receiptHead}
      {tap}
      {receiptDetail ? <View style={{ paddingHorizontal: 20 }}>{receiptDetail}</View> : null}
      {receiptBody}
    </View>
  ) : strip ? (
    <View>
      {tap}
      <View onTouchStart={() => { onStrip.current = true; }}>
        <RowStrip items={strip.items} here={strip.here} onPress={strip.onPress} />
      </View>
    </View>
  ) : tap;

  const row = changes.length ? <View>{body}{changes.map(change => <ItemChangeNotice key={change.id} change={change} actions={w.actions} />)}</View> : body;

  if (swipe !== true) return row;

  return (
    /* THE CLIP LIVES HERE, on the box that does NOT move. A translated view clipped to its own
       bounds clips nothing — the bounds travel with it — so `overflow: "hidden"` on the pan
       handlers' own view left the row drawn over the page and cut by the SCREEN edge. This
       parent stands still, at the row's own box inside the card, so the row disappears into the
       list's edge the way a list row should. */
    <View style={{ borderRadius: receipt ? t.radius.card : t.radius.row, overflow: "hidden" }}>
      {/* WHAT IS UNDER THE ROW — the verb the drag is landing on, on the side it came from, so
          the gesture names itself before it commits. Behind the row and never over it: an
          overlay would take the tap that opens the message. */}
      <View style={StyleSheetAbsolute} pointerEvents="none">
        <SwipeFace side="leading" label={faceLabel(face)} icon={face === "markUnread" ? "x" : "check"} pan={pan} />
        <SwipeFace
          side="trailing"
          label={m.pendingReplyCopy ? Copy.replySending : Copy.actionLater}
          detail={m.pendingReplyCopy ? Copy.replyCopyWaiting : undefined}
          icon="clock"
          pan={pan}
        />
      </View>
      {/* AND THE ROW IS A SURFACE, not a transparent hole. Every list that offers the gesture
          rests its rows on `Panel`'s l1, so the row carries that same token: without it the verb
          behind is drawn straight through the sender and the subject and the two sentences
          overlap while the drag is open. The press wash still paints over it (`TapRow`). */}
      <Animated.View
        {...responder.panHandlers}
        style={{
          backgroundColor: t.c.panel,
          borderRadius: t.radius.row,
          transform: [{ translateX: pan.x }],
        }}
      >
        {row}
      </Animated.View>
    </View>
  );
}

/**
 * THE CONVERSATION'S SQUARES under the preview, oldest left: solid accent unread, dimmed read,
 * hollow the account's own. Where the row is too narrow the oldest give way, never in part, and a
 * quiet "+N" at the line's start counts them; the newest stay.
 */
function highlightSearch(text: string, query: string | undefined, t: Theme) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (!query || at < 0) return text;
  const end = at + query.length;
  return (
    <>{text.slice(0, at)}
      <Text maxFontSizeMultiplier={t.textCap} minimumFontScale={t.textKey} style={{ textDecorationLine: "underline" }}>
        {text.slice(at, end)}
      </Text>{text.slice(end)}
    </>
  );
}

function RowMarks({ marks }: { marks: readonly ("unread" | "read" | "mine")[] }) {
  const t = useTheme();
  const [line, setLine] = useState<number | null>(null);
  const [squaresBox, setSquaresBox] = useState<{ width: number; counted: boolean } | null>(null);
  const pad = 6;
  const gap = t.mail ? mailSize.rowSquareGap : 3;
  const pitch = ROW_MARK_STEP + gap - 3;
  const countRoom = Math.max(mailSize.rowSquareMore, 8 * (String(marks.length).length + 1));
  const maxMarks = t.mail ? mailSize.rowSquareSlots : marks.length;
  const width = Math.min(marks.length, maxMarks) * pitch - gap + 2 * pad
    + (marks.length > maxMarks ? countRoom : 0);
  const room = line ?? (t.mail ? width - 2 * pad : null);
  const fit = room === null ? maxMarks : Math.min(maxMarks, Math.floor((room + gap) / pitch));
  const kept = fit < marks.length && room !== null
    ? Math.max(1, Math.min(maxMarks, Math.floor((room + gap - countRoom) / pitch))) : fit;
  const shown = t.mail ? marks.slice(-kept)
    : line !== null && marksShown(marks, line).length < marks.length
      ? marksShown(marks, Math.max(0, squaresBox?.counted ? squaresBox.width
        : line - 4 - 8 * (String(marks.length).length + 1)))
      : marks;
  const hidden = marks.length - shown.length;
  return (
    <View
      style={{
        flexDirection: "row", alignItems: "center", gap: 4,
        ...(t.mail ? {
          width, flexShrink: 1, height: 22, paddingHorizontal: pad,
          borderRadius: t.radius.pill, backgroundColor: t.c.tint2,
        } : { height: 8, marginTop: 6 }),
      }}
      onLayout={(e) => setLine(Math.max(0, e.nativeEvent.layout.width - (t.mail ? 2 * pad : 0)))}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      {hidden > 0 ? (
        <Txt variant="caption" tone={t.mail ? "ink2" : "ink3"} tabular
          style={t.mail ? { flexShrink: 0 } : undefined}>{Copy.rowMarksMore(hidden)}</Txt>
      ) : null}
      <View
        style={{ flex: 1, flexDirection: "row", gap, overflow: "hidden" }}
        onLayout={t.mail ? undefined : (e) => setSquaresBox({ width: e.nativeEvent.layout.width, counted: hidden > 0 })}
        testID="row-marks"
      >
        {shown.map((k, i) => (
          <View
            key={i}
            style={{
              width: 8,
              height: 8,
              backgroundColor: k === "mine" ? "transparent" : k === "read" && t.mail ? t.c.ink3 : t.c.accent,
              borderWidth: k === "mine" ? 1.5 : 0,
              borderColor: t.mail ? t.c.ink3 : t.c.accent,
              borderRadius: rowSquareRadius(t.radius.focus),
              flexShrink: 0,
              opacity: t.mail || k === "unread" ? 1 : k === "mine" ? t.c.markMine : t.c.markRead,
            }}
          />
        ))}
      </View>
    </View>
  );
}

/**
 * THE READER'S SQUARES ON THE ROW — the rail's own, oldest first, the current one ringed, each a
 * press that scrolls the reader to its message. Spoken as the rail's squares are. A conversation
 * longer than the row stands a window over it that follows the ring (`useSquaresWindow`): every
 * square whole or not drawn, the squares at an edge that hides more tapered, "+N" there counting
 * them; nothing scrolls. A finger held on a square shows its sheet under the strip and presses nothing.
 */
function RowStrip({ items, here, onPress }: RowStripFacts) {
  const { held, hold, release, drop } = useMarkHold();
  const heldItem = held === null ? undefined : items.find((it) => it.id === held);
  const [room, setRoom] = useState<number | null>(null);
  const n = items.length;
  const at = items.findIndex((it) => it.id === here);
  const run = useSquaresWindow(n, at, room === null ? null : room - STRIP_START - STRIP_END, STRIP_SLOT, STRIP_MORE);
  const older = run?.from ?? 0;
  const newer = run === null ? 0 : n - run.to;
  const ringAt = ringRest(items.map((_, i) => slotOf(STRIP_SLOT, run?.scale[i] ?? 1)), at, STRIP_START + (older > 0 ? STRIP_MORE : 0));
  return (
    <View>
    <View
      accessibilityRole="toolbar"
      accessibilityLabel={Copy.readerMarksAria}
      testID="row-strip"
      style={{ flexDirection: "row", alignItems: "center", overflow: "hidden", marginTop: -4, paddingLeft: STRIP_START, paddingRight: STRIP_END, paddingBottom: 10 }}
      onLayout={(e) => setRoom(e.nativeEvent.layout.width)}
    >
      {older > 0 ? <StripMore n={older} side="old" /> : null}
      {items.map((it, i) => {
        const s = run?.scale[i] ?? 1;
        return (
          <Tap
            key={it.id}
            accessibilityRole="button"
            accessibilityLabel={it.kind === "mine"
              ? Copy.readerMarkMine(i + 1, n)
              : Copy.readerMarkFrom(i + 1, n, it.sender, it.kind === "unread")}
            accessibilityState={{ selected: it.id === here }}
            testID={`strip-${it.id}`}
            hitSlop={STRIP_HIT_SLOP}
            onPressIn={() => { if (held !== null && held !== it.id) drop(); }}
            onPress={() => { drop(); onPress(it.id); }}
            onLongPress={() => hold(it.id)}
            delayLongPress={MARK_HOLD_MS}
            onPressOut={release}
            style={{ width: slotOf(STRIP_SLOT, s), height: STRIP_SLOT, alignItems: "center", justifyContent: "center" }}
          >
            <View
              style={{
                // never wider than its slot: a hidden square's box would take presses beside it
                width: Math.min(MARK_RING, slotOf(STRIP_SLOT, s)), height: MARK_RING, alignItems: "center", justifyContent: "center",
              }}
            >
              <MarkSquare kind={it.kind} scale={s} />
            </View>
          </Tap>
        );
      })}
      {newer > 0 ? <StripMore n={newer} side="new" /> : null}
      {ringAt === null ? null : <MarkRing testID="ring-strip" along="left" at={ringAt} cross={(STRIP_SLOT - MARK_RING) / 2} />}
    </View>
    {heldItem ? <MarkSheet item={heldItem} style={{ marginHorizontal: 8, marginTop: -4, marginBottom: 10 }} /> : null}
    </View>
  );
}

/** "+N" in its slot at a strip's edge: the squares that edge hides, in the preview's ink. The old
 *  edge's starts where a first square's face would, at the row's text (owner 2026-10-26). */
function StripMore({ n, side }: { n: number; side: "old" | "new" }) {
  return (
    <View testID={`more-${side}`} style={{ width: STRIP_MORE, height: STRIP_SLOT, justifyContent: "center", alignItems: side === "old" ? "flex-start" : "flex-end", ...(side === "old" ? { paddingLeft: STRIP_FACE_IN } : {}) }}>
      <Txt variant="caption" tone="ink3" tabular numberOfLines={1}>{Copy.rowMarksMore(n)}</Txt>
    </View>
  );
}

const StyleSheetAbsolute = {
  position: "absolute" as const,
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  flexDirection: "row" as const,
  alignItems: "center" as const,
  justifyContent: "space-between" as const,
  paddingHorizontal: 18,
};

/**
 * The verb under the row, one side each. It fades in with the drag and is fully drawn at the
 * point the verb would fire — the same arithmetic the release reads, so what the reader sees at
 * full strength is what letting go does. `decision`/`ink2`, the sheet verbs' own grade: the one
 * word that names what release does cannot be the canvas's quietest role (caption ink3 read as
 * near-invisible in dark on the device) — weight carries the emphasis, the ramp stays the signal.
 */
function SwipeFace({
  side,
  label,
  detail,
  icon,
  pan,
}: {
  side: "leading" | "trailing";
  label: string;
  detail?: string;
  icon: "check" | "x" | "clock";
  pan: Animated.ValueXY;
}) {
  const t = useTheme();
  const range: [number, number] = side === "leading" ? [0, SWIPE_FIRE_DX] : [-SWIPE_FIRE_DX, 0];
  const outputs: [number, number] = side === "leading" ? [0, 1] : [1, 0];
  const opacity = pan.x.interpolate({ inputRange: range, outputRange: outputs, extrapolate: "clamp" });
  return (
    <Animated.View style={{ flexDirection: "row", alignItems: "center", gap: 6, opacity }}>
      <Icon name={icon} size={14} color={t.c.ink2} />
      <Txt variant="decision" tone="ink2">{label}</Txt>
      {detail ? <Txt variant="note" tone="ink2">{detail}</Txt> : null}
    </Animated.View>
  );
}

