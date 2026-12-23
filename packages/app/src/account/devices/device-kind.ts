import type { IconName } from "@ohmail/ui/base";
import type { DeviceKind } from "./model.js";

/** A kind of device, by the word that says it and the sign that draws it. A kind this build does not know is a device. */
export const KIND: Readonly<Record<DeviceKind, { readonly word: string; readonly sign: IconName }>> = {
  web: { word: "kindWeb", sign: "desktop" },
  mac: { word: "kindMac", sign: "desktop" },
  linux: { word: "kindLinux", sign: "desktop" },
  windows: { word: "kindWindows", sign: "desktop" },
  android: { word: "kindAndroid", sign: "phone" },
  ios: { word: "kindIos", sign: "phone" },
  other: { word: "kindOther", sign: "key" },
};
