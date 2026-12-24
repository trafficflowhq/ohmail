/**
 * The paired devices' page, fetched when it opens. Settings and the setup both show it, and both take it from here:
 * one of them importing the page itself would put all of it into every start.
 */
import { lazyView } from "@ohmail/app/frame";

export const DesktopPairingDevices = lazyView(() =>
  import("./DesktopDevices.js").then((m) => ({ default: m.DesktopPairingDevices })),
);
