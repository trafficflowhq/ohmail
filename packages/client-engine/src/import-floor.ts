/**
 * THE FIRST-IMPORT FLOOR'S WINDOW, shared by the web strip and the phone's Screener. The server
 * records completion when the first import drains. Without that stamp, recent durable worker
 * progress keeps the import open. Without a progress answer, the connection gets a bounded wait.
 */

/** A day: an order of magnitude past any measured first import. */
export const IMPORT_FLOOR_MAX_MS = 86_400_000;

interface ImportClock {
  initialImportCompletedAt?: string | null;
  firstImportProgressUntil?: string;
  createdAt?: string | null;
}

/** The worker's last progress is evidence only through the deadline the server sent. */
export function workerImportOpen(mailbox: ImportClock, now: number): boolean {
  return mailbox.initialImportCompletedAt === null && Date.parse(mailbox.firstImportProgressUntil ?? "") > now;
}

/** An unwritten stamp with recent worker progress or a connection younger than the fallback window. */
export function importFloorInWindow(mailbox: ImportClock, now: number): boolean {
  if (mailbox.initialImportCompletedAt !== null) return false;
  return workerImportOpen(mailbox, now) || Date.parse(mailbox.createdAt ?? "") > now - IMPORT_FLOOR_MAX_MS;
}
