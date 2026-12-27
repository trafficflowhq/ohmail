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
const citySpellings: Record<string, string> = {
  kiev: "kyiv",
  kyiv: "kiev",
  katmandu: "kathmandu",
  kathmandu: "katmandu",
  kolkata: "calcutta",
  calcutta: "kolkata",
  yangon: "rangoon",
  rangoon: "yangon",
};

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

export function zoneForCity(city: string): string | undefined {
  const typed = zoneName(city).toLowerCase().normalize("NFC");
  if (typed === "gmt" || typed === "utc") return "UTC";
  const zones = known ?? candidateZones();
  // The term may carry its region; the prefix stays, and each spelling is tried against it.
  const split = typed.lastIndexOf("/");
  const prefix = split === -1 ? "" : typed.slice(0, split + 1);
  const word = (split === -1 ? typed : typed.slice(split + 1)).replace(/[.'\u2019]/gu, "");
  // German names name the city alone, so the lookup applies to the part after the slash.
  const german = Object.entries(germanCities).find(([, name]) => name.toLowerCase() === word);
  // The list carries accents as plain letters; people search with the accents they are written with.
  const bareCity = (german ? german[0] : word).toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  const barePrefix = prefix.normalize("NFD").replace(/\p{M}/gu, "");
  for (const spelling of [bareCity, citySpellings[bareCity]]) {
    if (!spelling) continue;
    const match = zones.find(
      (zone) =>
        (prefix
          ? zoneName(zone).toLowerCase() === barePrefix + spelling
          : zoneName(zone).split("/").at(-1)?.toLowerCase() === spelling) &&
        (known !== null || usable(zone)),
    );
    if (match) return match;
  }
  return undefined;
}
