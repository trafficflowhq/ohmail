/**
 * THE WAIT FOR A SLOW FIRST LISTING, kept per connection: one connection's wait does not carry to another pending
 * connection, while an ordinary mirror refresh of the same connection keeps the running wait.
 */
import { useEffect, useState } from "react";

/** How long the calendars may take to be found before the step offers to go on without them. */
export const SLOW_AFTER_MS = 8_000;

/** True while this connection has been finding for SLOW_AFTER_MS and is still finding. */
export function useSlowWait(finding: boolean, connection: string): boolean {
  const [slowFor, setSlowFor] = useState<string | null>(null);
  useEffect(() => {
    setSlowFor(null);
    if (!finding) return;
    const timer = setTimeout(() => setSlowFor(connection), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [connection, finding]);
  return finding && slowFor === connection;
}
