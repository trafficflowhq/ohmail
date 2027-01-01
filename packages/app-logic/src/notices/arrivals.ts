/** Which letters now in the Ohbox are new mail for a device that is open. */
import { resurfacedThreads, type EntityReader, type NoticeSample } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";

/**
 * How long before the last look a letter may have come and still be new. A letter's place in time can
 * lie two days before it really came (`sortAtOf`), so this is a day more.
 */
const NEW_FOR_MS = 3 * 86_400_000;

type Look = Pick<NoticeSample, "ohboxUnread"> & {
  readonly unreadIds: ReadonlySet<string>;
  readonly ohboxIds: ReadonlySet<string>;
};

/**
 * A letter that was not in the Ohbox at the last look came in since, but it is not always new mail: a
 * mailbox read for the first time and a sender let in bring letters that are months old. It is measured
 * against the last look and not against now, so a computer that slept over the weekend still tells what
 * came meanwhile. A letter the person had come back is told whatever its age, and so is one without a
 * time.
 */
export class Arrivals {
  private lookedAt = 0;

  since(reader: EntityReader, before: Look | null, after: Look, nowMs: number): string[] {
    const from = this.lookedAt - NEW_FOR_MS;
    this.lookedAt = nowMs;
    if (before === null) return [];
    const came = [...after.unreadIds].filter((id) => !before.ohboxIds.has(id));
    const old = new Set(
      came.filter((id) => Date.parse(reader.get<EngineMessage>("message", id)?.sortAt ?? "") < from),
    );
    if (old.size === 0) return came;
    for (const row of resurfacedThreads(reader)) for (const m of row.members) old.delete(m.id);
    return came.filter((id) => !old.has(id));
  }
}
