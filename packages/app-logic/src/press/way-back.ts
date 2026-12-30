/**
 * THE WAY BACK OF A LIST'S READ AND DONE, worked out when it is taken: a letter filed on or gone since stays as it is
 * (`readBack`). `places` is where the letters lay at the press.
 */
import type { EngineMutation } from "@ohmail/wire";
import { readBack, type Places } from "@ohmail/client-engine";
import { setRead, type VerbContext } from "./verb-context.js";

/** What Undo sends for `back`, read off the rows as they are at that moment; nothing where nothing was changed. */
export const wayBack = (
  cx: VerbContext,
  places: Places,
  back: readonly EngineMutation[],
): EngineMutation[] | (() => EngineMutation[]) =>
  back.length === 0 ? [] : () => stillBack(cx, places, back);

/** The rows a surface shows past the mirror were read at the press: what is gone since, only the engine knows. */
const stillBack = (cx: VerbContext, places: Places, back: readonly EngineMutation[]): EngineMutation[] =>
  readBack(places, setRead(cx), back, (id) => cx.engine.messageIsGone(id));

/** Books letters again whose read was refused, and answers the bookings the server would not take back. */
export async function rebook(
  cx: VerbContext,
  places: Places,
  bookings: readonly EngineMutation[],
): Promise<EngineMutation[]> {
  const back = stillBack(cx, places, bookings);
  await Promise.allSettled(back.map((m) => cx.engine.mutate(m)));
  return stillBack(cx, places, back);
}
