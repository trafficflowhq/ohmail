import type { ReactNode } from "react";
import { useFrame } from "../../frame/index.js";
import { accountInView } from "../../host/session.js";
import type { PaneSheet } from "../../settings/contract.js";
import { OutsideRows, useOutside, useWayOut, WayOutPane, type WayOutDoor } from "../way-out/index.js";
import { AccountPane } from "./lazy-pane.js";
import type { AccountModel } from "./model.js";

/** What a host hands Account where its verbs open the browser. */
export interface AccountBrowserParts {
  readonly useBrowserDoor: () => WayOutDoor;
  /** The way to where this computer signs out, which asks first. Left out: no sign-out stands here. */
  readonly useSignOut?: () => () => void;
}

const noSignOut = () => undefined;

/**
 * Account in a window that cannot ask a second factor: who the session says is signed in, and the web's verbs, each
 * the way to the browser. While the session has not named the account in view, the card.
 */
export function AccountInBrowser(p: { readonly parts: AccountBrowserParts; readonly sheet?: PaneSheet }) {
  const { host } = useFrame();
  const { service } = host.capabilities;
  const onServer = service === "self";
  const { accountAddress: address, accountDisplayName } = host.session;
  const way = useWayOut(p.parts.useBrowserDoor(), "account");
  const { leads, open } = useOutside(way, onServer);
  const signOut = (p.parts.useSignOut ?? noSignOut)();
  const place = (body: ReactNode, foot?: ReactNode, count?: string) =>
    p.sheet ? (
      p.sheet(body, foot, count)
    ) : (
      <>
        {body}
        {foot}
      </>
    );
  if (accountInView(host) === null || !address) {
    return place(<WayOutPane model={way} onServer={onServer} />);
  }
  const model: AccountModel = {
    who: { at: "signedIn", address, ...(accountDisplayName ? { displayName: accountDisplayName } : {}) },
    asked: false,
    signingOut: false,
    stayed: null,
    signOut: signOut ?? open,
    confirmSignOut: open,
    cancelSignOut: open,
    toErase: open,
    toSignIn: open,
  };
  return (
    <AccountPane
      body="pane"
      model={model}
      service={service}
      outside={{ leads, open, signsOut: signOut !== undefined }}
      sheet={(body, foot, count) =>
        place(
          <OutsideRows way={way} onServer={onServer}>
            {body}
          </OutsideRows>,
          foot,
          count,
        )
      }
    />
  );
}
