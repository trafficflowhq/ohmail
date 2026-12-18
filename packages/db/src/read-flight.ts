/**
 * THE READ-FLIGHT REGISTRY: a pooled handle (`makePooledDb`) is paired with a second handle over the
 * same pool whose `transaction` sends begin, the callback's statements and commit without waiting
 * between them (`client.ts#withReadFlight`). Its own module, with no driver import, so a store
 * without a pool (PGlite, the phone) can ask and be told there is none.
 */
import { bindLike, rootOf } from "./bound.js";

const flights = new WeakMap<object, object>();
const boundedFlights = new WeakMap<object, (deadline: number, accessMode?: "read only", signal?: AbortSignal) => object>();

export class ReadDeadlineError extends Error {
  constructor() {
    super("The database read exceeded its deadline");
    this.name = "ReadDeadlineError";
  }
}
/** A bound view's flight, carrying the view's binding: one per view. */
const viewFlights = new WeakMap<object, object>();

/** Pair `handle` with its read-flight handle. */
export function registerReadFlight(handle: object, flight: object, bounded?: (deadline: number, accessMode?: "read only", signal?: AbortSignal) => object): void {
  flights.set(handle, flight);
  if (bounded) boundedFlights.set(handle, bounded);
}

/**
 * The read-flight handle paired with `db`, or `undefined` for a handle that has none. Read-only.
 * A bound view is answered with its pool's flight, bound as the view is. An absolute deadline
 * in epoch milliseconds also applies to standalone statements and closes a flight that is
 * still waiting at the deadline. The explicit access mode documents a caller's requirement
 * for BEGIN READ ONLY. Both registered flight factories already enforce it, including when
 * the deadline is omitted. No flight ever opts into writes. For bounded flights a caller
 * can advance the deadline to now by aborting the request signal.
 */
export function readFlightOf<T extends object>(db: T, options?: { deadline?: number; accessMode?: "read only" }, signal?: AbortSignal): T | undefined {
  if (options?.deadline !== undefined) {
    const root = rootOf(db);
    const flight = boundedFlights.get(root)?.(options.deadline, options.accessMode, signal);
    return (flight && root !== db ? bindLike(flight, db) : flight) as T | undefined;
  }
  const own = flights.get(db);
  if (own !== undefined) return own as T;
  const root = rootOf(db);
  if (root === db) return undefined;
  const flight = flights.get(root);
  if (flight === undefined) return undefined;
  let bound = viewFlights.get(db);
  if (bound === undefined) {
    bound = bindLike(flight, db);
    viewFlights.set(db, bound);
  }
  return bound as T;
}
