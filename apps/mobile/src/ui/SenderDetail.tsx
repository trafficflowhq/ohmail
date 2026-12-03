/**
 * One sender in the Screener: their actual mail, and the decision — mounted by the pushed
 * `/sender/[seg]/[id]` route (one pane) and by the Screener's reading pane (two panes).
 * You never decide about a sender you cannot see: every held message renders in full and
 * the caption states the count and that all of it is shown — no "and 3 more". A live held
 * body starts as its snippet and hydrates; the caption says so under a truncation. "& read"
 * means one thing at all five destinations: the label files the mail, the attached ✓ files
 * it and marks every held message seen first — filing as read moves no unread count.
 * Decisions and releases go through `engine.mutate`, optimistic and watched.
 */
import { useEffect, useRef, useState } from "react";
import { ScrollView, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Copy } from "../copy";
import { useTheme } from "../theme";
import { mailSize } from "../theme/mail";
import { ringOnLift } from "../theme/lift";
import {
  DESTINATIONS,
  destDone,
  destLabel,
  domainOf,
  type Destination,
  type Place,
  type ScreenerSeg,
} from "../state/model";
import { relayMarkFor, senderSheetLine } from "../state/relay";
import { noneOrganizedWhy } from "./not-organizing";
import { decideLinesOf, domainScopeOffered } from "../state/live";
import { useBodies, useFilesStamp, useWorld } from "../state/world";
import { Badge, Button, Panel, Screen, Scroller, Tap, Txt } from "./base";
import { BodyPages } from "./BodyPages";
import { mailboxStatusOf, withheldNote } from "./body-note";
import { DetailBar, PaneTop } from "./chrome";
import { Icon, NavigationIcon } from "./Icon";
import { GlassPill } from "./glass/GlassPill";
import { Sheet, SheetRow } from "./Sheet";
import { useSheetAnchor } from "./sheet-anchor";
import { AttachmentTiles } from "./MessageReader";
import { MailAvatar } from "./MailAvatar";
import { MailboxChip } from "./MailboxChip";
import { EventCards } from "./EventCard";
import { Segmented } from "./Segmented";
import { usePosture } from "./posture";
import { DECISION_ROW_GAP, DECISION_ROW_PAD, decisionPanelShape, SENDER_TITLE_LINES, scopeEndsRow, senderTitleVariant, suggestedRowOffset } from "./sender-fit";
import { useLocale } from "../i18n/LocaleProvider";

export function SenderDetail({
  seg,
  routeKey,
  inPane = false,
  onClose,
}: {
  seg: ScreenerSeg;
  /** The STABLE routeKey, never a representative message id — rows are re-minted on new mail. */
  routeKey: string;
  /** Mounted beside the Screener's shelves — no back bar of its own; the pane carries it. */
  inPane?: boolean;
  /** Leaves the detail: back on the route, clearing the selection in a pane. */
  onClose?: () => void;
}) {
  const id = routeKey;
  const t = useTheme();
  const w = useWorld();
  const bodies = useBodies();
  const [paneWidth, setPaneWidth] = useState<number | null>(null);
  const placeMenu = useSheetAnchor();
  const scopeMenu = useSheetAnchor();
  const [menu, setMenu] = useState<"place" | "scope" | null>(null);

  const rows =
    seg === "waiting" ? w.screener.waiting : seg === "screened" ? w.screener.screened : w.screener.spam;
  // By the STABLE routeKey, never the representative message id: a live row is re-minted on
  // the sender's newest mail, so a drain landing while this screen is open would otherwise
  // make the lookup fail and the screen claim the sender left the Screener.
  const row = rows.find((x) => x.routeKey === id);

  // The decision is over the sender's ACTUAL mail: fetch every held body when the screen
  // opens. `actions` is identity-stable, and the held list is keyed by its ids so a
  // re-minted row re-asks only when the bag changed — plus the worldKey, so a route
  // restored before the session went live re-asks against the engine once it exists.
  const heldKey = row ? row.held.map((h) => h.id).join(",") : "";
  const hydrateHeld = w.actions.hydrateHeld;
  const { holdFiles, releaseFiles } = w.actions;
  const worldKey = w.worldKey;
  useEffect(() => {
    if (!heldKey) return;
    // The held mail's file lists are held for as long as this screen shows the bag.
    const ids = heldKey.split(",");
    hydrateHeld(ids);
    holdFiles(ids);
    return () => releaseFiles(ids);
  }, [heldKey, hydrateHeld, holdFiles, releaseFiles, worldKey]);
  useFilesStamp(heldKey ? heldKey.split(",") : []);

  if (!row) {
    return (
      <Screen>
        {inPane ? <PaneTop /> : <DetailBar title={Copy.screener} backCapsule={t.mail} />}
        <Scroller>
          <Txt variant="note" tone="ink3" style={{ padding: 20 }}>
            {Copy.senderGone}
          </Txt>
        </Scroller>
      </Screen>
    );
  }

  const target = row.scope === "domain" ? `@${domainOf(row.address)}` : row.address;
  /* A WHOLE-DOMAIN PRESS NAMES WHAT ELSE IT FILES before it is made: the other waiting senders at the
     domain and how many of their letters move — the set the press then moves. */
  const reach = seg === "waiting" && row.scope === "domain" ? w.actions.reachOf(row, w.screener.waiting) : null;
  const also = reach !== null && reach.others.length > 0
    ? Copy.domainAlsoFiles(reach.others.reduce((n, o) => n + o.count, 0), reach.others.map((o) => `${o.address} (${o.count})`).join(", "))
    : null;
  /* WHAT SCREEN OUT AND SPAM SEND, said under the bar before either is pressed. The held bodies this
     screen hydrates carry each letter's one-click posture, so the line firms up as they land. */
  const claim = seg === "waiting" ? w.actions.unsubClaimOf(row, w.screener.waiting) : "none";
  const unsubscribeIds = claim === "none" ? [] : w.actions.unsubscribeIdsOf(row, w.screener.waiting);
  const unsub = claim === "none" || !unsubscribeIds.length ? null : Copy.decideUnsub(claim, target, row.scope === "domain");
  /* What a press writes, said before it; on a list's claims the store says a screen-out files alone
     (mail 0150), what it files, and no rule for Screen out and Spam. */
  const { ruleLine, listClaim } = decideLinesOf(row, row.scope, target, seg === "waiting", t.mail);
  const domainOffered = domainScopeOffered(row.address);
  const chooseInHeading = t.mail && seg === "waiting";
  const suggested = row.ai?.dest ?? null;
  const decide = (dest: Destination, read: boolean) => {
    w.actions.decide(row, dest, read, w.screener.waiting, unsubscribeIds);
    onClose?.();
  };
  /* On a mailbox another install organizes: where a decision goes, and what became of it. */
  const organizer = w.mailboxes.organizer;
  const relay = relayMarkFor(row.address, w.screener.relayed, organizer?.name ?? null);
  /* NOTHING ORGANIZES ANY MAILBOX: the sheet says so in place of what a decision would file;
     a decision already out keeps its own mark. */
  const nobody = w.mailboxes.known && noneOrganizedWhy(w.mailboxes.rows) !== null;
  const sheetLine = seg !== "waiting" ? null
    : nobody && relay === null ? Copy.screeningNoteNobody : senderSheetLine(relay, organizer);

  const heading = chooseInHeading ? (
    <View style={{ paddingHorizontal: 12 }}>
      <View accessibilityRole="header" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6 }}>
        <Txt variant="h2" numberOfLines={SENDER_TITLE_LINES} style={{ flexShrink: 1 }}>{row.name}</Txt>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" }}>
          <Txt variant="h2">{Copy.screenerGoesTo}</Txt>
          <View ref={placeMenu.anchorRef} collapsable={false} style={{ flexShrink: 1 }}>
            <DecisionTrigger heading label={Copy.screenerDestinationLabel} expanded={menu === "place"}
              onPress={() => placeMenu.anchorTo(() => setMenu("place"))}>
              {suggested === null ? Copy.screenerDestinationPrompt : destDone(suggested)}
            </DecisionTrigger>
          </View>
          <View style={{ width: 8, height: 8, borderRadius: t.radius.pill, backgroundColor: t.c.accent }} />
        </View>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: mailSize.rowInset, marginTop: mailSize.rowInset }}>
        <Txt variant="button" numberOfLines={1} style={{ flexShrink: 1 }}>{row.address}</Txt>
        {domainOffered ? (
          <View ref={scopeMenu.anchorRef} collapsable={false}>
            <DecisionTrigger label={Copy.screenerScopeLabel} expanded={menu === "scope"}
              onPress={() => scopeMenu.anchorTo(() => setMenu("scope"))}>
              {row.scope === "domain" ? Copy.scopeDomain : Copy.scopeSender}
            </DecisionTrigger>
          </View>
        ) : null}
      </View>
    </View>
  ) : null;

  return (
    <Screen>
      {inPane ? <PaneTop /> : <DetailBar title={Copy.screener} backCapsule={t.mail} />}
      <Scroller head={heading} contentStyle={{ paddingBottom: 40 }}>
        <View
          style={{ paddingHorizontal: 12, paddingBottom: 14 }}
          onLayout={(e) => setPaneWidth(Math.round(e.nativeEvent.layout.width))}
        >
          {!chooseInHeading && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              {t.mail ? <MailAvatar person={{ name: row.name, address: row.address }} unread={seg === "waiting"} surface={t.c.canvas} /> : null}
              <View style={{ flex: 1 }}>
                <Txt variant={senderTitleVariant(paneWidth)} numberOfLines={SENDER_TITLE_LINES}>
                  {row.name}
                </Txt>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: mailSize.rowInset, marginTop: t.mail ? 0 : 6 }}>
                  <Txt variant="caption" tone="ink3" numberOfLines={1} style={{ flexShrink: 1 }}>{row.address}</Txt>
                </View>
              </View>
            </View>
          )}
          {/* THE IDENTITY FACT FIRST, its own line and outside the AI advice: ohmail measured it. */}
          {row.checked ? (
            <View style={{ flexDirection: "row", gap: 8, marginTop: 12, alignItems: "flex-start" }}>
              <View style={{ marginTop: 2 }}>
                <Icon name="shield" size={13} color={t.c.accentInk} />
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Txt variant="note" tone="ink" testID="sender-check">
                  {row.checked.domainShared
                    ? Copy.senderCheckImpersonationShared(row.checked.brand, row.checked.domain)
                    : Copy.senderCheckImpersonation(row.checked.brand, row.checked.domain)}
                </Txt>
                {/* A list address (mail 0150): why one press does not open it to every name. */}
                {row.checked.list ? (
                  <Txt variant="note" tone="ink" testID="sender-check-list">{Copy.senderCheckList}</Txt>
                ) : null}
              </View>
            </View>
          ) : row.unverified ? (
            <View style={{ flexDirection: "row", gap: 8, marginTop: 12, alignItems: "flex-start" }}>
              <View style={{ marginTop: 2 }}>
                <Icon name="shield" size={13} color={t.c.accentInk} />
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Txt variant="note" tone="ink" testID="sender-check-unverified">
                  {Copy.senderCheckUnverified(row.unverified.brand)}
                </Txt>
                {row.unverified.list ? (
                  <Txt variant="note" tone="ink" testID="sender-check-list">{Copy.senderCheckList}</Txt>
                ) : null}
              </View>
            </View>
          ) : null}
          {row.inertRule ? (
            <Txt variant="note" tone="ink2" style={{ marginTop: 10 }} testID="sender-inert-rule">
              {Copy.rulesSharedProviderInert(row.inertRule.domain)}
            </Txt>
          ) : null}
          {seg === "waiting" ? (
            <View style={{ flexDirection: "row", gap: 8, marginTop: 12, alignItems: "flex-start" }}>
              <View style={{ marginTop: 2 }}>
                <Icon name="spark" size={13} color={t.c.accentInk} />
              </View>
              <Txt variant="note" tone="ink2" style={{ flex: 1 }}>
                {row.reached > 0 ? Copy.senderPastTheGate(row.reached) : Copy.senderFirstContact}
                {/* ONE key, not four fragments joined by JSX. The destination used to be emitted
                    here and the copy after it, which fixes English word order for every language;
                    the German came out saying that Ohbox suggests the AI. The emphasis that was
                    on the destination goes with it — a bold word is not worth a broken sentence,
                    and this is a caption. */}
                {row.ai ? (
                  <>
                    {" "}
                    {/* Mirror-sourced advice carries no model text; a quoted "" is not a
                        sentence, so the reason clause goes with the reason. */}
                    {row.ai.rationale
                      ? Copy.senderAiSuggestion(
                          destDone(row.ai.dest),
                          row.ai.confidence.toFixed(2),
                          row.ai.rationale,
                        )
                      : Copy.senderAiSuggestionNoReason(
                          destDone(row.ai.dest),
                          row.ai.confidence.toFixed(2),
                        )}
                  </>
                ) : null}
              </Txt>
            </View>
          ) : null}
          {sheetLine !== null ? (
            <Txt
              variant="note"
              tone={relay?.kind === "refused" ? "ink" : "ink2"}
              accessibilityRole={relay?.kind === "refused" ? "alert" : "text"}
              style={{ marginTop: 12 }}
            >
              {sheetLine}
            </Txt>
          ) : null}
          {seg === "screened" ? (
            <Txt variant="note" tone="ink2" style={{ marginTop: 12 }}>
              {Copy.screenedNote(row.screenedOn, row.held.length)}
            </Txt>
          ) : null}
          {seg === "spam" ? (
            <View style={{ gap: 8, marginTop: 12 }}>
              {row.detection ? (
                <View style={{ flexDirection: "row" }}>
                  <Badge icon="shield">{row.detection}</Badge>
                </View>
              ) : null}
              <Txt variant="note" tone="ink2">
                {Copy.spamNote}
              </Txt>
            </View>
          ) : null}
          {t.mail && seg === "waiting" ? (
            <View style={{ gap: mailSize.rowInset, marginTop: mailSize.inset }}>
              {!nobody ? <Txt variant="hint" tone="ink3">{ruleLine}</Txt> : null}
              {also !== null ? <Txt variant="hint" tone="ink2" testID="decide-domain-also">{also}</Txt> : null}
              {unsub !== null ? <Txt variant="hint" tone="ink2" testID="decide-unsub">{unsub}</Txt> : null}
              {listClaim !== null ? <Txt variant="hint" tone="ink2" testID="decide-list-claim">{listClaim}</Txt> : null}
            </View>
          ) : null}
          {row.mailboxLabel ? (
            <View style={{ alignItems: "flex-start", marginTop: mailSize.rowInset }}>
              <MailboxChip label={row.mailboxLabel} showDelivery />
            </View>
          ) : null}
        </View>

        <View style={{ paddingHorizontal: 12, paddingBottom: 8 }}>
          <Txt variant="caption" tone="ink3">
            {Copy.heldCaption(row.held.length, row.firstContact)}
          </Txt>
        </View>

        {row.held.map((held) => {
          /* THE BODY AS IT STANDS NOW: the Screener's rows are kept across bodies, so the sheet reads
             each held message's body itself and redraws when one lands. */
          const h = { ...held, ...(bodies(held.id) ?? {}) };
          return (
          <Panel key={h.id} level="l1" radius={t.radius.card} style={{ marginBottom: 12, padding: 18 }}>
            <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
              <Txt variant="heldTitle" style={{ flexShrink: 1 }}>
                {h.subject}
              </Txt>
              <View style={{ flex: 1 }} />
              <Txt variant="caption" tone="ink3" tabular>
                {h.time}
              </Txt>
            </View>
            {h.trackerNote ? (
              <View style={{ flexDirection: "row", marginTop: 10 }}>
                <Badge icon="shield" tone="accent">
                  {h.trackerNote}
                </Badge>
              </View>
            ) : null}
            {/* A consent decision may not be taken over a truncation presented as the mail:
                while a live body is still its snippet, the panel says so under the text. */}
            {h.bodyState === "snippet" || h.bodyState === "loading" ? (
              <Txt variant="caption" tone="ink3" style={{ marginTop: 12 }}>
                {Copy.liveBodyLoading}
              </Txt>
            ) : h.bodyState === "withheld" ? (
              /* The cap's terminal state belongs here more than anywhere: the comment above is
                 about not taking a consent decision over a truncation presented as the mail,
                 and a withheld body is permanently exactly that. */
              <Txt variant="caption" tone="ink3" style={{ marginTop: 12 }}>
                {withheldNote(h, true, mailboxStatusOf(w.mailboxes.all, h.mailboxId))}
              </Txt>
            ) : h.bodyState === "failed" ? (
              <Txt variant="caption" tone="ink3" style={{ marginTop: 12 }}>
                {Copy.liveBodyFailed}
              </Txt>
            ) : null}
            <EventCards events={w.eventsOf(h.id)} style={{ marginTop: 12, marginBottom: 0 }} />
            <BodyPages variant="streamBody" tone="ink" style={{ marginTop: 12 }} text={h.body} />
            {/* The held message's files, through the reader's one strip. */}
            <AttachmentTiles m={{ id: h.id, attachments: w.filesOf(h.id) }} />
          </Panel>
          );
        })}
      </Scroller>

      {chooseInHeading ? (
        <>
          <Sheet open={menu === "place"} onClose={() => setMenu(null)} label={Copy.screenerDestinationLabel}
            phoneMenu title={row.name} anchor={placeMenu.anchor}>
            {DESTINATIONS.map((dest) => (
              <SheetRow key={dest} label={Copy.decideAria(destLabel(dest), suggested === dest)} onPress={() => {
                setMenu(null);
                decide(dest, false);
              }} />
            ))}
            {DESTINATIONS.map((dest) => (
              <SheetRow key={dest} icon="check" label={Copy.decideReadAria(destDone(dest))} onPress={() => {
                setMenu(null);
                decide(dest, true);
              }} />
            ))}
          </Sheet>
          <Sheet open={menu === "scope" && domainOffered} onClose={() => setMenu(null)}
            label={Copy.screenerScopeLabel} phoneMenu title={Copy.screenerScopeTitle} anchor={scopeMenu.anchor}>
            {(["sender", "domain"] as const).map((scope) => (
              <SheetRow key={scope} label={scope === "sender" ? Copy.screenerScopeSender : Copy.screenerScopeDomain}
                on={row.scope === scope} onPress={() => {
                  w.actions.setScope(row, scope);
                  setMenu(null);
                }} />
            ))}
          </Sheet>
        </>
      ) : null}

      {chooseInHeading ? <PaperDecisionPill suggested={suggested} onDecide={decide} /> : null}

      {seg === "waiting" && !chooseInHeading ? (
        <DecisionBar
          scope={row.scope}
          domainOffered={domainOffered}
          nobody={nobody}
          also={also}
          unsub={unsub}
          listClaim={listClaim}
          ruleLine={ruleLine}
          suggested={suggested}
          onScope={(scope) => w.actions.setScope(row, scope)}
          onDecide={decide}
        />
      ) : null}

      {seg !== "waiting" ? (
        <ReleaseBar
          label={seg === "screened" ? Copy.allowLabel : Copy.notSpamLabel}
          onRelease={(dest) => {
            if (seg === "screened") w.actions.allow(row, dest);
            else w.actions.notSpam(row, dest);
            onClose?.();
          }}
          onAskAgain={() => {
            void w.actions.askAgain(row, seg);
            onClose?.();
          }}
        />
      ) : null}
    </Screen>
  );
}

/* ---------------------------------------------------------- decision bar */

function DecisionScope({ scope, onScope }: {
  scope: "sender" | "domain"; onScope: (scope: "sender" | "domain") => void;
}) {
  return (
    <Segmented
      fill={false}
      value={scope}
      onChange={onScope}
      segments={[
        { value: "sender", label: Copy.scopeSender },
        { value: "domain", label: Copy.scopeDomain },
      ]}
    />
  );
}

function DecisionTrigger({ children, heading = false, label, expanded, onPress }: {
  children: string;
  heading?: boolean;
  label: string;
  expanded: boolean;
  onPress: () => void;
}) {
  const t = useTheme();
  return (
    <Tap accessibilityRole="button" accessibilityLabel={label} accessibilityHint={children}
      accessibilityState={{ expanded: expanded === true }} onPress={onPress} hitSlop={6}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: mailSize.rowInset,
        borderRadius: t.radius.focus, backgroundColor: pressed ? t.c.tint2 : t.c.hairSoft,
      })}>
      <Txt variant={heading ? "h2" : "button"} numberOfLines={1} style={{ flexShrink: 1 }}>{children}</Txt>
      <Icon name="down" size={heading ? 14 : 12} color={t.c.ink2} />
    </Tap>
  );
}

const PRIMARY_DESTINATIONS = ["ohbox", "reads", "receipts"] as const;
const OVERFLOW_DESTINATIONS = ["screened", "spam"] as const;

function PaperDecisionPill({ suggested, onDecide }: {
  suggested: Destination | null; onDecide: (dest: Destination, read: boolean) => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [more, setMore] = useState(false);
  const { anchor, anchorRef, anchorTo } = useSheetAnchor();
  const file = (dest: Destination, read: boolean) => {
    setMore(false);
    onDecide(dest, read);
  };
  return (
    <View style={{ alignItems: "center", paddingHorizontal: mailSize.inset, paddingVertical: mailSize.inset,
      paddingBottom: mailSize.inset + insets.bottom }}>
      <GlassPill horizontal level="l3" style={{ maxWidth: "100%" }}>
        {PRIMARY_DESTINATIONS.map((dest) => {
          const picked = dest === suggested;
          return (
            <Tap key={dest} accessibilityRole="button" accessibilityLabel={Copy.decideAria(destDone(dest), picked)}
              onPress={() => file(dest, false)}
              style={({ pressed }) => ({
                flexDirection: "row", alignItems: "center", justifyContent: "center", flexShrink: 1, minWidth: 0,
                minHeight: mailSize.menuRowHeight, gap: mailSize.rowInset, paddingHorizontal: mailSize.inset,
                borderRadius: t.radius.pill, backgroundColor: picked ? t.c.accentSoft : pressed ? t.c.tint : "transparent",
              })}>
              <NavigationIcon name={dest} size={18} color={picked ? t.c.accentInk : t.c.ink} />
              <Txt variant="button" tone={picked ? "accent" : "ink"} numberOfLines={1} style={{ flexShrink: 1 }}>{destLabel(dest)}</Txt>
            </Tap>
          );
        })}
        <View ref={anchorRef} collapsable={false}>
          <Tap accessibilityRole="button" accessibilityLabel={Copy.actionMore}
            accessibilityState={{ expanded: more }} onPress={() => anchorTo(() => setMore(true))}
            style={{ minWidth: mailSize.menuRowHeight, minHeight: mailSize.menuRowHeight, alignItems: "center", justifyContent: "center" }}>
            <NavigationIcon name="more" size={18} color={t.c.ink} />
          </Tap>
        </View>
      </GlassPill>
      <Sheet open={more} onClose={() => setMore(false)} label={Copy.actionMore} phoneMenu
        anchor={anchor} anchorAlign="end" anchorSide="above">
        {OVERFLOW_DESTINATIONS.map((dest) => (
          <SheetRow key={dest} label={Copy.decideAria(destLabel(dest), suggested === dest)} onPress={() => file(dest, false)} />
        ))}
        {PRIMARY_DESTINATIONS.map((dest) => (
          <SheetRow key={dest} icon="check" label={Copy.decideReadAria(destDone(dest))} onPress={() => file(dest, true)} />
        ))}
      </Sheet>
    </View>
  );
}

export function DecisionBar({
  scope,
  domainOffered,
  nobody,
  also,
  unsub,
  listClaim,
  ruleLine,
  suggested,
  onScope,
  onDecide,
}: {
  scope: "sender" | "domain";
  /** False for a shared provider: the bar offers no whole-domain scope there, as on the web. */
  domainOffered: boolean;
  /** Nothing organizes any mailbox: no hint or explainer promises what a rule would file. */
  nobody: boolean;
  /** What a whole-domain press files beyond this sender, said before the press; `null` for nothing. */
  also: string | null;
  /** What Screen out and Spam send on the person's behalf, said before the press; `null` for nothing. */
  unsub: string | null;
  /** On a list address's claims, what a screen-out files: those letters alone; `null` elsewhere. */
  listClaim: string | null;
  /** What a press writes (`decideRule`, or the list-claim line where Screen out and Spam write none). */
  ruleLine: string;
  suggested: Destination | null;
  onScope: (s: "sender" | "domain") => void;
  onDecide: (dest: Destination, read: boolean) => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const shape = decisionPanelShape(usePosture().heightClass, useWindowDimensions().height);
  /* Widths only (the row, the capsules, the control), never the control's own position, so where
     it stands cannot feed back into the decision. */
  const [fit, setFit] = useState({ row: 0, capsules: 0, scope: 0 });
  const measure = (k: "row" | "capsules" | "scope", width: number) => {
    const v = Math.round(width);
    setFit((f) => (f[k] === v ? f : { ...f, [k]: v }));
  };
  const scopeInRow = scopeEndsRow(shape, scope, fit.row, fit.capsules, fit.scope);
  /* The row opens with the suggestion whole on screen: once, on its first measured layout. */
  const rowRef = useRef<ScrollView>(null);
  const opened = useRef(false);
  const [aiBox, setAiBox] = useState<{ x: number; width: number } | null>(null);
  useEffect(() => {
    if (opened.current || suggested === null || aiBox === null || !(fit.row > 0)) return;
    opened.current = true;
    const x = suggestedRowOffset(fit.row, aiBox.x, aiBox.width);
    if (x > 0) rowRef.current?.scrollTo({ x, animated: false });
  }, [suggested, aiBox, fit.row]);
  /* The scrolling row runs edge to edge; the lines under it keep the scope control's inset. */
  const lineInset = shape.row === "scroll" ? DECISION_ROW_PAD : 0;
  const capsules = DESTINATIONS.map((dest) => (
    <DecisionCapsule
      key={dest}
      dest={dest}
      onLayout={
        dest === suggested && shape.row === "scroll"
          ? (e) => {
              const { x, width } = e.nativeEvent.layout;
              if (width > 0) setAiBox((b) => (b !== null && b.x === x && b.width === width ? b : { x, width }));
            }
          : undefined
      }
      ai={dest === suggested}
      quiet={dest === "screened" || dest === "spam"}
      hint={nobody ? Copy.screeningNoteNobody : ruleLine}
      onFile={() => onDecide(dest, false)}
      onFileRead={() => onDecide(dest, true)}
    />
  ));
  const scopeControl = !domainOffered ? null : (
    <View
      onLayout={(e) => measure("scope", e.nativeEvent.layout.width)}
      style={scopeInRow ? { alignSelf: "center" } : { alignSelf: "flex-start", marginTop: shape.row === "scroll" ? 8 : 12, marginLeft: shape.row === "scroll" ? DECISION_ROW_PAD : 0 }}
    >
      <DecisionScope scope={scope} onScope={onScope} />
    </View>
  );
  return (
    <View
      style={[
        {
          // `float`, not `panel`: this is the floating layer, and in dark the
          // two are a whole step apart — on `panel` the bar merged into the mail
          // card behind it, where black-on-black shadow cannot separate them.
          backgroundColor: t.c.float,
          borderTopLeftRadius: t.radius.panel,
          borderTopRightRadius: t.radius.panel,
          paddingHorizontal: shape.row === "scroll" ? 0 : 14,
          paddingTop: shape.padTop,
          paddingBottom: 12 + insets.bottom,
        },
        // The occlusion edge, flipped. `shadow.barEdge` is authored as
        // `0 14px 22px -18px` for a bar that sits *above* the mail; this one
        // sits below it, so the same geometry runs upward. Colour and blur are
        // the token's own — only the sign of the offset changes.
        t.liftUp("l3"),
        t.liftUp("barEdge"),
      ]}
    >
      {shape.row === "scroll" ? (
        <ScrollView
          ref={rowRef}
          testID="decide-row"
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          onLayout={(e) => measure("row", e.nativeEvent.layout.width)}
          contentContainerStyle={{ gap: DECISION_ROW_GAP, paddingHorizontal: DECISION_ROW_PAD, alignItems: "center" }}
        >
          <View
            style={{ flexDirection: "row", gap: DECISION_ROW_GAP }}
            onLayout={(e) => measure("capsules", e.nativeEvent.layout.width)}
          >
            {capsules}
          </View>
          {scopeInRow ? scopeControl : null}
        </ScrollView>
      ) : (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{capsules}</View>
      )}

      {scopeInRow ? null : scopeControl}

      {/* With nothing organizing, the sheet line above already says what stands in its place. */}
      {shape.explainer && !nobody ? (
        <Txt variant="hint" tone="ink3" style={{ marginTop: 10, paddingHorizontal: lineInset }}>
          {ruleLine}
        </Txt>
      ) : null}
      {also !== null ? (
        <Txt variant="hint" tone="ink2" style={{ marginTop: 8, paddingHorizontal: lineInset }} testID="decide-domain-also">
          {also}
        </Txt>
      ) : null}
      {unsub !== null ? (
        <Txt variant="hint" tone="ink2" style={{ marginTop: 8, paddingHorizontal: lineInset }} testID="decide-unsub">
          {unsub}
        </Txt>
      ) : null}
      {listClaim !== null ? (
        <Txt variant="hint" tone="ink2" style={{ marginTop: 8, paddingHorizontal: lineInset }} testID="decide-list-claim">
          {listClaim}
        </Txt>
      ) : null}
    </View>
  );
}

/**
 * One destination. Split capsule: the label files, the ✓ files and marks read.
 * The AI's suggestion carries the accent ring — a preselect, never a default
 * that acts on its own.
 */
function DecisionCapsule({
  dest,
  ai,
  quiet,
  hint,
  onFile,
  onFileRead,
  onLayout,
}: {
  dest: Destination;
  ai: boolean;
  quiet: boolean;
  /** What the scope does — the explainer sentence, said here where the panel cannot show it. */
  hint: string;
  onFile: () => void;
  onFileRead: () => void;
  /** Its place in the capsules' row, read for the suggestion only. */
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  const t = useTheme();
  const [pressed, setPressed] = useState<"none" | "main" | "read">("none");
  return (
    <View
      testID={`decide-capsule-${dest}`}
      onLayout={onLayout}
      style={[
        {
          flexDirection: "row",
          borderRadius: t.radius.pill,
          backgroundColor: t.c.float,
          overflow: "hidden",
          minHeight: 44,
        },
        // `.dbtn.ai{box-shadow: 0 0 0 1.5px var(--accent-hair), var(--lift-0)}`
        // — the ring is added to the lift, not swapped for it, so the AI's
        // suggestion is marked out without being lifted off the row; on a
        // face whose lift is a ring it takes that ring's place.
        ai ? ringOnLift(t.lift("l0"), { offsetX: 0, offsetY: 0, blurRadius: 0, spreadDistance: 1.5, color: t.c.accentHair }, t.ringed) : t.lift("l0"),
      ]}
    >
      <Tap
        accessibilityRole="button"
        accessibilityLabel={Copy.decideAria(destDone(dest), !!ai)}
        accessibilityHint={hint}
        onPress={onFile}
        onPressIn={() => setPressed("main")}
        onPressOut={() => setPressed("none")}
        style={{
          paddingHorizontal: 14,
          justifyContent: "center",
          minHeight: 44,
          backgroundColor: ai ? t.c.accentSoft : pressed === "main" ? t.c.tint : "transparent",
        }}
      >
        <Txt
          variant={ai ? "decisionAi" : "decision"}
          tone={ai ? "accent" : quiet ? "ink2" : "ink"}
        >
          {destLabel(dest)}
        </Txt>
      </Tap>
      <View style={{ width: 1, backgroundColor: t.c.hairSoft }} />
      <Tap
        accessibilityRole="button"
        accessibilityLabel={Copy.decideReadAria(destDone(dest))}
        onPress={onFileRead}
        onPressIn={() => setPressed("read")}
        onPressOut={() => setPressed("none")}
        style={{
          width: 44,
          alignItems: "center",
          justifyContent: "center",
          minHeight: 44,
          backgroundColor: pressed === "read" ? t.c.accentSoft : "transparent",
        }}
      >
        <Icon name="check" size={13} color={pressed === "read" ? t.c.accentInk : t.c.ink3} weight={1.6} />
      </Tap>
    </View>
  );
}

/** Screened-out and spam release their whole held bag — never a subset. */
function ReleaseBar({ label, onRelease, onAskAgain }: { label: string; onRelease: (dest: Place) => void; onAskAgain: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const places: Place[] = ["ohbox", "reads", "receipts"];
  return (
    <View
      style={[
        {
          // `float`, not `panel`: this is the floating layer, and in dark the
          // two are a whole step apart — on `panel` the bar merged into the mail
          // card behind it, where black-on-black shadow cannot separate them.
          backgroundColor: t.c.float,
          borderTopLeftRadius: t.radius.panel,
          borderTopRightRadius: t.radius.panel,
          paddingHorizontal: 16,
          paddingTop: 14,
          paddingBottom: 12 + insets.bottom,
        },
        t.lift("l3"),
      ]}
    >
      <Txt variant="caption" tone="ink3">
        {label}
      </Txt>
      <Button label={Copy.askAgainLabel} onPress={onAskAgain} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
        {places.map((p) => (
          <Button key={p} label={destLabel(p)} onPress={() => onRelease(p)} />
        ))}
      </View>
    </View>
  );
}
