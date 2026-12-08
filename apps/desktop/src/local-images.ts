/**
 * REMOTE PICTURES IN THE DESKTOP WINDOW: the shared picture pipe (`imagePipeVia`) over this window's bridge to the
 * engine, whose `GET /img` is the same `PrivacyService.proxyImage` the hosted door runs.
 */
import { imagePipeVia } from "@ohmail/app/host";
import { bridgeFetch } from "./bridge-fetch.js";

export const localImageDoor = imagePipeVia(bridgeFetch);
export const localImageWire = localImageDoor.fetch;
export const localLoadRemote = localImageDoor.record;
