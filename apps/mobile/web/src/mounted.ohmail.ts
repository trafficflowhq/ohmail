import { PLACE_IDS, type FramePlaces } from "@ohmail/app/frame/contract";
import { NONE } from "@ohmail/app/host";
import {
  MailGround,
  mailPlaces,
  mailReader,
  mailSettings,
  NO_PANE_PARTS,
} from "@ohmail/app/mail";
import { routeOf } from "@ohmail/app/frame";
import type { LetterProps } from "@ohmail/app/reader";
import { useText } from "@ohmail/app/text";
import { TextNotKept } from "@ohmail/ui/mail";
import { createElement, useEffect, useState } from "react";
import { letterBody } from "@ohmail/app/reader/body";
import {
  BrowserFoldersPane, BrowserRulesPane, BrowserSignaturesPane, BrowserTagsPane,
} from "@ohmail/app/settings/browser";
import type { ShellConfig } from "../../src/shell/bridge-kinds";
import { hostedSettingsPanes } from "./hosted-settings";
import { accountDataPanes } from "./account-data-panes";
import { phoneLook } from "./file-shell";
import type { Bridge } from "./bridge";
import type { Mounted } from "./frame-supplies";
import { phoneMailboxWires } from "./mailboxes-wire";
import { phoneSettingsParts } from "./remaining-settings";
import { phoneGeneralPane, phoneHelpPane, phoneNewMailPane, usePhoneMailSummary, PhoneScreenerPane } from "./settings-panes";

export const calendarBuild = false;

// A replacement page must not immediately feed the same letter back to WebKit.
function restoredBody(id: string) {
  let warned = false;
  return function RestoredBody(props: LetterProps) {
    const text = useText("body");
    const [retry, setRetry] = useState(warned);
    useEffect(() => {
      if (props.messageId === id && !props.noticeOnly) warned = true;
    }, [props.messageId, props.noticeOnly]);
    if (props.messageId !== id || retry) return createElement(letterBody, props);
    if (props.noticeOnly) return null;
    return createElement(TextNotKept, {
      kind: "refused", warn: text("liveFailed"),
      way: { label: text("kept.tryAgain"), onPress: () => setRetry(true) },
    });
  };
}

export default function mounted(
  bridge: Bridge,
  config: Pick<ShellConfig, "scope" | "setting" | "os" | "build" | "serverName" | "accountId" | "recovering">
    & Partial<Pick<ShellConfig, "place">>,
): Mounted {
  /* Made once, at the page's start: a file is looked at in the system's viewer, and the page frames no PDF. */
  const interrupted = config.recovering && config.place ? routeOf(config.place).open : null;
  const reader = mailReader({ body: interrupted ? restoredBody(interrupted) : letterBody, look: phoneLook(bridge, config.scope) });
  const { Above, ...accountPanes } = accountDataPanes(bridge, config);
  const places = {
    ...mailPlaces(),
    settings: mailSettings({
      ...NO_PANE_PARTS,
      ...hostedSettingsPanes(bridge, config),
      ...phoneSettingsParts(bridge, config),
      ...accountPanes,
      useNotificationsSummary: usePhoneMailSummary,
      general: phoneGeneralPane(bridge, config),
      notifications: phoneNewMailPane(bridge, config.scope, config.os === "android"),
      screener: PhoneScreenerPane,
      rules: BrowserRulesPane,
      tags: BrowserTagsPane,
      folders: BrowserFoldersPane,
      signatures: BrowserSignaturesPane,
      help: phoneHelpPane(config.os),
    }, Above),
  };
  return {
    places: Object.fromEntries(PLACE_IDS.map((id) => [id, places[id] ?? NONE])) as FramePlaces,
    stages: { firstRun: NONE },
    reader,
    above: MailGround,
    mailboxWires: phoneMailboxWires(bridge, config.scope, config.setting === "standalone"),
  };
}
