/**
 * SETTINGS › DEVICES, REGISTERED over what a host alone can hand it: its door (pairing a device by a link shown once,
 * what is signed in, Remove, ending the other browser sessions), the second factor's dialog and the picture of a link
 * to scan. The account pane's pattern (`account/account/pane.tsx`, its header's four points), copied.
 *
 * Which body is drawn is the host's ANSWER (`accountBodies(host).devices`): these parts draw the pane alone, so the
 * section is listed only where that is the answer. The card that sends a person to the browser and the host's own
 * pane on a computer that serves are a host's doors of their own, not these parts.
 */
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useFrame } from "../../frame/index.js";
import { confirmedAccountForScope, type HostContract } from "../../host/index.js";
import type { PaneBodyProps, PaneSheet, SettingsPane } from "../../settings/contract.js";
import { PANE_FACTS, paneOf } from "../../settings/facts.js";
import { accountBodies } from "../bodies.js";
import type { FactorSlot, QrSlot } from "../contract.js";
import { useDeviceLine, type DeviceLabel } from "../../settings/values.js";
import { lazyView } from "../../frame/lazy-view.js";
import type { DevicesDoor } from "./model.js";
import { useDevices } from "./use-devices.js";

const DevicesPane = lazyView(() => import("./DevicesPane.js").then((m) => ({ default: m.DevicesPane })));

/** What only a host can hand the Devices section. */
export interface DevicesPaneParts {
  /** The devices' door on this host. The same door at every draw. */
  readonly useDoor: () => DevicesDoor;
  readonly readSessions?: (account: string) => Promise<readonly DeviceLabel[]>;
  /** Subscribe to changes to the account's pairing counts. */
  readonly useWatch?: () => ((refresh: () => void) => () => void) | undefined;
  /** The second factor's dialog, drawn while an act waits for it. */
  readonly factor: FactorSlot;
  /** The picture of a link to scan, where this host can issue pairing links. */
  readonly qr?: QrSlot;
  readonly End?: () => ReactNode;
}

/** Whether these parts can draw this host's answer: the pane, and nothing else. */
const draws = (host: HostContract): boolean => accountBodies(host).devices === "pane";

/** The Devices section over one host's parts. Call it once per mount: a registration made again is a pane mounted again. */
export function devicesPane(parts: DevicesPaneParts): SettingsPane {
  let snapshot: {
    owner: string;
    devices: readonly DeviceLabel[];
    browsers: number;
    pairing: boolean;
  } | null = null;
  const listeners = new Set<() => void>();
  const read = () => snapshot;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  function useSummary() {
    const { host, route } = useFrame();
    const owner = confirmedAccountForScope(host);
    const open = route.sub === "devices";
    const seen = useSyncExternalStore(subscribe, read, () => null);
    const watch = parts.useWatch?.();
    useEffect(() => {
      const readSessions = parts.readSessions;
      if (!owner || !readSessions || open) return;
      let current = true;
      let asked = 0;
      const refresh = () => {
        const before = snapshot;
        const mine = ++asked;
        void readSessions(owner)
          .then((devices) => {
            if (!current || mine !== asked || before !== snapshot) return;
            snapshot = { owner, devices, browsers: 0, pairing: false };
            for (const listener of listeners) listener();
          })
          .catch(() => {});
      };
      refresh();
      const stop = watch?.(refresh);
      return () => {
        current = false;
        stop?.();
      };
    }, [owner, watch, open]);
    const own = seen?.owner === owner ? seen : null;
    const line = useDeviceLine(own?.devices ?? null, own?.browsers);
    return line ? { ...line, hot: own?.pairing } : null;
  }
  function Drawn({ sheet }: { sheet?: PaneSheet }): ReactNode {
    const door = parts.useDoor();
    const watch = parts.useWatch?.();
    const model = useDevices(door, watch);
    const { host } = useFrame();
    const owner = confirmedAccountForScope(host);
    const pairing = model.made !== null;
    useEffect(() => {
      if (owner === null || model.list.at !== "read") return;
      const { devices, webGroup } = model.list;
      snapshot = {
        owner,
        devices: devices.map(({ current, kind, name, plainWeb }) => ({
          named: !plainWeb,
          current,
          kind,
          label: name.by === "person" ? name.said : null,
        })),
        browsers: webGroup?.count ?? 0,
        pairing,
      };
      for (const listener of listeners) listener();
    }, [model.list, owner, pairing]);
    useEffect(
      () => () => {
        if (snapshot?.owner !== owner || !snapshot.pairing) return;
        snapshot = { ...snapshot, pairing: false };
        for (const listener of listeners) listener();
      },
      [owner],
    );
    const End = parts.End;
    const place =
      sheet && End
        ? (body: ReactNode, foot?: ReactNode, count?: string) =>
            sheet(
              <>
                {body}
                <End />
              </>,
              foot,
              count,
            )
        : sheet;
    return (
      <>
        <DevicesPane
          model={model}
          factor={parts.factor}
          qr={parts.qr}
          sheet={place}
          phone={host.device.build.surface === "phone"}
        />
        {!sheet && End ? <End /> : null}
      </>
    );
  }
  function Body({ sheet }: PaneBodyProps): ReactNode {
    return draws(useFrame().host) ? <Drawn sheet={sheet} /> : null;
  }
  return {
    ...paneOf("devices", { preload: DevicesPane.preload, Body, useSummary }),
    hasFoot: true,
    listed: (host) => PANE_FACTS.devices.listed(host) && draws(host),
  };
}
