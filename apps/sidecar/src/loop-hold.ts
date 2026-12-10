/**
 * A LONG TRANSACTION HANDS THE EVENT LOOP BACK EVERY {@link LOOP_HOLD_MS}.
 *
 * PGlite answers from WASM in-process, so a mirror page applied statement after statement is one
 * unbroken chain of microtasks: 1.9 s in which no timer, socket or request of this process ran.
 * The yield sits INSIDE the transaction callback, so the transaction stays one: the store's own
 * mutex is held across the turn, and every other statement waits for its commit. A page gives the
 * store back by committing in turns of its own ({@link STORE_TURN_MS}).
 */
const LOOP_HOLD_MS = 20;

/**
 * HOW LONG ONE TURN OF A MIRROR PAGE MAY HOLD THE STORE. The store is one connection: while a
 * page's transaction is open, every read the window asks and every answer a write waits for stands
 * behind it. A page of 2,000 changes held it for a quarter of a minute on a large copy, and the
 * window read nothing for the whole catch-up. So a page is applied in turns of about this long,
 * each its own transaction (`cloud-mirror.ts`): a reader waits for a turn, never for a page.
 */
export const STORE_TURN_MS = 250;

/** One turn of the event loop. */
export function loopTurn(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

/**
 * A checkpoint to await before each unit of work: yields once `budgetMs` is spent. The FIRST call
 * always yields, so the work that ran before the transaction (the page's parse) is its own stretch;
 * a caller ends with {@link loopTurn} so the commit is its own stretch too.
 */
export function loopHold(budgetMs: number = LOOP_HOLD_MS, clock: () => number = () => performance.now()): () => Promise<void> {
  let since = -Infinity;
  return async (): Promise<void> => {
    if (clock() - since < budgetMs) return;
    await loopTurn();
    since = clock();
  };
}
