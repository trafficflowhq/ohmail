/**
 * THE PEOPLE THE TEXT MEANS, over the messages: a few of them (all on a press), each a row whose press makes them
 * the question's person. With `from:` or `to:` being typed, the people it names on that side. Nothing stands here
 * once a person is set, for an address typed whole (it is already the search), or where the host keeps no book.
 */
import { useRef, useState } from "react";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { peopleFor, type SearchListModel, type TypedOperator } from "@ohmail/app-logic/search";
import { displayAddress, displayAddressee } from "@ohmail/app-logic/text/idn";
import { Button, useReplacementFocus } from "@ohmail/ui/base";
import { GroupHeading, Row, Rows } from "@ohmail/ui/mail";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import type { SearchBeside } from "./beside.js";

/** How many stand before All: fewer under typed words, more for a side being typed. */
const FEW_WITH_WORDS = 3;
const FEW = 5;

export function SearchPeople({
  model,
  beside,
  open,
  words,
  sideMatches,
  onPick,
}: {
  model: SearchListModel;
  beside: SearchBeside;
  /** The operator still being typed at the field's end, or null. */
  open: TypedOperator | null;
  /** The words typed, without the operators. */
  words: string;
  /** The open side's people, ranked once for this render where the caller keeps one (Enter reads the same array). */
  sideMatches?: () => AddressBookEntry[];
  onPick: (p: AddressBookEntry, dir: "any" | "from" | "to") => void;
}) {
  const side = open !== null && (open.key === "from" || open.key === "to") ? open.key : null;
  /* The operator comes from the live field while resting comes from deferred text: a side being typed shows its
     live match, not the resting people. */
  const resting = model.resting && side === null;
  if (model.person !== null || beside.people === NONE || model.addressOnly) return null;
  if (side === null && words === "" && !resting) return null;
  const overview = new Map(model.restingPeople.map((entry) => [entry.person.address, entry]));
  const who = resting
    ? model.restingPeople
    : (side !== null && sideMatches !== undefined
        ? sideMatches()
        : peopleFor(side !== null ? open!.value : words, beside.people(), side !== null)
      ).map((person) => {
        const counted = overview.get(person.address);
        return { person, from: counted?.from ?? 0, to: counted?.to ?? 0 };
      });
  if (who.length === 0) return null;
  // The rows hold All themselves, so pressing it rerenders them alone, not the ranking above.
  return <PeopleRows who={who} side={side} resting={resting} narrowed={model.narrowed} onPick={onPick} />;
}

/** The rows and their All/Fewer toggle, over matches already built: the toggle never reads the book again. */
function PeopleRows({
  who,
  side,
  resting,
  narrowed,
  onPick,
}: {
  who: SearchListModel["restingPeople"];
  side: "from" | "to" | null;
  resting: boolean;
  /** The question is narrowed by the days, unread or a facet: the lifetime count would answer another question. */
  narrowed: boolean;
  onPick: (p: AddressBookEntry, dir: "any" | "from" | "to") => void;
}) {
  const t = useText("search");
  const [all, setAll] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  /* A refresh that drops the All button must not leave the focus on the body: the first person left takes it. */
  const replacement = useReplacementFocus(root, '[role="listitem"] [role="button"]');
  const few = resting || side !== null ? FEW : FEW_WITH_WORDS;
  // A typed match the overview never counted stays silent; the book's count is no directional total.
  const amountText = (from: number, to: number): string | undefined => {
    if (narrowed) return undefined;
    if (from > 0 && to > 0) return t("peopleBoth", { from, to });
    if (from > 0) return t("peopleFrom", { count: from });
    if (to > 0) return t("peopleTo", { count: to });
    return undefined;
  };
  const shown = all ? who : who.slice(0, few);
  const heading = side === "from" ? t("facetFrom") : side === "to" ? t("to") : t("people");
  return (
    <div className="sr-people" ref={root} onFocus={replacement.onFocus} onBlur={replacement.onBlur}>
      <GroupHeading
        count={String(who.length)}
        aside={
          who.length > few ? (
            <Button kind="quiet" size="s" expanded={all} onPress={() => setAll((was) => !was)}>
              {all ? t("fewer") : t("all")}
            </Button>
          ) : undefined
        }
      >
        {heading}
      </GroupHeading>
      <Rows listLabel={heading}>
        {shown.map((entry) => {
          const p = entry.person;
          const readable = displayAddress(p.address);
          const name = displayAddressee(p.name, p.address);
          const address = name === readable ? undefined : readable;
          const amount = amountText(entry.from, entry.to);
          return (
            <div role="listitem" key={p.address}>
              <Row
                who={name}
                address={resting ? undefined : address}
                preview={resting ? address : undefined}
                people={[{ name, address: p.address }]}
                subject=""
                amount={amount}
                onOpen={() => onPick(p, side ?? "any")}
              />
            </div>
          );
        })}
      </Rows>
    </div>
  );
}
