/**
 * SETTINGS › SECURITY, REGISTERED over what a host alone can hand it: its door (the recovery codes, the authenticator)
 * and the second factor's dialog. The account pane's pattern (`account/account/pane.tsx`, its header's four points),
 * copied. The host hands either the form or the way to Security in a browser, which each verb of its lines then takes.
 */
import type { ReactNode } from "react";
import { useFrame } from "../../frame/index.js";
import type { HostContract } from "../../host/index.js";
import type { SettingsPane } from "../../settings/contract.js";
import { PANE_FACTS, paneOf } from "../../settings/facts.js";
import { accountBodies } from "../bodies.js";
import type { FactorSlot, QrSlot } from "../contract.js";
import type { SecurityDoor } from "./model.js";
import { SecurityPane } from "./lazy-pane.js";
import { securityInBrowser, type SecurityBrowserParts } from "./SecurityInBrowser.js";
import { useSecurity } from "./use-security.js";

/** What only a host can hand the Security section. */
interface SecurityFormParts {
  /** The security door on this host. The same door at every draw. */
  readonly useDoor: () => SecurityDoor;
  /** The second factor's dialog, where this host can manage enrollment. */
  readonly factor?: FactorSlot;
  readonly qr?: QrSlot;
}

export type SecurityPaneParts = SecurityFormParts | SecurityBrowserParts;

/** The Security section over one host's parts. Call it once per mount: a registration made again is a pane mounted again. */
export function securityPane(parts: SecurityPaneParts): SettingsPane {
  const draws = (host: HostContract): boolean =>
    accountBodies(host).security === ("useBrowserDoor" in parts ? "card" : "pane");
  const InBrowser = "useBrowserDoor" in parts ? securityInBrowser(parts) : null;
  function Form({ form }: { readonly form: SecurityFormParts }): ReactNode {
    return (
      <SecurityPane
        model={useSecurity(form.useDoor())}
        factor={form.factor}
        qr={form.qr}
        phone={useFrame().host.device.build.surface === "phone"}
      />
    );
  }
  function Body(): ReactNode {
    if (!draws(useFrame().host)) return null;
    if (InBrowser) return <InBrowser />;
    return "useDoor" in parts ? <Form form={parts} /> : null;
  }
  return {
    ...paneOf("security", { preload: SecurityPane.preload, Body }),
    listed: (host) => PANE_FACTS.security.listed(host) && draws(host),
  };
}
