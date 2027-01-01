/**
 * REMOTE PICTURES IN THE DESKTOP WINDOW: the shared picture wire (`pictureWireVia`) over this window's bridge to the
 * engine, whose `GET /img` is the same `PrivacyService.proxyImage` the hosted door runs.
 */
import { pictureWireVia } from "@ohmail/app/host";
import { bridgeFetch } from "./bridge-fetch.js";

export const localImageDoor = pictureWireVia(bridgeFetch);
