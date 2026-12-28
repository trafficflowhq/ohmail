/**
 * ONE PRESS SENDS A SENDER TO A PLACE: what the sender card does with its defaults (this address, a rule for future
 * mail, the mail already here moved by the rule's pass), through the card's own planner and the room's Undo window,
 * so z takes back the rule, the letters and the rows. Spam is never one press from a letter: s x, or the card.
 */
import { ScreenerAboveContext } from "../../screener/contract.js";
import { useContext } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { ConsentContext, PartitionContext } from "@ohmail/app-logic/consent";
import { NOT_DERIVED_FROM, useDemoMode, useEngineOrNull } from "@ohmail/app-logic/engine";
import { useMailboxFacts } from "@ohmail/app-logic/mail-state";
import { contactScreening, fileLetterThere, screenContact } from "@ohmail/app-logic/press";
import { placeOfFolder } from "@ohmail/app-logic/reader";
import { letterFolder, senderName } from "@ohmail/app-logic/text/format";
import { firstImportsOf } from "@ohmail/app-logic/press/consent-options";
import { isOwnSubject, RETRO_DEFAULT_ON, type ScreeningDest } from "@ohmail/app-logic/press/sender-screening";
import { PILE_KEY, PILE_VERB_KEY } from "@ohmail/app-logic/screener";
import { useFrame, useReport } from "../../frame/index.js";
import { useOwnAddresses, usePressWhereOn } from "../../frame/room.js";
import { NONE } from "../../host/index.js";
import { useText } from "../../text/index.js";
import { useLiveRecord, useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { senderSign } from "./sender-sign.js";
import { useContactWords } from "./use-contact-words.js";

/** The four places one press offers, in the Screener's order, with the Screener's own keys. */
export const ROUTE_PLACES = [
  { dest: "ohbox", key: "o", icon: "ohbox" },
  { dest: "reads", key: "r", icon: "news" },
  { dest: "receipts", key: "c", icon: "receipts" },
  { dest: "screened", key: "n", icon: "out" },
] as const satisfies readonly { dest: ScreeningDest; key: string; icon: string }[];
/** Spam, by key only: s then x. */
export const SPAM_KEY = "x";

export interface SenderRoute {
  /** One press may send this letter's sender: not one's own mail, and a sender the card can screen. */
  can(letter: EngineMessage): boolean;
  /** Where this letter's sender's mail goes now, or null where it is spread or undecided. */
  placeOf(letter: EngineMessage): ScreeningDest | null;
  /** Where this letter itself lies, as the lists show it; null where History keeps it. */
  lies(letter: EngineMessage): string | null;
  /** The sender's name as the line and the report say it. */
  nameOf(letter: EngineMessage): string;
  /** The place's word: "News", "Screened out". */
  word(dest: ScreeningDest): string;
  /** Sends the letter's sender to a place, with the card's defaults. */
  route(letter: EngineMessage, dest: ScreeningDest, navigation?: { advance(): void; restore(): void }): void;
  /** Files this letter alone where its sender's mail already goes; the sender's rule is not touched. */
  bringThere(
    letter: EngineMessage,
    dest: ScreeningDest,
    navigation?: { advance(): void; restore(): void },
  ): void;
}

/** The one-press routing for letters of this account, or null where this host has no Screener to route through. */
export function useSenderRoute(): SenderRoute | null {
  const { host } = useFrame();
  const engine = useEngineOrNull();
  const screener = useContext(ScreenerAboveContext)?.model;
  const press = usePressWhereOn();
  const consent = useContext(ConsentContext);
  const places = useContext(PartitionContext)?.consentView?.placeOf;
  const facts = useMailboxFacts();
  const ownAddresses = useOwnAddresses();
  const demo = useDemoMode();
  const report = useReport();
  const words = useContactWords();
  const s = useText("screener");
  if (!engine || !press || host.features.places.screener === NONE) return null;
  const inputOf = (letter: EngineMessage) => ({
    engine,
    press,
    consent,
    demo,
    ownAddresses,
    seedId: letter.id,
    address: letter.from.address,
    firstImports: firstImportsOf(facts),
  });
  const word = (dest: ScreeningDest) => s(PILE_KEY[dest]);
  const nameOf = senderName;
  return {
    can: (letter) =>
      Boolean(letter.from.address && engine.verbRead().get("message", letter.id)) &&
      !isOwnSubject(engine.verbRead(), letter.id, undefined, ownAddresses),
    word,
    nameOf,
    lies: (letter) => letterFolder(letter, places),
    placeOf(letter) {
      /* The sign reads the places the lists are drawn with; a press still reads the mirror afresh. */
      const read = (): ScreeningDest | null => {
        const sender = contactScreening({ ...inputOf(letter), places })?.sender;
        if (!sender) return null;
        const subject = sender.scopes.sender;
        const at = subject.ruled ?? subject.current;
        return ROUTE_PLACES.some((p) => p.dest === at) || at === "spam" ? (at as ScreeningDest) : null;
      };
      /* Rules held in an Undo window are read through the press, which the mirror's stamp does not follow; with none
         held, the press adds nothing to the reading, and the row's press and the reader's are one sign. */
      if (press.routing.planOver.current) return read();
      /* No letter's text is part of it: an open writes three, and each would read the sign again. */
      const from = [
        engine.verbRead().stampExcept(NOT_DERIVED_FROM),
        places,
        consent,
        ownAddresses,
        demo,
        facts,
      ];
      return senderSign(engine, `${letter.id}\n${letter.from.address}`, from, read);
    },
    bringThere(letter, dest, navigation) {
      const place = word(dest);
      const t = words(dest);
      fileLetterThere({
        engine,
        press,
        seedId: letter.id,
        dest,
        name: nameOf(letter),
        place,
        t,
        toast: report,
        ...navigation,
      });
    },
    route(letter, dest, navigation) {
      const translate = words(dest);
      const sentence = () =>
        translate("screening.routeReport", { sender: nameOf(letter), place: word(dest) });
      screenContact({
        ...inputOf(letter),
        dest,
        scope: "sender",
        makeRule: true,
        applyRetro: RETRO_DEFAULT_ON,
        name: nameOf(letter),
        place: word(dest),
        toast: report,
        quick: {
          /* The card can read the sentence when it draws, after any language switch: fresh words each read. */
          get sentence() {
            return sentence();
          },
          decide(id, seedMove, verified) {
            const row = screener?.waiting.find((waiting) => waiting.id === id);
            if (!row || !screener) return false;
            const offered =
              dest === "screened" && screener.unsubClaimOf(row, "sender") === "sends"
                ? row.held.map((letter) => letter.id).filter((id) => verified.includes(id))
                : [];
            screener.decide(row, dest, {
              scope: "sender",
              read: false,
              applyRetro: RETRO_DEFAULT_ON,
              ...(seedMove ? { seedMove } : {}),
              ...(offered.length ? { unsubscribeIds: offered } : {}),
              quick: {
                sentence: sentence(),
                withUnsubscribe: translate("screening.routeUnsubscribe", { sender: nameOf(letter) }),
                ...navigation,
              },
            });
            return true;
          },
          ...navigation,
        },
        t: translate,
      });
    },
  };
}

/**
 * A LIST'S ROWS SEND THEIR SENDER ELSEWHERE: the three other places in the row's hover slot (desktop), and the swipe
 * to the right's common move (phone): News from the Ohbox, the Ohbox from anywhere else.
 */
export function useRowRoutes(here: ScreeningDest | null) {
  return useRoutesOf(here, useSenderRoute());
}

/**
 * The same, for rows held while they draw the same (`memo`): one function that never changes, reading the routing
 * as it stands when a row is drawn or pressed, and whether this host routes at all, for the rows to be drawn again
 * when that turns.
 */
export function useHeldRowRoutes(here: ScreeningDest | null) {
  const routing = useSenderRoute();
  const live = useLiveRecord(routing ?? NO_ROUTE);
  const of = useRoutesOf(here, routing === null ? null : live);
  return { routable: routing !== null, routesOf: useStableCallback(of) };
}

/** A row's order: the two everyday places first, the one that puts a sender out of sight last. */
const ROW_ORDER: readonly ScreeningDest[] = ["ohbox", "receipts", "reads", "screened"];

/** Stands for no routing in the held record: never read, as `routable` is false. */
const NO_ROUTE = {} as SenderRoute;

function useRoutesOf(here: ScreeningDest | null, routing: SenderRoute | null) {
  const s = useText("screener");
  const t = useText("screening");
  const reader = useText("reader");
  return (letter: EngineMessage | null, card?: (at: HTMLElement) => void) => {
    if (!routing || !letter || !routing.can(letter)) return undefined;
    const current = here ?? routing.placeOf(letter);
    const lies = routing.lies(letter);
    const elsewhere = lies !== null && placeOfFolder(lies) !== current;
    const choices = ROW_ORDER.map((dest) => ROUTE_PLACES.find((p) => p.dest === dest)!).map((p) => ({
      id: p.dest,
      label: s(PILE_VERB_KEY[p.dest]),
      icon: p.icon,
      key: p.key,
      press: () => {
        if (p.dest !== current) routing.route(letter, p.dest);
        else if (here === null && elsewhere) routing.bringThere(letter, p.dest);
      },
    }));
    const common = choices.find((p) => p.id === (current === "ohbox" ? "reads" : "ohbox"))!;
    return {
      places: choices
        .filter((p) => p.id !== current)
        .map((p) => ({
          id: p.id,
          icon: p.id === "screened" ? ("screenout" as const) : p.icon,
          tip: t(`routeTip.${p.id}`),
          hot: p.id === "screened",
          label: `${t("moveSenderTo", { place: routing.word(p.id) })} · s ${p.key}`,
          keyHint: `s ${p.key}`,
          onPress: p.press,
        })),
      right: { ...common, label: t("moveSenderTo", { place: common.label }) },
      tray: {
        label: t("choosePlace"),
        choices: [
          ...choices,
          ...(card ? [{ label: reader("verb.more"), icon: "more" as const, press: card }] : []),
        ],
      },
    };
  };
}
