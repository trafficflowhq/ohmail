import type { DeviceKind, DeviceName, DeviceSession, PairingCode } from "./model.js";

/** A signed-in session as `GET /devices` answers it. An older server leaves members out. */
export interface DeviceRow {
  readonly id: string;
  readonly kind?: string;
  readonly label?: string | null;
  readonly current?: boolean;
  /** `false`: a plain browser sign-in. */
  readonly named?: boolean;
  readonly createdAt?: string;
  readonly lastSeenAt?: string;
}

/** A code as `GET /pair` answers it, whatever it was made for and whether it still works. */
export interface CodeRow {
  readonly id: string;
  readonly grant?: string;
  readonly status?: string;
  readonly label?: string | null;
  readonly expiresAt: string;
}

/** The server's word for a kind, as the pane names it. A kind newer than this build is `other`, never a browser. */
const KINDS: ReadonlyMap<string | undefined, DeviceKind> = new Map([
  ["web", "web"],
  ["macos", "mac"],
  ["desktop-macos", "mac"],
  ["desktop-linux", "linux"],
  ["desktop-windows", "windows"],
  ["mobile-android", "android"],
  ["mobile-ios", "ios"],
]);
/** The name the server stores for a desktop app that was paired without one. */
const MINTED: Readonly<Partial<Record<DeviceKind, string>>> = {
  mac: "ohmail for Mac",
  linux: "ohmail for Linux",
  windows: "ohmail for Windows",
};

function nameOf(kind: DeviceKind, label: string | null | undefined): DeviceName {
  if (!label) return { by: "nobody" };
  return MINTED[kind] === label ? { by: "ohmail" } : { by: "person", said: label };
}

/** One session as the pane lists it, its days said by `day` (empty for a day the server did not say). */
export function sessionOf(row: DeviceRow, day: (iso: string) => string): DeviceSession {
  const kind = KINDS.get(row.kind) ?? "other";
  const said = (iso: string | undefined) => (iso && Number.isFinite(Date.parse(iso)) ? day(iso) : "");
  return {
    id: row.id,
    kind,
    name: nameOf(kind, row.label),
    current: row.current === true,
    plainWeb: row.named === false,
    added: said(row.createdAt),
    seen: said(row.lastSeenAt),
  };
}

/** The pairing codes not used yet, each with the time it works until as `clock` says it: no invite, nothing spent. */
export const codesOf = (rows: readonly CodeRow[], clock: (iso: string) => string): readonly PairingCode[] =>
  rows
    .filter((row) => row.grant === "device-pair" && row.status === "live")
    .map((row) => ({ id: row.id, name: row.label || null, until: clock(row.expiresAt) }));
