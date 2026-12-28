import { useContext, useState, type ComponentProps } from "react";
import { ContactCard } from "@ohmail/ui/mail";
import type { RulesInPlay } from "@ohmail/client-engine";
import type { Folder, RuleEntity } from "@ohmail/wire";
import { MenuItem } from "@ohmail/ui/base";
import { placeOfFolder } from "@ohmail/app-logic/reader";
import { ConsentContext } from "@ohmail/app-logic/consent";
import { useDemoMode, useEngineOrNull } from "@ohmail/app-logic/engine";
import { otherOrganizerOf, useMailboxFacts } from "@ohmail/app-logic/mail-state";
import {
  contactQuestion,
  contactScreening,
  sameQuestion,
  screenContact,
  type ContactMoving,
  type ContactQuestion,
} from "@ohmail/app-logic/press";
import { firstImportsOf } from "@ohmail/app-logic/press/consent-options";
import {
  countedOf,
  screeningOrganizerCopy,
  RETRO_DEFAULT_ON,
  SCREENING_DESTS,
  type ScreeningDest,
  type ScreeningPlace,
  type ScreeningScope,
} from "@ohmail/app-logic/press/sender-screening";
import { subjectRuleContext } from "@ohmail/app-logic/press/subject-rule";
import { isSharedDomain, PILE_KEY } from "@ohmail/app-logic/screener";
import { displayDomainLabel } from "@ohmail/app-logic/text/idn";
import { useFrame, useReport } from "../../frame/index.js";
import { useOwnAddresses, usePressWhereOn } from "../../frame/room.js";
import { NONE } from "../../host/index.js";
import { useText, type Text } from "../../text/index.js";
import { PartsContext } from "../parts.js";
import { ScreenerAboveContext } from "../../screener/contract.js";
import { useContactWords } from "./use-contact-words.js";
import { ContactDetails, type ContactOf } from "./Contact.js";
import { OthersQuestion } from "./OthersQuestion.js";
import { SubjectContact } from "./SubjectContact.js";

type Extras = Pick<
  ComponentProps<typeof ContactCard>,
  "scope" | "now" | "goes" | "rules" | "switches" | "note"
>;

export function Contact({ person, onClose }: { person: ContactOf | null; onClose: () => void }) {
  const inReader = useContext(PartsContext);
  const { host } = useFrame();
  const reader = host.features.reader;
  const Screening = reader === NONE ? undefined : reader.Screening;
  const clipboard = inReader?.copy ?? (reader === NONE ? NONE : (reader.copy ?? NONE));
  if (person && Screening) {
    return (
      <Screening key={cardKey(person)} person={person} direct={person.direct} onClose={onClose}>
        {(subjectRule, card, showAddress) => (
          <ContactDetails
            person={person}
            clipboard={clipboard}
            onClose={onClose}
            subjectRule={subjectRule}
            card={card}
            showAddress={showAddress}
          />
        )}
      </Screening>
    );
  }
  return person ? (
    <ScreeningContact key={cardKey(person)} person={person} onClose={onClose} clipboard={clipboard} />
  ) : null;
}

/** One card is one person: a slot whose name changed starts anew, so no answer is carried to another address. */
const cardKey = (person: ContactOf) => `${person.slot} ${person.address}`;

function ScreeningContact({
  person,
  onClose,
  clipboard,
}: {
  person: ContactOf;
  onClose: () => void;
  clipboard: ComponentProps<typeof ContactDetails>["clipboard"];
}) {
  const { host, commands } = useFrame();
  const engine = useEngineOrNull();
  const press = usePressWhereOn();
  const consent = useContext(ConsentContext);
  const facts = useMailboxFacts();
  const ownAddresses = useOwnAddresses();
  const demo = useDemoMode();
  const [scope, setScope] = useState<ScreeningScope>("sender");
  const [rule, setRule] = useState(true);
  const [retro, setRetro] = useState(RETRO_DEFAULT_ON);
  const [subjectOpen, setSubjectOpen] = useState(false);
  const { asked, setAsked, send } = useContactPress(person, onClose);
  const t = useText("screening");
  const s = useText("screener");
  const seedId = person.messageId;
  const input =
    seedId && engine && press && host.features.places.screener !== NONE
      ? {
          engine,
          press,
          consent,
          demo,
          ownAddresses,
          seedId,
          address: person.address,
          firstImports: firstImportsOf(facts),
        }
      : null;
  const contact = input && contactScreening(input);
  if (!input || !contact) return <ContactDetails person={person} clipboard={clipboard} onClose={onClose} />;
  const { sender, mailboxId } = contact;

  const shared = isSharedDomain(person.address);
  const scopeHere = shared || !sender.domain ? "sender" : scope;
  const model = sender.scopes[scopeHere];
  const makeRule = model.waiting || rule;
  const organizer = otherOrganizerOf(facts, new Set([mailboxId]));
  const organizerNote =
    organizer && (organizer.nobody || makeRule) ? screeningOrganizerCopy(organizer) : null;
  const placeName = (place: ScreeningPlace): string => {
    if (place === "screener") return t("placeScreener");
    if (place === "history") return t("placeHistory");
    if (place.startsWith("folder:")) return place.split("|").slice(1).join("|");
    return s(PILE_KEY[place as ScreeningDest]);
  };
  const places = SCREENING_DESTS.map((value) => ({ value, label: placeName(value) }));
  const subject =
    subjectOpen && person.onSender ? subjectRuleContext(input.engine.verbRead(), input.seedId) : null;
  if (subjectOpen && subject && subject.address.toLowerCase() === person.address.toLowerCase()) {
    const nobody = organizer?.nobody === true;
    return (
      <SubjectContact input={input} context={subject} places={places} onClose={onClose} nobody={nobody} />
    );
  }
  const applyRetro = makeRule && retro;
  const how = { ...input, scope: scopeHere, makeRule, applyRetro };
  if (asked) {
    return (
      <OthersQuestion
        question={asked.question}
        place={placeName(asked.dest)}
        address={person.address}
        onAnswer={(answer) => send(how, asked.dest, placeName(asked.dest), answer)}
        onClose={() => setAsked(null)}
      />
    );
  }
  /* Where nothing organizes the mailbox nothing moves, and the card says that instead. */
  const moving = organizer?.nobody ? null : contact.movingFor(scopeHere, makeRule, applyRetro);
  const extras = screeningExtras({
    sender,
    moving,
    inPlay: contact.rulesFor(scopeHere),
    scope: { value: scopeHere, shared, set: setScope },
    rules: { rule, setRule, retro, setRetro },
    address: person.address,
    copy: { places, placeName, t },
    openAudit: auditAction(host.features.places.address !== NONE, person.address, commands, onClose),
    onFile: (value) => {
      const dest = SCREENING_DESTS.find((dest) => dest === value);
      if (dest) send(how, dest, placeName(dest));
    },
  });
  return (
    <ContactDetails
      person={person}
      clipboard={clipboard}
      onClose={onClose}
      screening={extras}
      organizerNote={organizerNote ? t(organizerNote.key, organizerNote.values) : undefined}
      admittedNote={
        sender.rules.some(
          (r) => r.kind === "sender" && r.admittedThreadId !== undefined && r.personDecided !== true,
        )
          ? t("admittedThroughConversation")
          : undefined
      }
      subjectRule={
        person.onSender ? (
          <MenuItem icon="plus" opens="dialog" onPress={() => setSubjectOpen(true)}>
            {t("subjectRuleOpen")}
          </MenuItem>
        ) : undefined
      }
    />
  );
}

type HowPressed = Parameters<typeof contactScreening>[0] & {
  scope: ScreeningScope;
  makeRule: boolean;
  applyRetro: boolean;
};

/** A place taken on the card: the press itself, or first the question it owes about other senders' own rules. */
function useContactPress(person: ContactOf, onClose: () => void) {
  const [asked, setAsked] = useState<{ dest: ScreeningDest; question: ContactQuestion } | null>(null);
  const screener = useContext(ScreenerAboveContext)?.model;
  const report = useReport();
  const words = useContactWords();
  const send = (input: HowPressed, dest: ScreeningDest, place: string, answer?: "keep" | "remove") => {
    const { scope, applyRetro } = input;
    const question = contactQuestion({ ...input, dest });
    /* The answer is for the rules it was asked about: where they changed since, the card asks again. */
    if (question && !(answer && sameQuestion(question, asked?.question ?? null))) {
      setAsked({ dest, question });
      return;
    }
    onClose();
    screenContact({
      ...input,
      dest,
      answer,
      name: person.name,
      place,
      decide: (id, seedMove) => {
        const row = screener?.waiting.find((waiting) => waiting.id === id);
        if (!row || !screener) return false;
        const move = seedMove ? { seedMove } : {};
        screener.decide(row, dest, { read: false, scope, applyRetro, reportPending: true, ...move });
        return true;
      },
      toast: report,
      t: words(dest),
    });
  };
  return { asked, setAsked, send };
}

function auditAction(
  available: boolean,
  address: string,
  commands: ReturnType<typeof useFrame>["commands"],
  onClose: () => void,
): (() => void) | undefined {
  if (!available) return undefined;
  return () => {
    onClose();
    commands.go({ place: "address", sub: address });
  };
}

/**
 * The rules the card names while nothing is in play: at the whole domain only rules of the domain itself, because
 * a person's own rule says nothing of the others writing from there.
 */
function fallbackRules(rules: readonly RuleEntity[], scope: ScreeningScope): readonly RuleEntity[] {
  return scope === "domain" ? rules.filter((rule) => rule.kind === "domain") : rules;
}

/** One note per rule line: who the rule covers (the whole domain for a domain rule), then each term it has. */
function ruleNote(t: Text, r: RuleEntity, address: string): string {
  const parts: string[] = [];
  if (r.kind === "domain") parts.push(t("scopeDomain", { domain: displayDomainLabel(address) }));
  if (r.subjectContains) parts.push(t("ruleSubject", { term: r.subjectContains }));
  if (r.bodyContains) parts.push(t("ruleBody", { term: r.bodyContains }));
  return parts.length > 0 ? parts.join(" · ") : t("ruleAll");
}

function screeningExtras({
  sender,
  moving,
  inPlay,
  scope: { value: scopeHere, shared, set: setScope },
  rules: { rule, setRule, retro, setRetro },
  address,
  copy: { places, placeName, t },
  openAudit,
  onFile,
}: {
  sender: NonNullable<ReturnType<typeof contactScreening>>["sender"];
  moving: ContactMoving | null;
  inPlay: RulesInPlay;
  scope: { value: ScreeningScope; shared: boolean; set: (scope: ScreeningScope) => void };
  rules: {
    rule: boolean;
    setRule: (rule: boolean) => void;
    retro: boolean;
    setRetro: (retro: boolean) => void;
  };
  address: string;
  copy: {
    places: NonNullable<Extras["goes"]>["places"];
    placeName: (place: ScreeningPlace) => string;
    t: ReturnType<typeof useText>;
  };
  openAudit?: () => void;
  onFile: (value: string) => void;
}): Extras {
  const model = sender.scopes[scopeHere];
  const makeRule = model.waiting || rule;
  const count = countedOf(model);
  const current = model.current === null ? "" : placeName(model.current);
  const distribution = model.places.map(({ place, count }) =>
    t("nowSplitPart", { place: placeName(place), count }),
  );
  const ruleLines =
    inPlay.lines.length > 0 || inPlay.inside
      ? inPlay.lines.flatMap(({ rules: [rule], count }) => (rule ? [{ rule, count }] : []))
      : fallbackRules(sender.rules, scopeHere).map((rule) => ({ rule, count: null }));
  const ownPlace = (folder: Folder) =>
    placeName((placeOfFolder(folder) as ScreeningPlace | null) ?? "history");
  return {
    scope:
      shared || !sender.domain
        ? undefined
        : {
            label: t("scopeAria"),
            value: scopeHere,
            options: [
              {
                value: "sender",
                label: t("scopeAddress"),
                note: t("scopeCountOne", { count: countedOf(sender.scopes.sender) }),
              },
              {
                value: "domain",
                label: t("scopeDomain", { domain: displayDomainLabel(address) }),
                note: t("scopeCount", {
                  count: countedOf(sender.scopes.domain),
                  senders: sender.scopes.domain.placedSenders,
                }),
              },
            ],
            onChange: (value) => setScope(value === "domain" ? "domain" : "sender"),
          },
    now:
      count > 0
        ? {
            line: current ? t("nowIn", { place: current }) : t("nowSpread", { count: model.places.length }),
            description: current
              ? t("nowInWithCount", { place: current, count })
              : t("nowSplit", { count, places: distribution.join(" · ") }),
            place: current,
            all:
              scopeHere === "sender" && openAudit
                ? {
                    label: t("auditOpen"),
                    ariaLabel: t("auditOpenAria", { count }),
                    onPress: openAudit,
                  }
                : undefined,
          }
        : undefined,
    goes: {
      label: t("sectionWhere"),
      note:
        moving && moving.moves > 0
          ? t(moving.exact ? "cardMoves" : "cardMovesUpTo", { count: moving.moves })
          : undefined,
      value: model.ruled ?? model.current ?? undefined,
      places,
      onChange: onFile,
    },
    rules: [
      ...ruleLines.map(({ rule: r, count }) => ({
        detail: count === null ? undefined : t("scopeCountOne", { count }),
        place: ownPlace(r.destination),
        note: ruleNote(t, r, address),
      })),
      ...(inPlay.inside?.places ?? []).map(({ place, senders, count }) => ({
        detail: t("scopeCountOne", { count }),
        place: ownPlace(place),
        note: t("cardOwnRules", { senders }),
      })),
    ].slice(0, 3),
    note: moving && moving.stays > 0 ? t("cardStays", { count: moving.stays }) : undefined,
    switches: [
      ...(model.waiting ? [] : [{ label: t("ruleToggle"), on: rule, onChange: setRule }]),
      ...(makeRule ? [{ label: t("retroToggleAria"), on: retro, onChange: setRetro }] : []),
    ],
  };
}
