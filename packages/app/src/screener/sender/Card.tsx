/**
 * THE SENDER'S CARD: who it is, how wide a decision reaches, and where their mail goes. Taking a place is the
 * decision itself, through the view's `decide`, with the reach the card shows; it moves no mail before that press.
 * An install that may not decide shows who it is and nothing to choose.
 */
import { waitingShare, ShareNotice, ShareChoices } from "./Share.js";
import type { ScreenerSenderDTO } from "@ohmail/wire";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { RETRO_DEFAULT_ON } from "@ohmail/app-logic/press/sender-screening";
import {
  DECISION_KEY,
  DECISION_ORDER,
  isSharedDomain,
  PILE_VERB_KEY,
  refused,
  senderCheckSentence,
  suggestionWords,
  type DecisionDestination,
  type ScreenerView,
} from "@ohmail/app-logic/screener";
import { displayAddress, displayDomainLabel } from "@ohmail/app-logic/text/idn";
import { MenuItem, Tag } from "@ohmail/ui/base";
import { formatRecipientLine } from "@ohmail/app-logic/writing/compose-from";
import { ContactCard } from "@ohmail/ui/mail";
import { useText } from "../../text/index.js";
import { useNoAdvice, useScreener } from "../contract.js";
import { useFrame } from "../../frame/commands.js";
import { NONE } from "../../host/index.js";
import { copyOnce } from "../../host/clipboard.js";
import { IdentityNotice } from "./IdentityNotice.js";
import { lookalikeBrand, whoOf } from "./Sentence.js";

export interface CardActions {
  subject?: ReactNode;
  seeAll?: () => void;
}

interface CardProps {
  view: ScreenerView;
  sender: ScreenerSenderDTO;
  anchor: RefObject<Element | null>;
  /** A waiting sender this install may decide. */
  choosing: boolean;
  actions?: CardActions;
}

export function Card(props: CardProps) {
  if (props.view.shown !== "card") return null;
  const share = props.view.segment === "waiting" && waitingShare(props.sender);
  return share ? (
    <ShareCard key={props.sender.id} {...props} share={share} />
  ) : (
    <OpenCard key={props.sender.id} {...props} />
  );
}

function ShareCard({
  view,
  sender,
  anchor,
  choosing,
  share,
}: CardProps & { share: NonNullable<ScreenerSenderDTO["share"]> }) {
  const t = useText("screener");
  const screening = useText("screening");
  const { role } = useScreener();
  const may = choosing && !refused(role);
  const address = sender.from.address;
  const close = () => view.show(null);
  return (
    <ContactCard
      open
      portal
      onClose={close}
      anchor={anchor}
      label={t("place.keyCard")}
      closeWhenFull={screening("auditClose")}
      person={{ name: share.service, address: displayAddress(address) }}
      notice={<ShareNotice share={share} />}
    >
      {may ? <ShareChoices share={share} view={view} /> : null}
    </ContactCard>
  );
}

/** The refusal sentence under the sender notice, only when a copy is offered and one failed. */
function CopyNotice({ failed, offered }: { failed: boolean; offered: boolean }) {
  const message = useText("message");
  if (!offered) return null;
  return (
    <div className="oh-text" role="status">
      {failed ? message("copyAddressFailed") : null}
    </div>
  );
}

function OpenCard({ view, sender, anchor, choosing, actions }: CardProps) {
  const t = useText("screener");
  const screening = useText("screening");
  const message = useText("message");
  const { host } = useFrame();
  const [applyRetro, setApplyRetro] = useState(RETRO_DEFAULT_ON);
  const model = useScreener();
  const { role } = model;
  const may = choosing && !refused(role);
  const shared = isSharedDomain(sender.from.address);
  const scope = shared ? "sender" : view.scopeOf(sender);
  const domainFiled = view.segment === "waiting" && scope === "domain";
  const proposed = suggestionWords(sender, useNoAdvice()).dest;
  const domainSenders = may && !shared ? (model.domainWaitingCount?.(sender) ?? null) : null;
  const others = domainSenders === null ? null : model.reachOf(sender, "domain").others;
  const domainCount =
    others !== null && domainSenders === others.length + 1
      ? screening("scopeCount", {
          count: sender.held.length + others.reduce((sum, other) => sum + other.count, 0),
          senders: domainSenders,
        })
      : undefined;
  const place =
    view.segment === "waiting"
      ? screening("placeScreener")
      : t(view.segment === "screened" ? "pileScreened" : "pileSpam");
  const clipboard = host.features.reader === NONE ? NONE : (host.features.reader.copy ?? NONE);
  const close = () => view.show(null);
  const address = sender.from.address;
  const claim = lookalikeBrand(sender);
  const [copyFailed, setCopyFailed] = useState(false);
  const pendingCopy = useRef<{ text: string } | null>(null);
  useLayoutEffect(() => {
    setCopyFailed(false);
    return () => void (pendingCopy.current = null);
  }, [address]);
  return (
    <ContactCard
      open
      portal
      onClose={close}
      anchor={anchor}
      label={t("place.keyCard")}
      closeWhenFull={screening("auditClose")}
      onKey={may ? (event) => placeKey(event, view, applyRetro) : undefined}
      person={{ name: whoOf(sender), address: displayAddress(sender.from.address) }}
      copy={
        clipboard === NONE
          ? undefined
          : {
              label: message("copyAddress"),
              onPress: () => {
                setCopyFailed(false);
                void copyOnce(pendingCopy, address, clipboard, (ok) => (ok ? close() : setCopyFailed(true)));
              },
            }
      }
      notice={
        <>
          <SenderNotice sender={sender} claim={claim} shared={shared} />
          <CopyNotice failed={copyFailed} offered={clipboard !== NONE} />
        </>
      }
      scope={
        may && !shared
          ? {
              label: screening("scopeAria"),
              value: scope,
              options: [
                {
                  value: "sender",
                  label: screening("scopeAddress"),
                  note: screening("scopeCountOne", { count: sender.held.length }),
                },
                {
                  value: "domain",
                  label: screening("scopeDomain", { domain: displayDomainLabel(address) }),
                  note: domainCount,
                },
              ],
              onChange: (value) => view.setScope(sender, value === "domain" ? "domain" : "sender"),
            }
          : undefined
      }
      now={{
        line: screening("cardNowIn", { place }),
        place,
        all: { label: screening("cardSeeAll"), onPress: actions?.seeAll ?? close },
      }}
      switches={
        may
          ? [
              {
                label: domainFiled ? screening("cardExistingFiled") : screening("cardExisting"),
                ariaLabel: domainFiled ? screening("cardExistingFiled") : screening("retroToggleAria"),
                on: applyRetro,
                onChange: setApplyRetro,
              },
            ]
          : undefined
      }
      goes={
        may
          ? {
              label: t("place.goesLabel"),
              value: proposed ?? undefined,
              places: DECISION_ORDER.map((dest) => ({ value: dest, label: t(PILE_VERB_KEY[dest]) })),
              onChange: (value) => view.decide(value as DecisionDestination, false, applyRetro),
            }
          : undefined
      }
    >
      {host.features.places.write !== NONE || host.features.places.address !== NONE || actions?.subject ? (
        <CardWays sender={sender} close={close}>
          {actions?.subject}
        </CardWays>
      ) : null}
    </ContactCard>
  );
}

/** The letter after `s`: the place it names, as in every other place of the app. */
function placeKey(event: KeyboardEvent, view: ScreenerView, applyRetro: boolean | undefined): boolean {
  const dest = DECISION_ORDER.find((place) => DECISION_KEY[place] === event.key);
  if (
    dest === undefined ||
    event.repeat ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey
  )
    return false;
  event.preventDefault();
  view.decideByKey(dest, false, applyRetro);
  return true;
}

function CardWays({
  sender,
  close,
  children,
}: {
  sender: ScreenerSenderDTO;
  close: () => void;
  children: ReactNode;
}) {
  const { host, commands } = useFrame();
  const message = useText("message");
  const address = sender.from.address;
  return (
    <>
      {host.features.places.write !== NONE ? (
        <MenuItem
          icon="write"
          onPress={() => {
            const recipient = formatRecipientLine([{ name: sender.from.name, address }]);
            close();
            commands.write({ to: [recipient], cc: [], bcc: [], subject: "", body: "" });
          }}
        >
          {message("write")}
        </MenuItem>
      ) : null}
      {host.features.places.address !== NONE ? (
        <MenuItem
          icon="go"
          onPress={() => {
            close();
            commands.go({ place: "address", sub: address });
          }}
        >
          {message("contactAllMail")}
        </MenuItem>
      ) : null}
      {children}
    </>
  );
}

function SenderNotice({
  sender,
  claim,
  shared,
}: {
  sender: ScreenerSenderDTO;
  claim: string | undefined;
  shared: boolean;
}) {
  const t = useText("screener");
  return (
    <>
      {sender.checked ? <IdentityNotice>{senderCheckSentence(t, sender.checked)}</IdentityNotice> : null}
      {claim || shared ? (
        <div className="sc-sentence-tools">
          {claim ? <Tag>{t("senderCheck.chip", { brand: claim })}</Tag> : null}
          {shared ? (
            <>
              <Tag>{t("place.sharedProvider")}</Tag>
              <Tag>{t("place.perAddress")}</Tag>
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
