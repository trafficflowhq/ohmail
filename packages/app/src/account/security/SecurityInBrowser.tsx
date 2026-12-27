import { useContext, useEffect, useState, type ReactNode } from "react";
import { useFrame } from "../../frame/index.js";
import { accountInView } from "../../host/session.js";
import { SessionFactors, type FactorFacts } from "../../settings/values.js";
import { OutsideRows, useOutside, useWayOut, WayOutPane, type WayOutDoor } from "../way-out/index.js";
import { SecurityPane } from "./lazy-pane.js";
import type { Enrolled, Passkey, SecurityModel } from "./model.js";

/** What a host hands Security where its verbs open the browser. */
export interface SecurityBrowserParts {
  readonly useBrowserDoor: () => WayOutDoor;
  /** The signed-in account's passkeys, or null where the list did not come. The same reader at every draw. */
  readonly readPasskeys?: () => Promise<readonly Passkey[] | null>;
}

interface Listed {
  readonly owner: string;
  readonly passkeys: readonly Passkey[];
}

/** What the session said of the second factors, or null while it has not said all of it. */
function enrolledOf(facts: FactorFacts | undefined, passkeys: readonly Passkey[] | null): Enrolled | null {
  const { totp, webauthn, recoveryCodes, recoveryCount } = facts ?? {};
  if (typeof totp !== "boolean" || typeof webauthn !== "boolean" || typeof recoveryCodes !== "boolean")
    return null;
  return {
    passkey: webauthn,
    // A list that contradicts the session's word is not drawn: the line then says that a passkey stands.
    ...(!webauthn ? { passkeys: [] } : passkeys?.length ? { passkeys } : {}),
    authenticator: totp,
    recoveryCodes,
    ...(typeof recoveryCount === "number" ? { recoveryCount } : {}),
  };
}

/** The pane at rest, each of its verbs the way to the browser: it holds no door, so nothing can be sent from it. */
const outsideModel = (enrolled: Enrolled, open: () => void): SecurityModel => ({
  enrolled: { at: "read", ...enrolled },
  codes: { at: "rest" },
  authenticator: { at: "rest" },
  passkey: { at: "rest" },
  working: null,
  problem: null,
  nothingRan: false,
  ask: null,
  askNewCodes: open,
  confirmNewCodes: open,
  cancelNewCodes: open,
  codesDone: open,
  checkCodes: async () => false,
  startAuthenticator: open,
  typeCode: open,
  activate: open,
  cancelAuthenticator: open,
  removeAuthenticator: open,
  addPasskey: open,
  askRenamePasskey: open,
  typePasskey: open,
  askRemovePasskey: open,
  confirmPasskey: open,
  cancelPasskey: open,
});

/**
 * Security in a window that cannot ask a second factor: the web's lines over what the session said, each verb the way
 * to the browser. While the session has not said it for the account in view, the card. Made once per registration.
 */
export function securityInBrowser(parts: SecurityBrowserParts): () => ReactNode {
  // The last list, so a section opened again stands whole at once.
  let last: Listed | null = null;

  /** The account's passkeys: asked as the section opens and whenever the session is read again. */
  function usePasskeys(owner: string | null, facts: FactorFacts | undefined): readonly Passkey[] | null {
    const [listed, setListed] = useState(last);
    useEffect(() => {
      const read = parts.readPasskeys;
      if (owner === null || facts?.webauthn !== true || read === undefined) return;
      let current = true;
      const keep = (passkeys: readonly Passkey[] | null) => {
        if (!current) return;
        last = passkeys && { owner, passkeys };
        setListed(last);
      };
      void read().then(keep, () => keep(null));
      return () => {
        current = false;
      };
    }, [owner, facts]);
    return listed?.owner === owner ? listed.passkeys : null;
  }

  return function SecurityInBrowser(): ReactNode {
    const { host } = useFrame();
    const owner = accountInView(host);
    const onServer = host.capabilities.service === "self";
    const facts = useContext(SessionFactors);
    const way = useWayOut(parts.useBrowserDoor(), "security");
    const outside = useOutside(way, onServer);
    const enrolled = enrolledOf(facts, usePasskeys(owner, facts));
    if (owner === null || enrolled === null) return <WayOutPane model={way} onServer={onServer} />;
    return (
      <OutsideRows way={way} onServer={onServer}>
        <SecurityPane model={outsideModel(enrolled, outside.open)} outside={outside} />
      </OutsideRows>
    );
  };
}
