/**
 * WHOSE ZONES ARE READ. A calendar file (CalDAV, a subscription) may define a zone of its own under a name nobody else
 * has. Rows stored before this program read such definitions keep the bare name, and a device could only guess at the
 * hour. A calendar whose rows were worked out with them carries this revision; its record says so to the devices.
 */

export const FILE_ZONES_REVISION = 6;

const ofFiles = (provider: string): boolean => provider === "caldav" || provider === "ics";

/** Do the calendar's stored times say all that is known of their zones? A Google or an Outlook record has no file to read. */
export function zonesRead(provider: string, readerRevision: number | null): boolean {
  return !ofFiles(provider) || readerRevision === FILE_ZONES_REVISION;
}
