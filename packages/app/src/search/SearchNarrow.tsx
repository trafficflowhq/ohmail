/**
 * WHO, THEN WHAT, where the host's server takes them: From and To, each opening the people to pick from (once a
 * person is set, the switch Both / From / To in their place), then Unread and the days beside the answer's own
 * filters. Each is a new question, asked at once; a press again takes one off.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SearchSender } from "@ohmail/wire";
import {
  ADDRESS_QUERY,
  orderedSearchDates,
  peopleFor,
  shortCivilDateStamp,
  type SearchDates,
  type SearchListModel,
  type SearchPerson,
} from "@ohmail/app-logic/search";
import {
  civilDay,
  DATE_WINDOWS,
  datesOf,
  dateWindowOf,
  type DateWindow,
} from "@ohmail/app-logic/search/dates";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { Button, Field, Menu, MenuItem, MenuNote, MenuRule, Seg, useSaidOnArrival } from "@ohmail/ui/base";
import { DayField } from "../calendar/DayField.js";
import { useFrame } from "../frame/commands.js";
import { DialogChoices } from "../frame/DialogChoices.js";
import { NONE } from "../host/index.js";
import { useLocale, useText, type Text } from "../text/index.js";
import type { SearchBeside } from "./beside.js";

/** Each window's name in the catalogue. */
const DATE_WORDS: Readonly<Record<DateWindow, string>> = {
  week: "dateWeek",
  month: "dateMonth",
  year: "dateYear",
};

/** At most this many people stand in a From or To menu. */
const MENU_PEOPLE = 40;

/** Lowercased address for comparing: the domain half in NFC, the prefix before the last @ left alone. */
function addressKey(spelling: string): string {
  const at = spelling.lastIndexOf("@");
  if (at < 0) return spelling.normalize("NFC");
  return spelling.slice(0, at + 1) + spelling.slice(at + 1).normalize("NFC");
}

/** Who: From and To, each opening the people to pick from; once a person is set, their side as a switch. */
export function SearchPersonRow({ model, beside }: { model: SearchListModel; beside: SearchBeside }) {
  const t = useText("search");
  const person = model.person;
  /* A keyboard pick (Enter or a click with no pointer behind it) must land the keyboard back in the search field:
     the menu unmounts, so focus falls to the body. Set here, spent on the next commit. */
  const landed = useRef(false);
  useLayoutEffect(() => {
    if (!landed.current) return;
    landed.current = false;
    const doc = model.boxRef.current?.ownerDocument;
    if (person !== null && doc !== undefined && doc.activeElement === doc.body) {
      model.boxRef.current?.focus({ preventScroll: true });
    }
  });
  if (person !== null)
    return (
      <Seg
        label={t("direction")}
        options={[
          { value: "any", label: t("both") },
          { value: "from", label: t("facetFrom") },
          { value: "to", label: t("to") },
        ]}
        value={person.dir}
        onChange={(dir) => model.setPerson({ ...person, dir })}
      />
    );
  if (beside.people === NONE) return null;
  const people = beside.people;
  const take = (p: Pick<SearchSender, "address" | "name">, dir: SearchPerson["dir"], keyboard: boolean) => {
    if (keyboard) landed.current = true;
    model.setPerson({ address: p.address, name: p.name === "" ? null : p.name, dir });
  };
  return (
    <div className="sr-filters" data-filter-row="" role="group" aria-label={t("person")}>
      <PeopleMenu
        word={t("facetFrom")}
        people={beside.senders?.local ?? people}
        archive={beside.senders?.archive}
        pick={(p, keyboard) => take(p, "from", keyboard)}
      />
      <PeopleMenu word={t("to")} people={people} pick={(p, keyboard) => take(p, "to", keyboard)} />
    </div>
  );
}

/** What: unread, and the days (a window ending today); each a press, and a press again takes it off. */
export function SearchRefine({ model }: { model: SearchListModel }) {
  const day = useFrame().host.session.today;
  const today = day === NONE ? new Date() : day;
  const t = useText("search");
  const locale = useLocale();
  const window = dateWindowOf(model.date?.from ?? null, model.date?.to ?? null, today);
  const { from: start, to: end } = model.date ?? {};
  const year = String(today.getFullYear());
  const pastYear = (day: string | null | undefined) =>
    day !== null && day !== undefined && day.slice(0, 4) !== year;
  const showYears = pastYear(start) || pastYear(end);
  const stamp = (day: string) => {
    const short = shortCivilDateStamp(day, locale);
    return showYears ? `${short} ${day.slice(0, 4)}` : short;
  };
  const from = start ? stamp(start) : null;
  const to = end ? stamp(end) : null;
  const span =
    from && to
      ? t("dateRange", { from, to })
      : from
        ? t("dateSince", { from })
        : to
          ? t("dateUntil", { to })
          : t("dateWord");
  return (
    <>
      <Button kind="two" size="s" pressed={model.unread} onPress={() => model.setUnread(!model.unread)}>
        {t("facetUnread")}
      </Button>
      <DateMenu
        set={model.date}
        word={window !== null ? t(DATE_WORDS[window]) : span}
        pick={model.setDate}
        today={day}
      />
    </>
  );
}

/**
 * The empty note as a status region: the words are kept from a reader for a frame, then given to it. Which
 * sentence it holds follows the archive's answer.
 */
function EmptyNote({
  t,
  archive,
  rows,
  held,
}: {
  t: Text;
  archive: (() => Promise<readonly SearchSender[] | null>) | undefined;
  rows: readonly SearchSender[] | null | undefined;
  held: boolean;
}) {
  return (
    <div role="status">
      <div aria-hidden={held || undefined}>
        <MenuNote>
          {archive && rows === undefined
            ? t("findingSenders")
            : !archive || rows === null
              ? t("noLocalMatch")
              : t("nobody")}
        </MenuNote>
      </div>
    </div>
  );
}

function PeopleMenu({
  word,
  people,
  archive,
  pick,
}: {
  word: string;
  people: () => readonly SearchSender[];
  archive?: () => Promise<readonly SearchSender[] | null>;
  pick: (p: Pick<SearchSender, "name" | "address">, keyboard: boolean) => void;
}) {
  const t = useText("search");
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const [answer, setAnswer] = useState<{ source: typeof archive; rows: readonly SearchSender[] | null }>();
  useEffect(() => {
    if (!open || !archive) return;
    let current = true;
    void archive().then((rows) => {
      if (current) setAnswer({ source: archive, rows });
    });
    return () => {
      current = false;
    };
  }, [open, archive]);
  const rows = archive && answer?.source === archive ? answer.rows : undefined;
  const listed = useMemo(
    () => (open ? peopleFor(query, rows ?? people()).slice(0, MENU_PEOPLE) : []),
    [open, query, rows, people],
  );
  const address = query.trim().toLowerCase();
  const full = ADDRESS_QUERY.test(address);
  // One listed match for a full address: the stored one, by raw address or by its readable spelling.
  // The readable spelling is compared with its domain in NFC, so a paste typed with combining
  // marks (u + U+0308) still meets the precomposed letter the decoded domain carries.
  const match = full
    ? (listed.find((p) => p.address === address) ??
      listed.find((p) => addressKey(displayAddress(p.address).toLowerCase()) === addressKey(address)))
    : undefined;
  const exact = full ? (match ?? { name: "", address }) : null;
  const empty = !listed.length && !exact;
  const held = useSaidOnArrival(open && empty);
  const close = () => {
    setOpen(false);
    setAnswer(undefined);
    setQuery("");
  };
  const choose = (person: Pick<SearchSender, "name" | "address">, keyboard: boolean) => {
    close();
    pick(person, keyboard);
  };
  return (
    <>
      <Button
        ref={opener}
        kind="two"
        size="s"
        mark="down"
        opens="dialog"
        expanded={open}
        onPress={() => (open ? close() : setOpen(true))}
      >
        {word}
      </Button>
      <Menu
        open={open}
        onClose={close}
        anchor={opener}
        label={word}
        title={word}
        kind="picker"
        portal
        anchored
        belowFrom={opener.current?.closest("[data-filter-stack]") ?? undefined}
        fit="beside"
        initialFocus={field}
      >
        <Field
          ref={field}
          bare
          label={t("nameOrAddress")}
          placeholder={t("nameOrAddress")}
          value={query}
          onChange={setQuery}
          onEnter={() => exact && choose(exact, true)}
        />
        <DialogChoices
          className="sr-person-list"
          onFocus={(event) => event.target.scrollIntoView?.({ block: "nearest" })}
          label={word}
          populated={!empty}
        >
          {exact && !match ? (
            <MenuItem stacked onPress={(event) => choose(exact, event.detail === 0)}>
              {address}
            </MenuItem>
          ) : null}
          {listed.map((p) => {
            const name = p.name.trim();
            const named = name !== "" && name.toLowerCase() !== p.address;
            return (
              <MenuItem
                key={p.address}
                stacked
                note={named ? p.address : undefined}
                onPress={(event) => choose(p, event.detail === 0)}
              >
                {named ? name : p.address}
              </MenuItem>
            );
          })}
          {empty ? <EmptyNote t={t} archive={archive} rows={rows} held={held} /> : null}
        </DialogChoices>
      </Menu>
    </>
  );
}

function DateMenu({
  set,
  word,
  pick,
  today,
}: {
  set: SearchDates | null;
  word: string;
  pick: SearchListModel["setDate"];
  today: Date | typeof NONE;
}) {
  const t = useText("search");
  const tShared = useText("quickFind");
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  /* Read at each use: a window opened before midnight ends on the new day. */
  const now = () => (today === NONE ? new Date() : today);
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const close = () => {
    setOpen(false);
    setFrom(null);
    setTo(null);
  };
  const apply = () => {
    if (!from && !to) return;
    pick(orderedSearchDates(from, to));
    close();
  };
  if (set !== null)
    return (
      <Button kind="two" size="s" mark="x" pressed onPress={() => pick(null)}>
        {word}
      </Button>
    );
  return (
    <>
      <Button
        ref={opener}
        kind="two"
        size="s"
        mark="down"
        opens="dialog"
        expanded={open}
        onPress={() => (open ? close() : setOpen(true))}
      >
        {word}
      </Button>
      <Menu
        open={open}
        onClose={close}
        anchor={opener}
        label={word}
        title={t("dateWord")}
        kind="card"
        portal
        fit="beside"
      >
        <DialogChoices label={word}>
          {DATE_WINDOWS.map(([w]) => (
            <MenuItem
              key={w}
              onPress={() => {
                close();
                pick(datesOf(w, now()));
              }}
            >
              {t(DATE_WORDS[w])}
            </MenuItem>
          ))}
        </DialogChoices>
        <MenuRule />
        {(
          [
            ["since", from, setFrom],
            ["until", to, setTo],
          ] as const
        ).map(([which, day, set]) => (
          <DayField
            key={which}
            drawn
            label={t(which)}
            empty={t("dateWord")}
            today={civilDay(now())}
            value={day}
            onPick={set}
            clear={{ label: tShared("clear"), onPress: () => set(null) }}
          />
        ))}
        <DialogChoices label={t("apply")}>
          <MenuItem disabled={!from && !to} onPress={apply}>
            {t("apply")}
          </MenuItem>
        </DialogChoices>
      </Menu>
    </>
  );
}
