/**
 * THE JUNK WINDOW IN THE DESKTOP WINDOW — the transport (`junk-wire.ts`'s requests) and nothing
 * else; the window itself is the shared shell's (`shell/junk-window.ts`). This window's Cloud
 * client is a refusing stub under a CSP that admits no address off this machine, so every ask goes down the pipe to the
 * engine on this machine. On the HOSTED door `/screener/junk*` is absent from `cloud-read.ts`'s
 * mirror table (Junk is NEVER mirrored): the asks fall through to the write-through proxy under
 * the hosted account's own admission cap. On the standalone door the same routes are served by
 * the local engine (`localRoutes`, `findSpecialFolders`) when "Use folders" is on.
 */

import { bridgeFetch } from "./bridge-fetch.js";
import { junkVia } from "@ohmail/app/host";

export { JunkBridgeError, junkVia } from "@ohmail/app/host";

export const junkOverBridge = junkVia(bridgeFetch);
