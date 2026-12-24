import { afterEach, expect, it } from "vitest";
import { setPadDevice } from "../src/i18n/device";
import { resetLocaleRegisterForTests, setActiveLocale } from "../src/i18n/locale";
import { claimChipLabel, claimNoteLine, pressSaidLine } from "../src/ui/standalone-form";

afterEach(() => {
  setPadDevice(false);
  resetLocaleRegisterForTests();
});

it.each([
  {
    locale: "en",
    name: "ohmail on a phone",
    label: "Organized by ohmail on a phone",
    note: "ohmail on a phone organizes mail only while ohmail is open there.",
  },
  {
    locale: "de",
    name: "ohmail auf diesem Handy",
    label: "Organisiert von ohmail auf diesem Handy",
    note: "ohmail auf diesem Handy organisiert Mails nur, solange ohmail dort offen ist.",
  },
] as const)(
  "preserves the iPhone holder's stored name on an iPad in $locale",
  ({ locale, name, label, note }) => {
    setActiveLocale(locale);
    setPadDevice(true);
    const claim = { k: "theirs", name, kind: "mobile" } as const;
    expect(claimChipLabel(claim)).toBe(label);
    expect(claimNoteLine(claim, "ios")).toBe(note);
  },
);

it.each([
  ["en", "another mobile device organizes it", "This iPad reads mail"],
  ["de", "ein anderes Mobilgerät sie organisiert", "Dieses iPad liest Mails"],
] as const)("describes an unnamed mobile holder on an iPad in %s", (locale, holder, reader) => {
  setActiveLocale(locale);
  setPadDevice(true);
  const note = claimNoteLine({ k: "theirsUnnamed", kind: "mobile" }, "ios");
  expect(note).toContain(holder);
  expect(note).toContain(reader);
});

const englishHolder = "ohmail on a phone {holder} $&";
const germanHolder = "ohmail auf diesem Handy {holder} $&";

it.each([
  {
    locale: "en",
    said: "startHeldConsented",
    name: englishHolder,
    warning: `${englishHolder} organizes mail now · Tap to take over on this iPad after release.`,
  },
  {
    locale: "en",
    said: "startHeldReturns",
    name: englishHolder,
    warning: `${englishHolder} organizes mail now · This iPad takes over once free if ohmail is open.`,
  },
  {
    locale: "de",
    said: "startHeldConsented",
    name: germanHolder,
    warning: `Sobald ${germanHolder} das Postfach freigibt, tippe, um es auf diesem iPad zu organisieren.`,
  },
  {
    locale: "de",
    said: "startHeldReturns",
    name: germanHolder,
    warning: `Bei offener App übernimmt dieses iPad, sobald ${germanHolder} aufhört.`,
  },
] as const)(
  "preserves the holder's name in the $said warning in $locale",
  ({ locale, said, name, warning }) => {
    setActiveLocale(locale);
    setPadDevice(true);
    expect(pressSaidLine(said, { k: "theirs", name, kind: "mobile" })).toBe(warning);
  },
);
