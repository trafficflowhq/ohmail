import type { CalendarEventRecord } from "@ohmail/wire";

/**
 * The original on a Cloud mirror is the part of the hosted record that the local
 * calendar tables cannot reconstruct. It is never a provider resource. Keep the
 * reviewed audience whole, including exceptions outside the mirrored window.
 */
type HostedSeries = Pick<CalendarEventRecord, "ownOrganizer" | "personalSeries" | "deleteMembers" | "deleteScopes"> & {
  organizerAddress: string | null;
};

const prefix = "ohmail:hosted-series:";

export function hostedSeriesSource(record: CalendarEventRecord): string | null {
  if (!record.repeat || record.recurrenceId || record.cut ||
    !record.deleteMembers?.length || !record.deleteScopes?.length) return null;
  const { ownOrganizer, personalSeries, deleteMembers, deleteScopes } = record;
  return prefix + JSON.stringify({
    organizerAddress: record.organizer?.address ?? null, ownOrganizer, personalSeries, deleteMembers, deleteScopes,
  } satisfies HostedSeries);
}

export function hostedSeriesOf(source: string | null, organizer: string | null): HostedSeries | null {
  if (!source?.startsWith(prefix)) return null;
  try {
    const copy = JSON.parse(source.slice(prefix.length)) as HostedSeries & { organizer?: string };
    if (!Array.isArray(copy.deleteMembers) || !Array.isArray(copy.deleteScopes)) return null;
    // Older copies stored only verified organizers. Keep that field out of shared copies for older readers.
    if (organizer && copy.organizer === organizer) return { ...copy, organizerAddress: organizer, ownOrganizer: true };
    return copy.organizerAddress === organizer ? copy : null;
  } catch {
    return null;
  }
}
