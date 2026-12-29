import { readerZones } from "@ohmail/app-logic/calendar";

/** The zones the platform names and this device can place a time in, read once. */
let known: readonly string[] | null = null;
/** The platform's zone names, read once; the usability filter sits apart so a lookup pays for one zone. */
let names: readonly string[] | null = null;

function usable(zone: string): boolean {
  return readerZones().offsetAt(zone, Date.now()) !== null;
}

function candidateZones(): readonly string[] {
  if (names) return names;
  const listed = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  // Some platforms leave UTC out of their names; append it once so the lists can still offer it.
  names = listed.includes("UTC") ? listed : [...listed, "UTC"];
  return names;
}

export function knownZones(): readonly string[] {
  return (known ??= candidateZones().filter(usable));
}
export const zoneName = (zone: string) => zone.replaceAll("_", " ");

/** Cities written two ways; the zone list carries one spelling, people search with the other. */
const citySpellingPairs = [
  ["kiev", "kyiv"],
  ["katmandu", "kathmandu"],
  ["kolkata", "calcutta"],
  ["yangon", "rangoon"],
  ["ho chi minh", "saigon"],
  ["nuuk", "godthab"],
] as const;

/** Both directions of every pair, so either spelling finds the other. */
const citySpellings: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [first, second] of citySpellingPairs) {
    map.set(first, second);
    map.set(second, first);
  }
  return map;
})();

/** The cities of the zone list that German writes in its own way. */
const germanCities: Readonly<Record<string, string>> = {
  Athens: "Athen",
  Belgrade: "Belgrad",
  Brussels: "Brüssel",
  Bucharest: "Bukarest",
  Copenhagen: "Kopenhagen",
  Kiev: "Kiew",
  Lisbon: "Lissabon",
  Luxembourg: "Luxemburg",
  Moscow: "Moskau",
  Prague: "Prag",
  Rome: "Rom",
  Singapore: "Singapur",
  Tokyo: "Tokio",
  Vienna: "Wien",
  Warsaw: "Warschau",
  Zurich: "Zürich",
};

/** The city a zone is named after, in the reader's language; null for a zone that names none (UTC). */
export function zoneCity(zone: string, locale: string): string | null {
  const [area, ...rest] = zoneName(zone).split("/");
  const city = rest.at(-1);
  if (!city || area === "Etc") return null;
  return (locale === "de" && germanCities[city]) || city;
}

/** Lowercased with combining marks gone, so accent spelling never decides a match. */
function cityKey(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

/**
 * German name to zone city, so a lookup costs one map hit. Each name is also
 * indexed with its umlauts expanded (ä → ae, ö → oe, ü → ue), the way a
 * keyboard without umlaut keys spells them.
 */
const germanLookup: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [city, name] of Object.entries(germanCities)) {
    const key = city.toLowerCase();
    map.set(cityKey(name), key);
    const expanded = name.toLowerCase().replace(/ä/gu, "ae").replace(/ö/gu, "oe").replace(/ü/gu, "ue");
    map.set(cityKey(expanded), key);
  }
  return map;
})();

export function zoneForCity(city: string): string | undefined {
  const typed = cityKey(zoneName(city));
  if (typed === "gmt" || typed === "utc") return "UTC";
  const zones = known ?? candidateZones();
  // The term may carry its region; the prefix stays, and each spelling is tried against it.
  const split = typed.lastIndexOf("/");
  const prefix = split === -1 ? "" : typed.slice(0, split + 1);
  const word = (split === -1 ? typed : typed.slice(split + 1)).replace(/[.'\u2019]/gu, "");
  // German names name the city alone, so the lookup applies to the part after the slash.
  const bareCity = germanLookup.get(word) ?? word;
  for (const spelling of [bareCity, citySpellings.get(bareCity)]) {
    if (!spelling) continue;
    const match = zones.find(
      (zone) =>
        (prefix
          ? zoneName(zone).toLowerCase() === prefix + spelling
          : zoneName(zone).split("/").at(-1)?.toLowerCase() === spelling) &&
        (known !== null || usable(zone)),
    );
    if (match) return match;
  }
  return undefined;
}
