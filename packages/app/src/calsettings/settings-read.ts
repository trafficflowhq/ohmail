import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { CalendarPort, CalendarSettingsWire } from "@ohmail/app-logic/calendar";
import type { CalendarSettingsBody, CalendarSetupPort } from "@ohmail/app-logic/calendar/setup";

const still = () => () => undefined;
const zero = () => 0;

type SettingsChange = CalendarSettingsBody | ((current: CalendarSettingsWire) => CalendarSettingsBody | null);
type SettingsSnapshot = { port: CalendarPort; said: CalendarSettingsWire };

/** A failed first reading is asked again: soon at first, then once a minute. */
const RETRY_FIRST_MS = 5_000;
const RETRY_MOST_MS = 60_000;

export interface SettingsRead {
  readonly said: CalendarSettingsWire | null;
  readonly save: ((change: SettingsChange) => Promise<boolean>) | "none";
}

const SettingsContext = createContext<SettingsRead | null>(null);

function useObservedCalendarSettings(
  port: CalendarPort | null,
  setup: CalendarSetupPort | "none",
): SettingsRead {
  const [reading, setReading] = useState<SettingsSnapshot | null>(null);
  const settingsVersion = port?.settingsVersion ?? port?.version ?? zero;
  const readVersion = reading?.port === port ? settingsVersion : (port?.version ?? zero);
  const version = useSyncExternalStore(port?.subscribe ?? still, readVersion, readVersion);
  const firstReads = useRef(
    new WeakMap<CalendarPort, { promise: Promise<CalendarSettingsWire>; stamp: number }>(),
  );
  const failures = useRef(0);
  const [attempt, askAgain] = useState(0);
  const lastRead = useRef<{ port: CalendarPort; version: number } | null>(null);
  const snapshot = useRef<SettingsSnapshot | null>(null);
  const publish = useCallback((next: SettingsSnapshot) => {
    snapshot.current = next;
    setReading(next);
  }, []);
  const revision = useRef(0);
  const door = setup === "none" ? "none" : setup.saveSettings;
  const latest = useRef<{ port: CalendarPort; door: typeof door } | null>(null);
  const queues = useRef(new WeakMap<CalendarPort, Promise<boolean>>());
  useLayoutEffect(() => {
    latest.current = port === null ? null : { port, door };
    return () => {
      latest.current = null;
    };
  }, [port, door]);

  // The waiting belongs to the port that failed; a port opened next starts from the short first delay.
  useEffect(() => {
    failures.current = 0;
  }, [port]);

  useEffect(() => {
    if (port === null) {
      lastRead.current = null;
      return;
    }
    const settingsStamp = settingsVersion();
    if (lastRead.current?.port === port && lastRead.current.version === settingsStamp) return;
    lastRead.current = null;
    const started = ++revision.current;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let read = reading?.port === port ? undefined : firstReads.current.get(port);
    if (read === undefined) {
      const promise = port.settings();
      read = { promise, stamp: settingsStamp };
      if (reading?.port !== port) {
        const pending = firstReads.current;
        pending.set(port, read);
        const clear = () => {
          pending.delete(port);
        };
        void promise.then(clear, clear);
      }
    }
    const { promise, stamp } = read;
    void promise.then(
      (said) => {
        if (live && started === revision.current && latest.current?.port === port) {
          failures.current = 0;
          lastRead.current = { port, version: stamp };
          publish({ port, said });
        }
      },
      () => {
        // The app may have started without a network: its settings are not the defaults for the whole run.
        if (!live || started !== revision.current) return;
        const wait = Math.min(RETRY_FIRST_MS * 2 ** failures.current, RETRY_MOST_MS);
        // Only a wait that expires counts; a version change cancels it, and then the climb stays where it was.
        retry = setTimeout(() => {
          failures.current += 1;
          askAgain((n) => n + 1);
        }, wait);
      },
    );
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [port, publish, reading?.port, settingsVersion, version, attempt]);

  const save = useCallback(
    async (change: SettingsChange) => {
      const owner = latest.current;
      if (port === null || door === "none" || owner?.port !== port || owner.door !== door) return false;
      const prior = queues.current.get(port) ?? Promise.resolve();
      const pending = prior.then(async () => {
        if (latest.current !== owner) return false;
        try {
          // Paired values are resolved when their turn comes, against the last accepted snapshot.
          let body: CalendarSettingsBody | null;
          if (typeof change === "function") {
            const current = snapshot.current;
            if (current?.port !== port) return false;
            body = change(current.said);
          } else {
            body = change;
          }
          if (body === null) return false;
          const said = await door(body);
          if (latest.current !== owner) return false;
          revision.current += 1;
          publish({ port, said });
          return true;
        } catch {
          return false;
        }
      });
      queues.current.set(port, pending);
      return pending;
    },
    [door, port, publish],
  );

  return { said: reading?.port === port ? reading.said : null, save: door === "none" ? "none" : save };
}

export function CalendarSettingsScope({
  port,
  setup,
  children,
}: {
  port: CalendarPort;
  setup: CalendarSetupPort | "none";
  children: ReactNode;
}) {
  const reading = useObservedCalendarSettings(port, setup);
  return createElement(SettingsContext.Provider, { value: reading }, children);
}

/** All mounted surfaces share the account's reading and use the server's answer to a change. */
export function useCalendarSettings(
  port: CalendarPort | null,
  setup: CalendarSetupPort | "none",
): SettingsRead {
  const shared = useContext(SettingsContext);
  const local = useObservedCalendarSettings(shared ? null : port, shared ? "none" : setup);
  return shared ?? local;
}

export function useCalendarSwitchOffered(): boolean {
  const said = useContext(SettingsContext)?.said;
  return said?.enabledAt !== null || said.unconfigured === true;
}

export function useSharedCalendarSettings(): SettingsRead | null {
  return useContext(SettingsContext);
}
