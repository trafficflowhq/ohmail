/** A sender’s place, identity, scope and advice. */
import { ShareNotice, waitingShare } from "./Share.js";
import type { ScreenerSenderDTO } from "@ohmail/wire";
import { useState, type RefObject } from "react";
import {
  PILE_KEY,
  PILE_VERB_KEY,
  suggestionWords,
  type DecisionScope,
  type ScreenerView,
} from "@ohmail/app-logic/screener";
import { displayAddress, displayAddressee, displayDomainLabel } from "@ohmail/app-logic/text/idn";
import { Button, Dot, Icon, Menu, MenuItem, Sentence as KitSentence, Slot, Tag } from "@ohmail/ui/base";
import { useText, type Text } from "../../text/index.js";
import { DeliveryLabel } from "../../place-list/DeliveryLabel.js";
import { useNoAdvice, useScreener, useScreenerBeside } from "../contract.js";
import "./sentence.css";

const chunkText = (chunks: unknown): string =>
  (Array.isArray(chunks) ? chunks : [chunks]).filter((c) => typeof c === "string").join("");

export function whoOf(sender: ScreenerSenderDTO): string {
  return displayAddressee(sender.from.name?.trim(), sender.from.address);
}

/** Who a row shows: a conversation's participants, else its sender under the row's own name. */
export function peopleOf(sender: ScreenerSenderDTO, who: string): Array<{ name: string; address: string }> {
  return (
    sender.conversation?.members.map((m) => ({ name: whoOf(m), address: m.from.address })) ?? [
      { name: who, address: sender.from.address },
    ]
  );
}

/** A conversation's participants, newest first, as its row names them. */
export function participantsOf(sender: ScreenerSenderDTO): string | null {
  return sender.conversation ? sender.conversation.members.map(whoOf).join(", ") : null;
}

export function lookalikeBrand(sender: ScreenerSenderDTO): string | undefined {
  if (sender.checked?.reason === "impersonation") return sender.checked.brand;
  if (sender.checked?.reason === "unverified") return undefined;
  return sender.ai?.reasonCode === "impersonation" ? sender.ai.reasonBrand : undefined;
}

function placeKey(segment: ScreenerView["segment"], dest: keyof typeof PILE_KEY | null, choosing: boolean) {
  if (segment !== "waiting") return segment === "screened" ? "pileScreened" : "pileSpam";
  return dest === null ? (choosing ? "place.choose" : "place.nowhere") : PILE_KEY[dest];
}

function identityOf(sender: ScreenerSenderDTO, t: Text) {
  const brand = lookalikeBrand(sender);
  return brand
    ? { icon: "warn" as const, label: t("senderCheck.chip", { brand }) }
    : sender.checked?.reason === "unverified"
      ? { icon: "ask" as const, label: t("place.notConfirmed") }
      : null;
}

export function Sentence({
  view,
  sender,
  choosing,
  shared,
  scope,
  slotAt,
  cardAt,
  scopeAt,
  onCard,
  unsubscribed,
}: {
  view: ScreenerView;
  sender: ScreenerSenderDTO;
  choosing: boolean;
  shared: boolean;
  scope: DecisionScope;
  slotAt: RefObject<HTMLButtonElement | null>;
  cardAt: RefObject<HTMLButtonElement | null>;
  scopeAt: RefObject<HTMLButtonElement | null>;
  onCard: () => void;
  unsubscribed: boolean;
}) {
  const t = useText("screener");
  const screening = useText("screening");
  const words = suggestionWords(sender, useNoAdvice());
  const model = useScreener();
  const { mailboxWord } = useScreenerBeside();
  const mailbox = sender.mailboxId ? mailboxWord(sender.mailboxId) : null;
  const waiting = view.segment === "waiting";
  const place = t(placeKey(view.segment, words.dest, choosing));
  const identity = identityOf(sender, t);
  const detection =
    view.segment === "spam" && view.open && "pinned" in view.open && !view.open.pinned
      ? sender.detection
      : undefined;
  const claim = waiting ? model.unsubClaimOf(sender, scope) : "none";
  const who = participantsOf(sender) ?? whoOf(sender);
  const pending = waiting && view.decided.some((row) => row.sender.id === sender.id);
  const share = waiting && waitingShare(sender);
  if (share)
    return (
      <div>
        <ShareNotice share={share} />
        <Button kind="quiet" size="s" opens="dialog" ref={cardAt} onPress={onCard}>
          {displayAddress(sender.from.address)}
        </Button>
      </div>
    );
  const lead = pending
    ? t("pendingSender", { who })
    : t.rich(waiting && words.dest === null && choosing ? "place.where" : "place.goes", {
        count: sender.conversation?.members.length ?? 1,
        who,
        place,
        slot: (chunks: unknown) =>
          choosing ? (
            <Slot
              nameValue
              ref={slotAt}
              kind={words.dest === null ? "none" : "fill"}
              label={t("rowMoreAria")}
              expanded={view.shown === "place"}
              onPress={() => view.show(view.shown === "place" ? null : "place")}
            >
              {chunkText(chunks)}
            </Slot>
          ) : (
            <b>{chunkText(chunks)}</b>
          ),
      });
  const delivery = mailbox ? t("place.deliveredTo", { label: mailbox }) : null;
  return (
    <div>
      <KitSentence level={2}>
        {lead}
        <Dot kind={waiting ? "hot" : "ink"} />
      </KitSentence>
      <p className="oh-text sc-sentence-tools">
        <span className="sc-identity">
          {identity ? (
            <Icon name={identity.icon} size={18} />
          ) : model.senderConfirmed?.(sender) ? (
            <Icon name="check" size={18} label={t("place.confirmed")} />
          ) : null}
          <Button kind="quiet" size="s" opens="dialog" ref={cardAt} onPress={onCard}>
            {displayAddress(sender.from.address)}
          </Button>
        </span>
        {identity ? <b>{identity.label}</b> : null}
        {choosing && !shared && !sender.conversation ? (
          <Slot
            nameValue
            ref={scopeAt}
            label={t("barScopeAria")}
            expanded={view.shown === "scope"}
            onPress={() => view.show(view.shown === "scope" ? null : "scope")}
          >
            {t(scope === "domain" ? "barScopeDomain" : "barScopeSender")}
          </Slot>
        ) : null}
        {shared && waiting ? <Tag>{t("place.perAddress")}</Tag> : null}
        {claim !== "none" ? <Tag>{t(claim === "sends" ? "unsubOffered" : "unsubIfOffered")}</Tag> : null}
        {view.segment === "screened" ? <ScreenedHistory sender={sender} /> : null}
        {unsubscribed ? <Tag>{t("place.unsubscribed")}</Tag> : null}
        {detection ? (
          <span className="sc-shelf-advice">
            {t("place.sure", { sure: detection.confidence })} · {detection.reason}
          </span>
        ) : null}
        {delivery ? <DeliveryLabel title={delivery}>{delivery}</DeliveryLabel> : null}
      </p>
      <ConversationLine view={view} sender={sender} />
      {choosing && scope === "sender" && sender.checked?.claimsOnly ? (
        <p className="oh-text">{screening("footListClaim", { brand: sender.checked.brand })}</p>
      ) : null}
      <ScopeMenu view={view} sender={sender} scope={scope} anchor={scopeAt} />
    </div>
  );
}

function ScreenedHistory({ sender }: { sender: ScreenerSenderDTO }) {
  const t = useText("screener");
  const screenedOn = sender.screenedOn ?? sender.time;
  return (
    <>
      {sender.scope === "domain" ? <Tag>{t("barScopeDomain")}</Tag> : null}
      <Tag>{t("place.heldLabel", { count: sender.held.length })}</Tag>
      {screenedOn ? (
        <Tag>{t("place.screenedOn", { band: sender.screenedOnBand ?? "day", date: screenedOn })}</Tag>
      ) : null}
    </>
  );
}

/** Several waiting people in one conversation: who they are, and the way to decide each alone. */
function ConversationLine({ view, sender }: { view: ScreenerView; sender: ScreenerSenderDTO }) {
  const t = useText("screener");
  const names = participantsOf(sender);
  if (names === null || !sender.conversation) return null;
  const key = sender.conversation.key;
  return (
    <p className="oh-text">
      {t("conversationLine", { names })}{" "}
      {view.segment === "waiting" ? (
        <Button kind="quiet" size="s" onPress={() => view.split(key)}>
          {t("conversationSplit")}
        </Button>
      ) : null}
    </p>
  );
}

/** Show the current advice and any actionable refusal. Its state follows the sender: a switch resets the fold. */
export function DecisionLines({ sender }: { sender: ScreenerSenderDTO }) {
  return <SenderDecisionLines key={sender.id} sender={sender} />;
}

function SenderDecisionLines({ sender }: { sender: ScreenerSenderDTO }) {
  const t = useText("screener");
  const rules = useText("rules");
  const [expanded, setExpanded] = useState<string | null>(null);
  const words = suggestionWords(sender, useNoAdvice());
  const learned = sender.ai?.learnedReason === "webinar" && sender.ai.reasonCode === undefined;
  if (waitingShare(sender) && sender.ai?.reasonCode === "share_link") return null;
  let reason = learned ? t("learnedWebinar") : words.reason && t(words.reason.key, words.reason.values);
  let explanation = !learned && words.why ? t(words.why.key, words.why.values) : null;
  if (!explanation && words.reason?.key === "aiWhy" && reason && reason.length > 90) {
    const first = reason.match(/^(.{0,86}?\p{L}{3}[.!?])\s+(\p{Lu}.*)$/su);
    explanation = first?.[2] ?? reason;
    reason =
      first?.[1] ??
      (expanded === sender.id
        ? null
        : reason
            .slice(0, 86)
            // A slice can cut a multi-unit character in half; a lone half shows as a broken glyph.
            .replace(/[\uD800-\uDBFF]$/, "")
            .replace(/\s+\S*$/u, "") + "…");
  }
  const summary = words.dest !== null && (
    <>
      <span className="sc-suggestion-top">
        <Icon name="spark" size={18} />
        <b>{t(PILE_KEY[words.dest])}</b>
        {words.sure !== null ? (
          <span className="sc-confidence" title={t("place.confidence")}>
            {t("place.sure", { sure: words.sure })}
          </span>
        ) : null}
        {explanation ? <span className="sc-fold">{t("aiExplain")}</span> : null}
      </span>
      {reason ? <span className="sc-brief">{reason}</span> : null}
    </>
  );
  return (
    <>
      {words.badge ? (
        <p className="oh-text sc-advice">
          <Icon name="spark" size={18} />
          <Tag>{t(words.badge)}</Tag>
        </p>
      ) : summary && explanation ? (
        <details
          onToggle={(event) => setExpanded(event.currentTarget.open ? sender.id : null)}
          className="sc-suggestion"
          aria-label={t("aiExplain")}
          key={sender.id}
        >
          <summary className="sc-summary">{summary}</summary>
          <p className="sc-explanation">{explanation}</p>
        </details>
      ) : summary ? (
        <div className="sc-suggestion sc-compact">{summary}</div>
      ) : null}
      {words.badge === "aiHoldChip" ? <p className="oh-text">{t("aiReviewLine")}</p> : null}
      {words.lines.map((line) => (
        <p key={line.key} className="oh-text">
          {line.key === "aiActRefused"
            ? t("aiActRefused", { accept: t(words.dest === null ? "rowAccept" : PILE_VERB_KEY[words.dest]) })
            : t(line.key, line.values)}
        </p>
      ))}
      {sender.inertRule ? (
        <p className="oh-text">{rules("sharedProviderInert", { domain: sender.inertRule.domain })}</p>
      ) : null}
    </>
  );
}

/** How wide a decision reaches: this sender, or everyone at the domain. */
function ScopeMenu({
  view,
  sender,
  scope,
  anchor,
}: {
  view: ScreenerView;
  sender: ScreenerSenderDTO;
  scope: DecisionScope;
  anchor: RefObject<HTMLButtonElement | null>;
}) {
  const t = useText("screener");
  return (
    <Menu
      open={view.shown === "scope"}
      onClose={() => view.show(null)}
      anchor={anchor}
      portal
      label={t("barScopeAria")}
      title={t("place.ruleFor")}
    >
      {(["sender", "domain"] as const).map((s) => (
        <MenuItem
          key={s}
          checked={scope === s}
          note={
            s === "domain" ? displayDomainLabel(sender.from.address) : displayAddress(sender.from.address)
          }
          onPress={() => {
            view.setScope(sender, s);
            view.show(null);
          }}
        >
          {t(s === "domain" ? "place.scopeDomain" : "place.scopeSender")}
        </MenuItem>
      ))}
    </Menu>
  );
}
