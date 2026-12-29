import { useContext, useEffect, useRef, type RefObject } from "react";
import { StepPastSenderContext, useListVisit } from "@ohmail/app-logic/reading";
import { PILE_VERB_KEY } from "@ohmail/app-logic/screener";
import type { ScreeningDest } from "@ohmail/app-logic/press/sender-screening";
import { placeOfFolder } from "@ohmail/app-logic/reader";
import { placeLabel } from "@ohmail/app-logic/text/format";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { Menu, MenuItem, MenuRule, isComposingKey, type IconName } from "@ohmail/ui/base";
import type { EngineMessage } from "@ohmail/wire";
import { useFrame } from "../../frame/commands.js";
import { useText } from "../../text/index.js";
import { ROUTE_PLACES, SPAM_KEY, useSenderRoute } from "../contact/route-sender.js";
import type { PlaceTrigger } from "./panel-verbs.js";

export interface PlaceMenuModel {
  readonly address: string;
  readonly heading: string;
  readonly current: ScreeningDest | null;
  readonly places: readonly { dest: ScreeningDest; label: string; icon: IconName; key: string }[];
  readonly card: string;
  choose(dest: ScreeningDest, opener?: HTMLElement | null): void;
  openCard(at: HTMLElement): void;
}

/** The sign of a place: the four a choice offers, Spam and the Screener; any other folder is a folder. */
function placeIcon(place: string | null): IconName {
  const at = ROUTE_PLACES.find((p) => p.dest === place);
  return at?.icon ?? (place === "spam" || place === "screener" ? place : "folder");
}

function shortAddress(address: string, most: number): string {
  const at = address.lastIndexOf("@");
  if (at < 1 || Array.from(address).length <= most) return address;
  const domain = address.slice(at);
  const localText = address.slice(0, at);
  /* Whole graphemes when Intl.Segmenter exists, so a combining mark stays with its letter. */
  const local =
    typeof Intl.Segmenter === "function"
      ? Array.from(
          new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(localText),
          ({ segment }) => segment,
        )
      : Array.from(localText);
  const count = Math.max(1, most - Array.from(domain).length - 1);
  return local.length <= count ? address : `${local.slice(0, count).join("")}…${domain}`;
}

/**
 * THE PLACE IN THE PILL, and its popover's model. The sign says where the letter lies, by the search row's own reading
 * (`letterFolder`): a letter in Spam is never said to be in News because its sender's mail goes there. Where the
 * sender's mail goes is the popover's: its heading, and the place it checks. A choice sends the sender with the
 * sender card's defaults; the card itself is the popover's last line.
 */
export function usePlaceMenu(
  sender: EngineMessage | null,
  onScreen: ((anchor: HTMLElement) => void) | undefined,
  phone: boolean,
  fromRow = false,
): { trigger: PlaceTrigger; menu: PlaceMenuModel } | null {
  const routing = useSenderRoute();
  const { commands, host, route } = useFrame();
  const pastSender = useContext(StepPastSenderContext);
  const visit = useListVisit(sender?.id ?? null);
  const screening = useText("screening");
  const s = useText("screener");
  if (!routing || !sender || !onScreen || !routing.can(sender)) return null;
  const current = routing.placeOf(sender);
  /* The sender as a person reads it: the domain decoded, then the local part shortened where it is long. */
  const address = displayAddress(sender.from.address);
  const name = shortAddress(address, phone ? 30 : 34);
  /* An undecided sender's pill asks for the decision; a letter in History has no folder to name. */
  const lies = current === null ? null : routing.lies(sender);
  const here = lies !== null && placeOfFolder(lies) !== current ? lies : null;
  const goes = (who: string) =>
    current === null
      ? screening("goesTo", { sender: who })
      : screening("goesToPlace", { sender: who, place: routing.word(current) });
  return {
    trigger: {
      icon: current === null ? "screener" : placeIcon(here === null ? current : placeOfFolder(here)),
      word: current === null ? screening("action") : here === null ? routing.word(current) : placeLabel(here),
      /* The action, with the address whole: the name may shorten it. */
      tooltip: goes(address),
      /* The name says the word on the button too, where the letter lies elsewhere. */
      name:
        current === null || here === null
          ? goes(name)
          : screening("liesAndGoesTo", {
              here: placeLabel(here),
              sender: name,
              place: routing.word(current),
            }),
    },
    menu: {
      address,
      heading: screening("goesTo", { sender: name }),
      current,
      places: ROUTE_PLACES.map((p) => ({ ...p, label: s(PILE_VERB_KEY[p.dest]) })),
      card: screening("screeningFor", { sender: name }),
      choose: (dest, opener) => {
        /* The checked place is the sender's already: a letter lying elsewhere is brought there, by itself. */
        if (dest === current && here === null) return;
        /* A single letter moves alone; a rule change walks the sender past, as before. */
        const single = dest === current;
        const press = single ? routing.bringThere : routing.route;
        const frame = opener?.closest(".fr-frame");
        let after: string | undefined;
        press(
          sender,
          dest,
          fromRow
            ? undefined
            : {
                advance() {
                  if (!phone && pastSender && (!single || !visit))
                    pastSender(sender, (id) => commands.open(id), single ? "letter" : "sender");
                  else if (!phone && visit && !visit.step.down.disabled) visit.step.down.run();
                  else commands.open(null);
                  after = host.device.address.read();
                  if (!phone && frame) refocusPlace(frame, () => host.device.address.read() === after);
                },
                restore() {
                  if (host.device.address.read() === after) commands.go({ ...route, open: sender.id });
                },
              },
        );
      },
      openCard: onScreen,
    },
  };
}
function refocusPlace(frame: Element, stillHere: () => boolean) {
  const doc = frame.ownerDocument;
  doc.defaultView?.requestAnimationFrame(() => {
    if (!stillHere() || (doc.activeElement !== doc.body && !doc.activeElement?.closest(".rd-stop"))) return;
    const next = [...frame.querySelectorAll<HTMLButtonElement>('.rd-stop [data-id="place"]')].find(
      (el) => el.getClientRects().length,
    );
    next?.focus({ preventScroll: true });
  });
}

const CARD_KEY = "s";

/**
 * THE PLACE'S POPOVER, upward from the pill: whose mail, the four places with their keys (the current one checked),
 * and the sender card. o r c n choose, x is Spam, s opens the card; nothing moves mail but a choice.
 */
export function PlaceMenu({
  place,
  open,
  anchor,
  close,
  armed = false,
}: {
  place: PlaceMenuModel;
  open: boolean;
  armed?: boolean;
  anchor: RefObject<HTMLElement | null>;
  close: () => void;
}) {
  const first = useRef<HTMLButtonElement | null>(null);
  const dismiss = useRef(close);
  dismiss.current = close;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function armTimer() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => dismiss.current(), 3000);
  }
  useEffect(() => {
    if (open && armed) armTimer();
    return () => clearTimeout(timer.current);
  }, [armed, open]);
  const choose = (dest: ScreeningDest) => {
    close();
    place.choose(dest, anchor.current);
  };
  return (
    <Menu
      open={open}
      onClose={close}
      anchor={anchor}
      label={place.heading}
      title={place.heading}
      titleHint={place.address}
      toolbarMenu={Boolean(anchor.current?.closest(".oh-actionpanel-bar"))}
      initialFocusOnTouch
      anchored
      fit="beside"
      upFrom={anchor.current?.closest(".oh-actionpanel-bar") ?? undefined}
      up
      right
      avoidReport
      initialFocus={first}
      onKey={(e) => {
        // A composing key belongs to the input method: keep it, route nothing, skip the toolbar fallback.
        if (isComposingKey(e.nativeEvent)) return true;
        if (armed) armTimer();
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
        const key = e.key.toLowerCase();
        const hit = place.places.find((p) => p.key === key);
        if (!hit && key !== SPAM_KEY && key !== CARD_KEY) return false;
        e.preventDefault();
        /* A held key is one press: consume the repeats, act only on the first. */
        if (e.repeat) return true;
        if (hit || key === SPAM_KEY) {
          choose(hit ? hit.dest : "spam");
          return true;
        }
        const at = anchor.current;
        close();
        if (at) place.openCard(at);
        return true;
      }}
    >
      {place.places.map((p) => (
        <MenuItem
          key={p.dest}
          ref={
            p.dest === place.current || (place.current === null && p === place.places[0]) ? first : undefined
          }
          icon={p.icon}
          checked={p.dest === place.current}
          keyHint={p.key}
          shortcut={p.key}
          onPress={() => choose(p.dest)}
        >
          {p.label}
        </MenuItem>
      ))}
      <MenuRule />
      <MenuItem
        opens="dialog"
        icon="screener"
        shortcut={CARD_KEY}
        onPress={() => {
          const at = anchor.current;
          close();
          if (at) place.openCard(at);
        }}
      >
        {place.card}
      </MenuItem>
    </Menu>
  );
}
