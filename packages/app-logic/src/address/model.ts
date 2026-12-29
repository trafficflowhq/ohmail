/**
 * AN ADDRESS'S MODEL: every letter from and to one address, newest first, as All, From them or To them, each with its
 * count. The address is the route's; what it is called and where each letter is are the seat's words.
 */
import type { EngineMessage } from "@ohmail/wire";
import { createContext, useContext, useMemo, useState } from "react";
import type { AddressView } from "./archive.js";
import { displayAddress } from "../text/idn.js";
import { displayNameKey } from "../text/label-key.js";
import { newestFirst, usePlaceList, type PlaceList, type PlaceListInput } from "../place-list/place-list.js";

export type AddressSide = "all" | "from" | "to";

export interface AddressInput extends Omit<PlaceListInput, "rows"> {
  readonly address: string;
  /** Every letter that names the address, as sender or recipient. */
  readonly messages: readonly EngineMessage[];
  readonly settled: boolean;
  readonly owed: boolean;
  readonly side?: AddressSide;
  readonly choose?: (side: AddressSide) => void;
  readonly archive?: AddressView & { readonly rows: readonly EngineMessage[] };
  readonly placeOf: (m: EngineMessage) => string;
  readonly stamp: (iso: string) => string;
  /** The way back to the list the address was opened from. */
  readonly back: { readonly label: string; readonly run: () => void } | null;
}

export interface AddressModel {
  readonly list: PlaceList;
  readonly address: string;
  /** The newest name the address goes by as a sender or recipient, else the address. */
  readonly name: string;
  readonly side: AddressSide;
  readonly query: string;
  readonly setQuery: (text: string) => void;
  readonly choose: (side: AddressSide) => void;
  readonly counts: Readonly<Record<AddressSide, number>>;
  readonly archive?: AddressView;
  readonly loading: boolean;
  readonly empty: boolean;
  readonly placeOf: (m: EngineMessage) => string;
  readonly stamp: (iso: string) => string;
  readonly back: AddressInput["back"];
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
/* An older row may lack `to` or `cc` entirely; the sender is kept apart from these. */
const recipientsOf = (m: EngineMessage) => [...(m.to ?? []), ...(m.cc ?? [])];
function newestName(messages: readonly EngineMessage[], address: string): string {
  for (const message of messages) {
    for (const person of [message.from, ...recipientsOf(message)]) {
      if (same(person.address, address) && person.name?.trim()) return person.name.trim();
    }
  }
  return address;
}

export function useAddressList(input: AddressInput): AddressModel {
  const { address, messages, settled, owed } = input;
  const [filter, setFilter] = useState({ address, text: "" });
  if (filter.address !== address) setFilter({ address, text: "" });
  const query = filter.address === address ? filter.text : "";
  const [localSide, choose] = useState<AddressSide>(input.side ?? "all");
  const side = input.choose ? (input.side ?? "all") : localSide;
  const { archive } = input;
  const { from, to, all } = useMemo(() => {
    const sorted = [...messages].sort(newestFirst);
    /* One pass: each side's membership is decided once per message, so a thousand letters scan once, not quadratically. */
    const fromThem: EngineMessage[] = [];
    const toThem: EngineMessage[] = [];
    const both: EngineMessage[] = [];
    for (const m of sorted) {
      const mine = same(m.from.address, address);
      const named = recipientsOf(m).some((p) => same(p.address, address));
      if (mine) fromThem.push(m);
      if (named) toThem.push(m);
      if (mine || named) both.push(m);
    }
    return { from: fromThem, to: toThem, all: both };
  }, [messages, address]);
  const letters = archive?.rows ?? (side === "from" ? from : side === "to" ? to : all);
  /* The heading reads the newest name once per set of letters, not once per keystroke of the query. */
  const name = useMemo(
    () => newestName([...all, ...letters].sort(newestFirst), address),
    [all, letters, address],
  );
  const active = query.trim() !== "";
  /* Each row's header words are read once per set of letters, not once per keystroke of the query. */
  const headers = useMemo(
    () =>
      active
        ? letters.map((letter) => {
            /* A joint letter names coauthors the sender line does not; from holds author zero only. */
            const people = [letter.from, ...recipientsOf(letter)];
            if (letter.authors !== undefined) {
              for (let j = 1; j < letter.authors.length; j += 1) people.push(letter.authors[j]!);
            }
            /* Each participant also answers under the domain the screen shows, so the shown spelling finds it. */
            const participants = people
              .flatMap(({ name, address }) => {
                const shown = displayAddress(address);
                return shown === address ? [name, address] : [name, address, shown];
              })
              .join(" ");
            const written = [letter.subject, letter.snippet, letter.attachment?.filename, participants]
              .join(" ")
              .toLowerCase();
            /* A subject may spell an umlaut as a letter and a mark: both spellings answer, so "cafe" still finds Café. */
            return { written, composed: displayNameKey(written) };
          })
        : null,
    [letters, active],
  );
  const rows = useMemo(() => {
    /* The key drops invisible word breaks; a query that is nothing but breaks keeps its own text. */
    const plain = query.trim().toLowerCase();
    const keyed = displayNameKey(plain);
    const text = keyed === "" ? plain : keyed;
    if (headers === null) return letters;
    const words = text.split(/\s+/);
    return letters.filter((letter, i) => {
      const { written, composed } = headers[i]!;
      /* The body is read only for a word the header does not explain, and only once per row. */
      let body: string | undefined;
      let normalizedBody: string | undefined;
      return words.every(
        (word) =>
          composed.includes(word) ||
          written.includes(word) ||
          (body ??= (letter.body ?? "").toLowerCase()).includes(word) ||
          (normalizedBody ??= displayNameKey(body)).includes(word),
      );
    });
  }, [letters, query, headers]);
  const counts = archive
    ? { all: archive.counts.any, from: archive.counts.from, to: archive.counts.to }
    : { all: all.length, from: from.length, to: to.length };
  const pass = archive?.archive;
  if (pass?.state === "ready") {
    /* One walk: the Set holds device ids and ids already counted, so each extra counts once. */
    const seen = new Set(messages.map((m) => m.id));
    for (const m of pass.items) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      counts.all += 1;
      /* Both checks run whatever the direction says: a copied sender counts on each side once. */
      if (pass.direction === "from" || same(m.from.address, address)) counts.from += 1;
      if (pass.direction === "to" || recipientsOf(m).some((p) => same(p.address, address))) counts.to += 1;
    }
  }
  const list = usePlaceList({ ...input, rows });
  const none = rows.length === 0;
  return {
    list,
    address,
    name,
    side,
    query,
    setQuery: (text) => setFilter({ address, text }),
    choose: input.choose ?? choose,
    counts,
    archive,
    loading: none && (!settled || owed || archive?.indexing === true || pass?.state === "searching"),
    empty:
      none &&
      settled &&
      !owed &&
      !archive?.indexing &&
      pass?.state !== "searching" &&
      pass?.state !== "failed",
    placeOf: input.placeOf,
    stamp: input.stamp,
    back: input.back,
  };
}

export const AddressModelContext = createContext<AddressModel | null>(null);

export function useAddressModel(): AddressModel {
  const model = useContext(AddressModelContext);
  if (model === null) throw new Error("An address was drawn with no model above it (AddressModelContext)");
  return model;
}
