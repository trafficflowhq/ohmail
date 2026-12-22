import { lazyView } from "../../frame/lazy-view.js";

export type { GeneralSettingsProps } from "./GeneralSettings.js";
export type { AwaySettingsProps } from "./AwaySettings.js";
export {
  PairedScreenerSettings,
  useScreenerLearningSettings,
  useScreenerWindowSetting,
  useSuggestionSettings,
  useUnsubscribeSetting,
} from "./ScreenerSettings.js";
export { useFaceSettings, type FaceSettingsProps } from "./face-settings.js";
export { TravelledChangeLine } from "./TravelledChangeLine.js";
export { usePlanLine, useSecurityLine } from "../values.js";
export { setTextSize } from "@ohmail/app-logic/text/text-size";
export const BrowserGeneralPane = lazyView(() =>
  import("./GeneralSettings.js").then((m) => ({ default: m.BrowserGeneralPane })),
);
export const AwaySettings = lazyView(() =>
  import("./AwaySettings.js").then((m) => ({ default: m.AwaySettings })),
);
export const BrowserRulesPane = lazyView(() =>
  import("./RulesSettings.js").then((m) => ({ default: m.BrowserRulesPane })),
);
export const BrowserTagsPane = lazyView(() =>
  import("./TagsSettings.js").then((m) => ({ default: m.BrowserTagsPane })),
);
export const BrowserFoldersPane = lazyView(() =>
  import("./MailSettings.js").then((m) => ({ default: m.BrowserFoldersPane })),
);
export const BrowserNotificationsPane = lazyView(() =>
  import("./MailSettings.js").then((m) => ({ default: m.BrowserNotificationsPane })),
);
export { BrowserSettingsAbove } from "./BrowserSettingsAbove.js";
export const BrowserSignaturesPane = lazyView(() =>
  import("./MailSettings.js").then((m) => ({ default: m.BrowserSignaturesPane })),
);
export const BrowserAwaySettings = lazyView(() =>
  import("./adapters.js").then((m) => ({ default: m.BrowserAwaySettings })),
);
export const BrowserGeneralSettings = lazyView(() =>
  import("./adapters.js").then((m) => ({ default: m.BrowserGeneralSettings })),
);
