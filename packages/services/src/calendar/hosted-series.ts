import type { CalendarEventRecord } from "@ohmail/wire";

/**
 * The original on a Cloud mirror is the part of the hosted record that the local
 * calendar tables cannot reconstruct. It is never a provider resource. Keep the
 * reviewed audience whole, including exceptions outside the mirrored window.
 */
type HostedSeries = Pick<CalendarEventRecord, "personalSeries" | "deleteMembers" | "deleteScopes"> & {
  organizer: string;
};

const prefix = "ohmail:hosted-series:";

export function hostedSeriesSource(record: CalendarEventRecord): string | null {
  if (!record.repeat || record.recurrenceId || record.cut || !record.ownOrganizer || !record.organizer ||
    !record.deleteMembers?.length || !record.deleteScopes?.length) return null;
  const { personalSeries, deleteMembers, deleteScopes } = record;
  return prefix + JSON.stringify({
    organizer: record.organizer.address, personalSeries, deleteMembers, deleteScopes,
  } satisfies HostedSeries);
}

export function hostedSeriesOf(source: string | null, organizer: string | null): HostedSeries | null {
  if (!organizer || !source?.startsWith(prefix)) return null;
  try {
    const copy = JSON.parse(source.slice(prefix.length)) as HostedSeries;
    return copy.organizer === organizer && Array.isArray(copy.deleteMembers) && Array.isArray(copy.deleteScopes)
      ? copy : null;
  } catch {
    return null;
  }
}
