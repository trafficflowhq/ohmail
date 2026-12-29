/**
 * SEARCH'S LIST: its head with the field and what narrows the results, then its own scroller with the people the
 * text means, the one list of results and what was searched, or what an empty answer says. Drawn from the model above
 * it; nothing here decides. Near the scroller's end the next page is asked, and past a walk's bound the person's
 * scroll looks further.
 *
 * Where the host's server takes a person, unread and the days, what is typed as an operator becomes its filter once a
 * space finishes it (`from:` and `to:` a person, `in:` a place the answer counted, `has:` files, `is:unread`) and
 * leaves the field; one met inside the words stays words. Elsewhere it is searched as words.
 */
import type { EngineMessage } from "@ohmail/wire";
import { Button, useReplacementFocus } from "@ohmail/ui/base";
import { quickSearchFromName, useQuickSearchFrom } from "../place-list/QuickFind.js";
import { useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type UIEvent } from "react";
import type { AddressBookEntry } from "@ohmail/client-engine";
import { useFocusFollows } from "@ohmail/app-logic/keys";
import { displayAddressee } from "@ohmail/app-logic/text/idn";
import { pageModal } from "@ohmail/app-logic/session/modal-gate";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import {
  justFinished,
  onePersonMeant,
  PAGE_AHEAD_PX,
  parseOperators,
  peopleFor,
  sharesName,
  useSearchModel,
  withoutOperator,
  type SearchListModel,
  type SearchPerson,
  type TypedOperator,
} from "@ohmail/app-logic/search";
import { ListLine, ListHead, Sheet } from "@ohmail/ui/mail";
import { useFrame, useSearchPosition, type SearchPosition } from "../frame/commands.js";
import type { PaneProps } from "../frame/contract.js";
import { isCalendarPlace } from "../frame/product.js";
import { ProductSwitch } from "../frame/ProductSwitch.js";
import { fragmentOf, routeOf } from "../frame/route.js";
import { NONE } from "../host/index.js";
import { useLocale, useText } from "../text/index.js";
import { useSearchBeside, type SearchBeside } from "./beside.js";
import { SearchEmpty } from "./SearchEmpty.js";
import { SearchField } from "./SearchField.js";
import { SearchFilters } from "./SearchFilters.js";
import { SearchPersonRow, SearchRefine } from "./SearchNarrow.js";
import { SearchPeople } from "./SearchPeople.js";
import { SearchResults } from "./SearchResults.js";
import { SearchEvents } from "./SearchEvents.js";
import { SearchVerdictLine } from "./SearchVerdictLine.js";
import { saidOf } from "./verdict-words.js";
import "./search.css";

import { MailSelectionFoot } from "../place-list/MailSelectionFoot.js";
import { useRowContact } from "../place-list/use-row-contact.js";
import { listHasKeys, useRowSelection } from "../place-list/use-row-selection.js";
import { distanceOf } from "./folder-word.js";

/** What a finished operator does as its filter, or null where it names none (it is then searched as words). */
function actOf(op: TypedOperator, model: SearchListModel, beside: SearchBeside): (() => void) | null {
  const value = op.value.toLowerCase();
  switch (op.key) {
    case "is":
      return value === "unread" ? () => model.setUnread(true) : null;
    case "has": {
      const files = model.facets.find((g) => g.group === "refine")?.items[0];
      if (!files || !["attachment", "attachments", "file", "files"].includes(value)) return null;
      return () => void (!files.pressed && model.pick(files.pick));
    }
    case "in": {
      const items = model.facets.find((g) => g.group === "folder")?.items ?? [];
      /* The nearest spelling wins; among equally near ones, the first in the inventory keeps its place. */
      let place: (typeof items)[number] | null = null;
      let nearest = 5;
      for (const it of items) {
        if (it.pick.group !== "folder") continue;
        let far = distanceOf(beside.words.placeOfFolder(it.pick.key), op.value);
        if (op.value.includes("/") && it.pick.raw !== null) {
          far = Math.min(far, distanceOf(it.pick.raw, op.value));
        }
        if (far < nearest) {
          nearest = far;
          place = it;
        }
      }
      if (!place) return null;
      return () => void (!place.pressed && model.pick(place.pick));
    }
    case "from":
    case "to": {
      if (model.person !== null || beside.people === NONE) return null;
      /* Only where exactly one person is meant: two of one name, or several at the nearest, are listed instead. */
      const p = onePersonMeant(op.value, beside.people());
      if (!p) return null;
      const dir = op.key;
      return () => model.setPerson({ address: p.address, name: p.name === "" ? null : p.name, dir });
    }
  }
}

/**
 * The person set, as their control names them: by address where the book holds another of that name. Read once per
 * person set, never per key.
 */
function useNamed(person: SearchPerson | null, book: SearchBeside["people"]): string | null {
  return useMemo(() => {
    if (person === null) return null;
    const shared = person.name !== null && book !== NONE && sharesName(person, book());
    return displayAddressee(shared ? null : person.name, person.address);
  }, [person, book]);
}

function fieldActions(model: SearchListModel, beside: SearchBeside, people: boolean) {
  /* Only the operator a space has just finished acts (one token, read back from the end): an operator inside the words,
     a second one pasted with it among them, stays words. */
  const typed = (q: string) => {
    const op = people ? justFinished(q) : null;
    if (op === null) return model.type(q);
    const act = actOf(op, model, beside);
    if (act !== null) {
      model.type(withoutOperator(q, op));
      act();
      return;
    }
    /* A from: or to: that names people, but not exactly one, stays open (its space not taken): they are listed. */
    model.type(meansPeople(op) ? q.trimEnd() : q);
  };
  const meansPeople = (op: TypedOperator): boolean =>
    (op.key === "from" || op.key === "to") &&
    model.person === null &&
    beside.people !== NONE &&
    peopleFor(op.value, beside.people()).length > 0;
  const typing = people ? parseOperators(model.query) : null;
  const open = typing?.open ?? null;
  const side = open !== null && (open.key === "from" || open.key === "to") ? open.key : null;
  /* The open side's people, ranked once for this render — Enter takes the first of this very array, so a
     second ranking under a clock that moved after the draw cannot pick a different one. */
  let shownSide: AddressBookEntry[] | undefined;
  const sideMatches = (): AddressBookEntry[] => {
    if (side === null || model.person !== null || beside.people === NONE) return [];
    return (shownSide ??= peopleFor(open!.value, beside.people()));
  };
  const pickPerson = (p: AddressBookEntry, dir: "any" | "from" | "to") => {
    model.setPerson({ address: p.address, name: p.name === "" ? null : p.name, dir });
    /* An operator being typed leaves the field; words that meant the person leave with it. */
    model.type(typing?.open ? withoutOperator(model.query, typing.open) : "");
    model.boxRef.current?.focus();
  };
  /* Enter with a `from:` or `to:` being typed takes the first person it names (as the people over the messages list
     them); else it asks the question at once. True only after a person was picked, so the field can swallow the key
     and the registry never also runs its own Enter binding on the same press. */
  const enter = (): boolean => {
    const first = side !== null ? sideMatches()[0] : undefined;
    if (side !== null && first !== undefined) {
      pickPerson(first, side);
      return true;
    }
    model.submit();
    return false;
  };
  return { typed, pickPerson, enter, typing, sideMatches };
}

export function useSearchResultFocus(
  openId: string | null,
  beside: boolean,
  scrollerRef: SearchListModel["scrollerRef"],
  boxRef: SearchListModel["boxRef"],
): ReturnType<typeof useReplacementFocus> {
  const previousOpen = useRef(openId);
  useLayoutEffect(() => {
    const before = previousOpen.current;
    previousOpen.current = openId;
    const scroller = scrollerRef.current;
    if (before === openId || !scroller) return;
    /* A dialog on screen owns the focus: moving it to a row behind would land it outside the dialog. */
    if (pageModal(scroller.ownerDocument) !== null) return;
    const rowOf = (id: string) =>
      Array.from(scroller.querySelectorAll<HTMLElement>("[data-hit]"))
        .find((hit) => hit.dataset.hit === id)
        ?.querySelector<HTMLElement>(":is(.oh-row-open, .oh-row[tabindex])");
    // The row the list marks as the open one: its id may be the matching letter, not the open one.
    const currentRow = () =>
      scroller.querySelector<HTMLElement>(".sr-hit[aria-current] :is(.oh-row-open, .oh-row[tabindex])");
    const focused = scroller.ownerDocument.activeElement;
    // Focus inside the whole list — the filter header or the results — stays put.
    const list = scroller.closest<HTMLElement>("[data-filter-list]") ?? scroller;
    const inside = focused !== scroller && list.contains(focused);
    if (openId === null && before !== null && focused !== boxRef.current && !inside) {
      (rowOf(before) ?? currentRow() ?? boxRef.current)?.focus({ preventScroll: true });
    } else if (openId !== null && beside) {
      if (focused === boxRef.current || (before !== null && focused === rowOf(before))) {
        (rowOf(openId) ?? currentRow())?.focus({ preventScroll: true });
      }
    }
  }, [openId, beside, scrollerRef, boxRef]);
  /* The walk's press hands its place to the scroller when its line unmounts; a dialog keeps the focus. */
  const hold = useReplacementFocus(scrollerRef, (host) =>
    pageModal(host.ownerDocument) === null ? host : undefined,
  );
  const keeps = (event: FocusEvent): void => {
    const press = event.target;
    if (!(press instanceof HTMLElement)) return;
    if (event.currentTarget.contains(press) && press.matches(".oh-listline button")) hold.onFocus(event);
  };
  return { onBlur: hold.onBlur, onFocus: keeps };
}

const samePlace = (a: Omit<SearchPosition, "top">, b: Omit<SearchPosition, "top">) =>
  a.address === b.address && a.query === b.query && a.sort === b.sort;

/**
 * WHERE SEARCH STOOD WHEN CALENDAR WAS OPENED: the list's offset and the result under the cursor, kept as the person
 * scrolls and moves, never read off the list as it goes (another copy of the list may stand hidden beside it). On the
 * way back from Calendar to the same question, the offset is put back once the results are there.
 */
function useReturningSearchPosition(
  model: SearchListModel,
  route: PaneProps["route"],
): { readonly cancel: () => void; readonly keep: (scroller: HTMLElement) => void } {
  const { host, previousProduct } = useFrame();
  const deviceAddress = host.device.address;
  const memory = useSearchPosition();
  const pending = useRef(previousProduct === "cal" ? memory.current : null);
  const { scrollerRef, query, sort, length, found, listing } = model;
  const verdict = model.verdict.kind;
  const address = fragmentOf(route);
  const slot = model.cursor < 0 ? null : model.slotAt(model.cursor);
  const hit = slot?.kind === "hit" ? slot.hit.message.id : null;
  const here = useRef({ address, query, sort, hit });
  here.current = { address, query, sort, hit };
  const nearEnd = useStableCallback(model.nearEnd);

  useLayoutEffect(() => {
    if (pending.current === null) memory.current = null;
    return () => {
      memory.current = isCalendarPlace(routeOf(deviceAddress.read()).place)
        ? (pending.current ?? memory.current)
        : null;
    };
  }, [deviceAddress, memory]);

  /* The same question keeps its offset while a letter opens and closes beside it, or the cursor moves. */
  useLayoutEffect(() => {
    // A position still waiting to be put back belongs to its question: another one lets it go, and is kept instead.
    if (pending.current !== null && pending.current.query === query) return;
    pending.current = null;
    const was = memory.current;
    const kept = was !== null && was.query === query && was.sort === sort;
    memory.current = { ...here.current, top: kept ? was.top : 0 };
  }, [hit, address, query, sort, memory]);

  useLayoutEffect(() => {
    const saved = pending.current;
    if (!saved) return;
    // Another question lets the position go; the address or the order may still be settling as the list mounts.
    if (saved.query !== query) pending.current = null;
    if (!samePlace(saved, { address, query, sort })) return;
    const scroller = scrollerRef.current;
    if (!scroller || found === 0 || verdict === "searching" || verdict === "unfinished") return;
    scroller.scrollTop = saved.top;
    // A position beyond the first page needs more results before the browser can reach it.
    if (listing === "store" && scroller.scrollTop < saved.top - 1) nearEnd();
    else pending.current = null;
  }, [address, query, sort, length, found, listing, verdict, scrollerRef, nearEnd]);

  const keep = (scroller: HTMLElement): void => {
    if (pending.current === null) memory.current = { ...here.current, top: scroller.scrollTop };
  };
  return { cancel: () => void (pending.current = null), keep };
}

const NO_LETTERS: readonly EngineMessage[] = [];
const capital = (place: string) => place[0]!.toUpperCase() + place.slice(1);

/** Opened from a list's field: the way back names that list, a folder by its own name. */
function SearchBack({ from, onPress }: { from: string; onPress: () => void }) {
  const t = useText("search");
  const [name] = useState(quickSearchFromName);
  return (
    <Button kind="quiet" size="s" icon="back" label={t(`backTo${capital(from)}`, { name })} onPress={onPress}>
      {t(`backLabel${capital(from)}`, { name })}
    </Button>
  );
}

export function SearchList({ route, plan }: PaneProps) {
  const model = useSearchModel();
  const from = useQuickSearchFrom();
  const { commands } = useFrame();
  const beside = useSearchBeside();
  const selection = useRowSelection(beside.selection?.rows ?? NO_LETTERS, {
    scope: model.text,
    cursor: model.cursorId,
    moveTo: model.stand,
    keys: beside.selection !== undefined && listHasKeys({ plan, route }),
  });
  const contact = useRowContact();
  const t = useText("search");
  const locale = useLocale();
  const { scrollerRef } = model;
  const root = useRef<HTMLDivElement>(null);
  useFocusFollows(root, { enter: false });
  const resultFocus = useSearchResultFocus(route.open, plan.columns === 2, scrollerRef, model.boxRef);
  const position = useReturningSearchPosition(model, route);
  const people = model.searchBy === "people";
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    position.keep(el);
    if (el.scrollTop + el.clientHeight < el.scrollHeight - PAGE_AHEAD_PX) return;
    model.nearEnd();
  };
  const { typed, pickPerson, enter, typing, sideMatches } = fieldActions(model, beside, people);
  const named = useNamed(model.person, beside.people);
  const said = saidOf(model, t, locale);
  const asked = model.text !== "" || model.narrowed;
  const meant =
    typing !== null ? (
      <SearchPeople
        model={model}
        beside={beside}
        open={typing.open}
        words={typing.words}
        key={model.query}
        sideMatches={sideMatches}
        onPick={pickPerson}
      />
    ) : null;
  const body = !asked ? (
    <div
      className={model.resting ? "sr-resting" : undefined}
      data-address-rows={model.resting ? "" : undefined}
    >
      {meant}
      {model.resting && model.mailboxTotal !== null ? (
        <ListLine>{t("mailboxTotal", { count: model.mailboxTotal })}</ListLine>
      ) : null}
    </div>
  ) : model.length === 0 || (model.found === 0 && !model.awaitingTagRows) ? (
    <>
      {meant}
      <SearchEmpty model={model} beside={beside} lines={said.lines} />
    </>
  ) : (
    <>
      {meant}
      <SearchResults
        model={model}
        beside={beside}
        openId={route.open}
        count={said.count}
        selection={beside.selection ? selection : undefined}
        contact={beside.selection ? contact : undefined}
      />
      <SearchEvents beside={beside} text={model.text} />
      <SearchVerdictLine model={model} lines={said.lines} />
    </>
  );
  return (
    <div className="sr-list" data-filter-list="" data-people={people ? "" : undefined} ref={root}>
      <ListHead
        title={t("title")}
        lead={plan.rail === "dock" ? <ProductSwitch kind="round" /> : undefined}
        aside={from === null ? undefined : <SearchBack from={from} onPress={commands.closeSearch} />}
        below={
          <div className="sr-below" data-filter-stack="">
            <SearchField
              model={model}
              onType={typed}
              onEnter={enter}
              named={named}
              focusOnMount={route.open === null && plan.pointer !== "coarse"}
            />
            <div className="sr-strip" data-filter-strip="">
              {people ? <SearchPersonRow model={model} beside={beside} /> : null}
              <SearchFilters
                model={model}
                beside={beside}
                more={people ? <SearchRefine model={model} /> : null}
              />
            </div>
          </div>
        }
      />
      <div
        className={asked ? "sr-scroll" : "sr-scroll sr-blank"}
        ref={(el) => void (scrollerRef.current = el)}
        tabIndex={-1}
        {...resultFocus}
        onScroll={onScroll}
        onWheel={position.cancel}
        onPointerDown={position.cancel}
        onKeyDown={position.cancel}
      >
        {plan.device === "phone" ? <Sheet kind="plain">{body}</Sheet> : body}
      </div>
      <MailSelectionFoot selection={selection} verbs={beside.selection?.verbs} />
      {contact.card}
    </div>
  );
}
