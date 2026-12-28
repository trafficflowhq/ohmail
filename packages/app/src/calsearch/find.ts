import {
  readDateQuery,
  searchEvents,
  weekdayDateQuery,
  type DayId,
  type ViewEvent,
  type ZoneSource,
} from "@ohmail/app-logic/calendar";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { contactAddressKey } from "@ohmail/app-logic/calendar/beside";

export function findCalendarEvents(
  query: string,
  items: readonly ViewEvent[],
  today: DayId,
  zone: string,
  zones: ZoneSource,
  date?: DayId,
  includeText?: boolean,
) {
  // Without a stated span, the words themselves name the day, as Calendar Search reads them.
  let day = date;
  let text = includeText;
  if (day === undefined && text === undefined) {
    const weekday = weekdayDateQuery(query, today);
    day = weekday ?? readDateQuery(query, today) ?? undefined;
    text = weekday !== null;
  }
  // Decoding a guest address is costly; one map per call serves every event.
  const spellingsOf = new Map<string, string[]>();
  const appendWords = (out: (string | null | undefined)[], text: string) => {
    let spellings = spellingsOf.get(text);
    if (spellings === undefined) {
      spellings = [text];
      const shown = displayAddress(text);
      if (shown !== text) spellings.push(shown);
      // A stored domain in one spelling gets its other spelling too, so a copied address still finds the event.
      if (text.includes("@")) {
        const key = contactAddressKey(text);
        if (key !== null && /[@.]xn--/.test(key) && key !== text.trim().toLowerCase() && key !== shown) {
          spellings.push(key);
        }
      }
      spellingsOf.set(text, spellings);
    }
    for (const spelling of spellings) out.push(spelling);
  };
  return searchEvents({
    query,
    ...(day ? { date: day, includeText: text ?? false } : {}),
    items,
    keyOf: (event) => event.id,
    textOf: (event) => {
      // The reader sees guest domains decoded; keep the stored spelling and add the readable one.
      const words: (string | null | undefined)[] = [event.title, event.second, event.searchPlace];
      for (const person of event.people) appendWords(words, person);
      words.push(event.notes);
      for (const extra of event.searchAddresses ?? []) appendWords(words, extra);
      return words;
    },
    today,
    zone,
    zones,
  });
}
