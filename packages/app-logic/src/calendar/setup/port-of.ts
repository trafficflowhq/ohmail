import { MutationRejectedError } from "@ohmail/client-engine";
import type { CalendarSetupTransport } from "@ohmail/client-engine";
import { CONNECT_FAULT_KEYS } from "./faults.js";
import type { CalendarSyncFault } from "@ohmail/wire";
import type { CalendarSetupPort, ConnectAnswer } from "./port.js";

async function connect(call: () => Promise<unknown>, refresh: () => void): Promise<ConnectAnswer> {
  try {
    await call();
  } catch (error) {
    if (!(error instanceof MutationRejectedError)) throw error;
    if (error.status === 403 && error.code === "step_up_required") return { kind: "step_up" };
    const fault = (error.details as { fault?: unknown } | null)?.fault;
    if (typeof fault !== "string" || !Object.hasOwn(CONNECT_FAULT_KEYS, fault)) throw error;
    return { kind: "refused", fault: fault as CalendarSyncFault };
  }
  refresh();
  return { kind: "taken" };
}

interface BrowserCheck {
  hidden(): boolean;
  current(): boolean;
}

const CHECK_READ_MS = 8_000;
const CHECK_READS = 7;

/** Follow an explicitly queued check through its first minute. A connection update can describe only one page. */
function followBrowserChecks(browser: BrowserCheck, sync: () => Promise<void>) {
  let readsLeft = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    if (timer === undefined && readsLeft > 0) timer = setTimeout(read, CHECK_READ_MS);
  };
  async function read() {
    if (!browser.current()) {
      readsLeft = 0;
    } else {
      readsLeft--;
      if (browser.hidden()) await sync().catch(() => undefined);
    }
    timer = undefined;
    arm();
  }
  return () => {
    readsLeft = CHECK_READS;
    arm();
  };
}

/** The setup issues direct requests through the same account-bound transport as the calendar's reads. */
export function calendarSetupPortOf(
  transport: CalendarSetupTransport,
  sync: () => Promise<void>,
  uuid: () => string,
  browser?: BrowserCheck,
): CalendarSetupPort {
  const {
    calendarConnections,
    icloudMailboxes,
    linkedMailboxIds,
    saveCalendarSettings: saveSettings,
  } = transport;
  const refresh = () => {
    void sync().catch(() => undefined);
  };
  const followCheck = browser && followBrowserChecks(browser, sync);
  return {
    ways: () => transport.calendarWays(),
    ...(calendarConnections ? { hasConnections: async () => (await calendarConnections()).length > 0 } : {}),
    ...(icloudMailboxes ? { icloudMailboxes } : {}),
    ...(linkedMailboxIds ? { linkedMailboxIds } : {}),
    connect: (ask) =>
      connect(
        () => transport.connectCalendar(ask, "fromMailbox" in ask ? ask.connectionId : uuid()),
        refresh,
      ),
    signInAgain: (ask) =>
      connect(
        () =>
          transport.signInCalendarAgain(
            ask.connectionId,
            ask.way === "ics" ? { address: ask.address } : { user: ask.user, password: ask.password },
          ),
        refresh,
      ),
    remove: async (id) => {
      let accepted = false;
      try {
        while (!(await transport.removeCalendarConnection(id)).removed) {
          accepted = true;
        }
      } catch (error) {
        // The worker can finish a removal before the next request arrives.
        if (
          !accepted ||
          !(error instanceof MutationRejectedError) ||
          error.status !== 404 ||
          error.code !== "not_found"
        )
          throw error;
      } finally {
        refresh();
      }
    },
    check: async (id, calendarId) => {
      await transport.checkCalendarConnection(id, calendarId);
      refresh();
      followCheck?.();
    },
    setCalendar: async (id, change) => {
      await transport.setCalendar(id, change);
      refresh();
    },
    saveSettings: saveSettings
      ? async (body) => {
          const saved = await saveSettings(body);
          refresh();
          return saved;
        }
      : "none",
  };
}
