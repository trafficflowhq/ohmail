/**
 * THE DEVICES BEHIND THIS WINDOW, held once for the menu's line and for the section beside it: the paired devices of
 * the computer that serves, or the sessions of the account it is signed in to, each under the account it was read for.
 * Everything here is a read. A change needs a second factor, which this window cannot ask.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CodeRow, DeviceRow } from "@ohmail/app/account/devices";
import type { Passkey } from "@ohmail/app/account";
import { accountInView } from "@ohmail/app/host";
import { useFrame } from "@ohmail/app/frame";
import { useDeviceLine, useStandingRead } from "@ohmail/app/settings";
import { bridgeFetch } from "./bridge-fetch.js";
import { useWindowReturn } from "./window-return.js";

interface Held {
  readonly owner: string;
  readonly sessions: readonly DeviceRow[];
  /** Null until the section has read them; the menu's line needs none. */
  readonly codes: readonly CodeRow[] | null;
}

const HeldDevices = createContext<{
  readonly held: Held | null;
  readonly keep: (next: (was: Held | null) => Held | null) => void;
} | null>(null);

export function AccountDevices({ children }: { readonly children: ReactNode }) {
  const [held, keep] = useState<Held | null>(null);
  const value = useMemo(() => ({ held, keep }), [held]);
  return <HeldDevices.Provider value={value}>{children}</HeldDevices.Provider>;
}

function useHeld() {
  const at = useContext(HeldDevices);
  if (at === null) throw new Error("The devices need the window's AccountDevices");
  return at;
}

/** A list the account answers, or null where it did not come or a row of it is not what the pane draws. */
async function readItems<T>(path: string, whole: (row: Partial<T>) => boolean): Promise<readonly T[] | null> {
  try {
    const response = await bridgeFetch(path);
    if (!response.ok) return null;
    const { items } = (await response.json()) as { items?: unknown };
    return Array.isArray(items) && items.every((row) => typeof row?.id === "string" && whole(row)) ? (items as T[]) : null;
  } catch {
    return null;
  }
}

const isDay = (iso: unknown) => typeof iso === "string" && Number.isFinite(Date.parse(iso));
const mayBeText = (text: unknown) => text === undefined || text === null || typeof text === "string";

/** Who is signed in. This window is, so an answer that lists nobody is no answer. */
const readDevices = async () => {
  const rows = await readItems<DeviceRow>("/devices", (row) =>
    mayBeText(row.label) && mayBeText(row.createdAt) && mayBeText(row.lastSeenAt));
  return rows?.length ? rows : null;
};
const readCodes = () => readItems<CodeRow>("/pair", (row) => mayBeText(row.label) && isDay(row.expiresAt));
export const readPasskeys = () => readItems<Passkey>("/auth/passkeys", (row) =>
  mayBeText(row.label) && isDay(row.createdAt) && (row.lastUsedAt == null || isDay(row.lastUsedAt)));

/** The account whose devices this window may read: none once its session was refused. */
function useAccountOwner(): string | null {
  const { host } = useFrame();
  return host.session.state === "live" ? accountInView(host) : null;
}

/** The menu's line. While the section is open its own read keeps the line. */
export function useDesktopDevicesSummary() {
  const { host, route } = useFrame();
  const { held, keep } = useHeld();
  const account = useAccountOwner();
  const owner = host.capabilities.pairing === "hostMode" ? host.session.scope : account;
  useStandingRead(route.sub === "devices" ? null : owner, async (of) => {
    const sessions = await readDevices();
    if (!sessions) throw new Error("devices unread");
    return () => keep((was) => ({ owner: of, sessions, codes: was?.owner === of ? was.codes : null }));
  });
  return useDeviceLine(held && held.owner === owner ? held.sessions : null);
}

/**
 * What the open section says of the account in view: read as it opens and again whenever the window comes back from
 * the browser, where the changes are made. Null while nothing was read for this account, and once a read failed.
 */
export function useAccountDevices(): Held | null {
  const owner = useAccountOwner();
  const { held, keep } = useHeld();
  const asked = useRef(0);
  const read = useCallback(async () => {
    if (owner === null) return;
    const mine = ++asked.current;
    const [sessions, codes] = await Promise.all([readDevices(), readCodes()]);
    if (mine !== asked.current) return;
    // A list that can no longer be read is let go of: neither the menu nor a later opening says it again.
    keep(() => sessions && { owner, sessions, codes });
  }, [owner, keep]);
  useEffect(() => {
    void read();
    return () => {
      asked.current += 1;
    };
  }, [read]);
  useWindowReturn(read);
  return owner !== null && held?.owner === owner ? held : null;
}
