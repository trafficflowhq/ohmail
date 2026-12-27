/**
 * The devices' pages, fetched when they open: the paired devices of a computer that serves, and the account's own. The
 * setup shows the first as well as Settings, and both take it from here: one of them importing the page itself would
 * put all of it into every start.
 */
import { lazyView } from "@ohmail/app/frame";

export const DesktopPairingDevices = lazyView(() =>
  import("./DesktopDevices.js").then((m) => ({ default: m.DesktopPairingDevices })),
);

export const DesktopWebSection = lazyView(() =>
  import("./DesktopWebSection.js").then((m) => ({ default: m.DesktopWebSection })),
);
