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

export function zoneForCity(city: string): string | undefined {
  const word = city.toLowerCase();
  if (word === "lissabon") return "Europe/Lisbon";
  if (word === "zürich") return "Europe/Zurich";
  if (word === "gmt" || word === "utc") return "UTC";
  const zones = knownZones();
  // The list carries accents as plain letters; people search with the accents they are written with.
  const bare = word.normalize("NFD").replace(/\p{M}/gu, "");
  const exact = zones.find((zone) => zoneName(zone).split("/").at(-1)?.toLowerCase() === bare);
  if (exact) return exact;
  const sibling = citySpellings[word];
  return sibling
    ? zones.find((zone) => zoneName(zone).split("/").at(-1)?.toLowerCase() === sibling)
    : undefined;
}
