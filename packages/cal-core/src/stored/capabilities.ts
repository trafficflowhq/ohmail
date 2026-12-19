const words = [
  "call_link",
  "floating_time",
  "reminders_many",
  "guests",
  "guests_on_series",
  "cancel_message",
  "private_on_occurrence",
] as const;
export type CalendarCapability = (typeof words)[number];

/** Guests on a series means changing the guest list of an existing series or day. */
export function capabilitiesOf(
  place: string | null,
  calendar: { autoSchedule?: boolean | null; access: string },
  selection: CalendarRollout = true,
): ReadonlySet<CalendarCapability> {
  if (!providerEnabled(selection, place)) return new Set();
  const dav = place?.startsWith("caldav:") === true;
  const graph = place === "microsoft";
  if ((!dav && !graph && place !== "google") || !["owner", "writer"].includes(calendar.access))
    return new Set();
  return new Set(
    words.filter((word) => {
      switch (word) {
        case "call_link":
        case "floating_time":
          return dav;
        case "reminders_many":
          return !graph;
        case "guests":
          return !dav || calendar.autoSchedule === true;
        case "guests_on_series":
          return false;
        case "cancel_message":
          return graph;
        case "private_on_occurrence":
          return place !== "google";
      }
    }),
  );
}

const refusals = {
  call_link: "field_unwritable",
  floating_time: "field_unwritable",
  reminders_many: "field_unwritable",
  guests: "invitees_unsupported",
  guests_on_series: "repeat_unsupported",
  cancel_message: "field_unwritable",
  private_on_occurrence: "field_unwritable",
} as const satisfies Record<CalendarCapability, string>;
export function refusalFor<T extends CalendarCapability>(word: T) {
  return refusals[word];
}

/** Both kinds of CalDAV connection have the same stored provider. */
const providers = ["google", "microsoft", "caldav", "ics"] as const;
export type CalendarRollout = boolean | readonly string[];
export interface CalendarSwitches {
  readonly fixes?: CalendarRollout;
  readonly capabilities?: CalendarRollout;
}

export function parseCalendarRollout(
  name: "OHCAL_PROVIDER_FIXES" | "OHCAL_CAPABILITIES",
  raw: string | undefined,
): CalendarRollout | undefined {
  if (!raw?.trim() || raw === "0") return undefined;
  if (raw === "1") return true;
  const names = new Set<string>();
  for (const entry of raw.split(",")) {
    const word = entry.trim();
    if (!word) continue;
    if (!providers.some((provider) => provider === word))
      throw new Error(`${name} has an unknown provider: ${word}`);
    names.add(word);
  }
  if (!names.size) throw new Error(`${name} must name at least one provider`);
  return [...names];
}

export function calendarProvidersFor(selection?: CalendarRollout): readonly string[] {
  return selection === true ? providers : selection || [];
}

/** Only known provider names belong in health details. */
export function calendarSwitchHealth(options: CalendarSwitches) {
  const fixes = providers.filter((name) => providerEnabled(options.fixes, name));
  const capabilities = providers.filter((name) => providerEnabled(options.capabilities, name));
  return { fixes, capabilities, "default-alarm-vevent-datetime": fixes.includes("caldav") };
}

export function requireCalendarFixes({ capabilities, fixes }: CalendarSwitches): void {
  for (const provider of calendarProvidersFor(capabilities)) {
    if (!providerEnabled(fixes, provider))
      throw new Error(`OHCAL_CAPABILITIES requires OHCAL_PROVIDER_FIXES for ${provider}`);
  }
}

export function providerEnabled(selection: CalendarRollout | undefined, place?: string | null): boolean {
  const provider = place?.startsWith("caldav:") ? "caldav" : place;
  return !!provider && calendarProvidersFor(selection).includes(provider);
}

export function reviewedRemoval(options: CalendarSwitches, provider: string): boolean {
  return (
    provider === "microsoft" &&
    providerEnabled(options.fixes, provider) &&
    providerEnabled(options.capabilities, provider)
  );
}
