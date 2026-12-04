import { lazyView } from "../frame/lazy-view.js";

export const SettingsList = lazyView(() =>
  import(/* webpackChunkName: "mail-settings-menu" */ "./place.js").then(({ SettingsList }) => ({
    default: SettingsList,
  })),
);
export const SettingsReading = lazyView(() =>
  import("./SettingsReading.js").then(({ SettingsReading }) => ({ default: SettingsReading })),
);
