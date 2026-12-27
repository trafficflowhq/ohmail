import { readerZones } from "@ohmail/app-logic/calendar";

/** The zones the platform names and this device can place a time in, read once. */
let known: readonly string[] | null = null;
export function knownZones(): readonly string[] {
  if (known) return known;
  const zones = readerZones();
  const listed = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const usable = listed.filter((z) => zones.offsetAt(z, Date.now()) !== null);
  // Some platforms leave UTC out of their names; append it once so the lists can still offer it.
  const withUtc =
    usable.includes("UTC") || zones.offsetAt("UTC", Date.now()) === null ? usable : [...usable, "UTC"];
  known = withUtc;
  return known;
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
  const typed = city.toLowerCase();
  const german = Object.entries(germanCities).find(([, name]) => name.toLowerCase() === typed);
  const word = german ? german[0].toLowerCase() : typed;
  if (word === "gmt" || word === "utc") return "UTC";
  const zones = knownZones();
  // The list carries accents as plain letters; people search with the accents they are written with.
  const bare = word.normalize("NFD").replace(/\p{M}/gu, "");
  // The term may carry its region; the prefix stays, and each spelling is tried against it.
  const split = bare.lastIndexOf("/");
  const prefix = split === -1 ? "" : bare.slice(0, split + 1);
  const cityPart = split === -1 ? bare : bare.slice(split + 1);
  for (const spelling of [cityPart, citySpellings[cityPart]]) {
    if (!spelling) continue;
    const match = prefix
      ? zones.find((zone) => zoneName(zone).toLowerCase() === prefix + spelling)
      : zones.find((zone) => zoneName(zone).split("/").at(-1)?.toLowerCase() === spelling);
    if (match) return match;
  }
  return undefined;
}
