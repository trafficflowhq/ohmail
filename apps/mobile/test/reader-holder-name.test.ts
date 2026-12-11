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
    note: "ohmail on a phone organizes this mailbox, and it organizes only while ohmail is open on it. This iPad reads it; it moves nothing and screens nothing.",
  },
  {
    locale: "de",
    name: "ohmail auf diesem Handy",
    label: "Organisiert von ohmail auf diesem Handy",
    note: "ohmail auf diesem Handy organisiert dieses Postfach, und es organisiert nur, solange ohmail darauf offen ist. Dieses iPad liest es; es verschiebt nichts und sortiert nichts aus.",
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
  ["en", "Another mobile device organizes this mailbox.", "This iPad reads it"],
  ["de", "Ein anderes Mobilgerät organisiert dieses Postfach.", "Dieses iPad liest es"],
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
    warning: `${englishHolder} organizes this mailbox. This iPad reads it, and your agreement is kept: once ${englishHolder} lets go, this iPad offers the mailbox and one press takes it.`,
  },
  {
    locale: "en",
    said: "startHeldReturns",
    name: englishHolder,
    warning: `${englishHolder} organizes this mailbox. This iPad reads it, and takes it back by itself once ${englishHolder} lets go, while ohmail is open on it.`,
  },
  {
    locale: "de",
    said: "startHeldConsented",
    name: germanHolder,
    warning: `${germanHolder} organisiert dieses Postfach. Dieses iPad liest es, und deine Zustimmung bleibt gespeichert: Sobald ${germanHolder} es freigibt, bietet dieses iPad das Postfach an, und ein Tippen übernimmt es.`,
  },
  {
    locale: "de",
    said: "startHeldReturns",
    name: germanHolder,
    warning: `${germanHolder} organisiert dieses Postfach. Dieses iPad liest es und übernimmt es von selbst wieder, sobald ${germanHolder} es freigibt, solange ohmail darauf offen ist.`,
  },
] as const)(
  "preserves the holder's name in the $said warning in $locale",
  ({ locale, said, name, warning }) => {
    setActiveLocale(locale);
    setPadDevice(true);
    expect(pressSaidLine(said, { k: "theirs", name, kind: "mobile" })).toBe(warning);
  },
);
