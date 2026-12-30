"use client";

import { useDisplayChoice } from "@ohmail/app-logic/consent";
import { mirrorOwnerOf } from "@ohmail/app-logic/session/sync-scheduler";
import { useResolvedDemoMode } from "@ohmail/app-logic/engine";
import { Button } from "@ohmail/ui/base";
import { SettingLine, SettingsSheet } from "@ohmail/ui/mail";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTheme } from "@ohmail/ui/theme";
import { useFrame } from "../../frame/index.js";
import { NONE } from "../../host/index.js";
import { useAccountLook } from "../general/boot-face.js";
import { readSubjectDisplay, writeSubjectDisplay } from "../../reader/subject-display.js";
import { readMailboxChip, writeMailboxChip } from "../../ohbox/mailbox-chip.js";
import { useTrashInSidebar } from "../../mail-state/trash-in-sidebar.js";
import { useThreadOrder } from "../../reader/thread-order.js";
import type { PaneBodyProps } from "../index.js";
import { GeneralPane, type GeneralModel } from "../general/index.js";
import { useConsent } from "@ohmail/app-logic/consent";
import {
  AFTER_VERB_CHOICES,
  DEFAULT_AFTER_VERB,
  afterVerbKeyFor,
  readAfterVerb,
  writeAfterVerb,
} from "@ohmail/app-logic/press/after-verb";
import {
  DEFAULT_IMAGE_QUALITY_LEVEL,
  IMAGE_QUALITY_LEVELS,
  imageQualityKeyFor,
  isImageQualityLevel,
  legacyImageShrinkKeyFor,
  readImageQualityLevel,
  writeImageQualityLevel,
} from "@ohmail/app-logic/write/image-quality";
import { mailboxChipKey, subjectDisplayKey, watchStored } from "@ohmail/app-logic/storage/persisted-ui";
import { TEXT_SIZE_KEY } from "@ohmail/app-logic/text/text-size";
import { useFaceSettings } from "./face-settings.js";
import { useText } from "../../text/index.js";

export interface GeneralSettingsProps extends Partial<PaneBodyProps> {
  language: GeneralModel["language"];
  textSize: {
    read: () => number;
    set: (value: number) => void;
    choices: readonly number[];
  };
  captureOwner?: (scope: string | null) => () => boolean;
  showMessages?: boolean;
}

/** Each setting uses the host's own device controls or the confirmed account row. */
export function BrowserGeneralPane({ language, textSize, captureOwner, showMessages }: GeneralSettingsProps) {
  const { host, report } = useFrame();
  const demo = useResolvedDemoMode();
  const rail = useText("rail");
  const { surface, desktopDownload } = host.device.build;
  const openLink = host.device.openLink;
  const download = surface === "web" && !demo && desktopDownload && openLink !== NONE;
  const scope = host.session.scope;
  const t = useText("settings");
  const theme = useTheme();
  const consent = useConsent();
  const accountLook = useAccountLook();
  const look = useFaceSettings(
    {
      accountWrite:
        captureOwner && consent.themeFaceKnown && consent.setThemeFace
          ? {
              apply: consent.setThemeFace,
              captureOwner: () => captureOwner(mirrorOwnerOf(host.engine) ?? scope),
            }
          : null,
      holdForAccount: accountLook?.hold,
      edits: accountLook?.edits,
    },
    () => t("faceFailed"),
    report,
  );
  // The size follows the jar like the other reading choices: another window's save is the shown one.
  const { value: size, show: showSize } = useRefreshableChoice(null, textSize.read, textSizeKeys);
  const reading = useReadingChoices(scope);
  const trash = useTrashInSidebar();
  const canFetchImages = host.wires.images !== NONE;
  const fromComputer = host.capabilities.imagesFrom === "computer";

  const model: GeneralModel = {
    language,
    theme: { value: theme.preference, set: theme.setTheme },
    look,
    textSize: {
      value: size,
      choices: textSize.choices,
      set(next) {
        if (!textSize.choices.includes(next) || size === next) return;
        textSize.set(next);
        showSize(next);
      },
    },
    ...reading,
    trashInSidebar: { value: trash.on, set: trash.set },
    images:
      canFetchImages && consent.remoteImagesKnown
        ? { blocked: consent.blockRemoteImages, fromComputer, set: consent.setBlockRemoteImages }
        : null,
    pixels:
      canFetchImages && consent.trackingPixelsKnown
        ? { blocked: consent.blockTrackingPixels, fromComputer, set: consent.setBlockTrackingPixels }
        : null,
    reports: consent.setFaultReports
      ? {
          enabled: consent.faultReports === true,
          self: host.capabilities.service === "self",
          set: consent.setFaultReports,
        }
      : undefined,
    defaultMail: null,
  };
  return (
    <>
      <GeneralPane model={model} showMessages={showMessages} />
      {download ? (
        <SettingsSheet>
          <SettingLine label={rail("getDesktop")}>
            <Button kind="two" size="s" onPress={() => openLink(desktopDownload)}>
              {rail("getDesktopOpen")}
            </Button>
          </SettingLine>
        </SettingsSheet>
      ) : null}
    </>
  );
}

/** A dial's value rereads from the jar on another tab's write or a restored tab; the ref holds what the jar last held. */
function useRefreshableChoice<T>(
  scope: string | null,
  read: (scope: string | null) => T,
  keysFor: (scope: string | null) => readonly string[],
): { value: T; show: (next: T) => void } {
  const [value, show] = useState<T>(() => read(scope));
  const stored = useRef<T>(value);
  useEffect(() => {
    const fresh = read(scope);
    stored.current = fresh;
    show(fresh);
    return watchStored(
      (name: string) => keysFor(scope).includes(name),
      () => {
        const next = read(scope);
        if (next !== stored.current) {
          stored.current = next;
          show(next);
        }
      },
    );
  }, [scope, read, keysFor]);
  const setter = useCallback(
    (next: T) => {
      // The caller's write already ran; the jar may have refused it, so record what it holds and show what was asked.
      stored.current = read(scope);
      show(next);
    },
    [read, scope],
  );
  return { value, show: setter };
}

const readQualityChoice = (scope: string | null) =>
  scope === null ? DEFAULT_IMAGE_QUALITY_LEVEL : readImageQualityLevel(scope);

const readVerbChoice = (scope: string | null) => (scope === null ? DEFAULT_AFTER_VERB : readAfterVerb(scope));

const qualityKeys = (scope: string | null): readonly string[] =>
  scope === null
    ? [imageQualityKeyFor(null), legacyImageShrinkKeyFor(null)]
    : [
        imageQualityKeyFor(scope),
        imageQualityKeyFor(null),
        legacyImageShrinkKeyFor(scope),
        legacyImageShrinkKeyFor(null),
      ];

const verbKeys = (scope: string | null): readonly string[] =>
  scope === null ? [afterVerbKeyFor(null)] : [afterVerbKeyFor(scope), afterVerbKeyFor(null)];

const subjectKeys = (scope: string | null): readonly string[] => [subjectDisplayKey(scope)];

const textSizeKeys = (): readonly string[] => [TEXT_SIZE_KEY];

const chipKeys = (scope: string | null): readonly string[] => [mailboxChipKey(scope)];

export function useReadingChoices(
  scope: string | null,
): Pick<GeneralModel, "imageQuality" | "afterVerb" | "subject" | "threadOrder" | "mailboxChip"> {
  const consent = useConsent();
  const quality = useRefreshableChoice(scope, readQualityChoice, qualityKeys);
  const verb = useRefreshableChoice(scope, readVerbChoice, verbKeys);
  const subject = useRefreshableChoice(scope, readSubjectDisplay, subjectKeys);
  const [threadOrder, showThreadOrder] = useThreadOrder(scope);
  const chip = useRefreshableChoice(scope, readMailboxChip, chipKeys);
  const [localQuality, shareQuality] = useDisplayChoice("imageQuality", quality.value);
  const [localAfterVerb, shareAfterVerb] = useDisplayChoice("afterVerb", verb.value);
  const [localSubject, shareSubject] = useDisplayChoice("subjectHeading", subject.value);
  const [localMailboxChip, shareMailboxChip] = useDisplayChoice("mailboxChip", chip.value);
  return {
    imageQuality: {
      value: localQuality,
      choices: IMAGE_QUALITY_LEVELS,
      set(next) {
        if (!isImageQualityLevel(next) || localQuality === next) return;
        if (consent.preferences) shareQuality(next);
        else if (scope !== null) writeImageQualityLevel(next, scope);
        quality.show(next);
      },
    },
    afterVerb: {
      value: localAfterVerb,
      choices: AFTER_VERB_CHOICES,
      set(next) {
        const choice = AFTER_VERB_CHOICES.find((offered) => offered === next);
        if (!choice || choice === localAfterVerb) return;
        if (consent.preferences) shareAfterVerb(choice);
        else if (scope !== null) writeAfterVerb(choice, scope);
        verb.show(choice);
      },
    },
    subject: {
      value: localSubject,
      set(next) {
        if (consent.preferences) shareSubject(next);
        else writeSubjectDisplay(scope, next);
        subject.show(next);
      },
    },
    threadOrder: {
      value: threadOrder,
      set: showThreadOrder,
    },
    mailboxChip: {
      value: localMailboxChip,
      set(next) {
        if (consent.preferences) shareMailboxChip(next);
        else writeMailboxChip(scope, next);
        chip.show(next);
      },
    },
  };
}
