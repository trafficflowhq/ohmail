"use client";

/**
 * THE RAIL'S FOOT, FED FOR THE FRAME'S LIFE: who is signed in with how many mailboxes, Pull new mail, and the quiet tool
 * beside the account. It is no place's, so it is fed apart from the places (`useRailFoot`), by the ground, which holds
 * the account's mailboxes and the sync. The account's line shows the signed-in profile or the local primary
 * mailbox, with the mailbox count and the scheme switch beside it.
 *
 * THE ACCOUNT'S LINE leads to Settings' Mailboxes where this host's Settings lists that section, as today's and the
 * demo's do; where it does not list it yet, to the first section it does list (`settingsSection`), never to a
 * section that is not there. It is withheld where the host hands no Settings or no identity is known yet: a line in
 * the foot always takes a press. The way out of the account is not in the foot: it is Settings' Account section.
 *
 * PULL NEW MAIL is the one binding the ground holds (`PullMount`, handed by `PullContext`): single flight, its outcome
 * said in the frame's one report slot. Its key `p` is bound here, beside the button it presses.
 *
 * The command palette's tool is offered by hosts that register the palette.
 */
import { confirmedAccountForScope } from "../../host/session.js";
import { useContext, useMemo } from "react";
import { useMailState, type MailboxFacts } from "@ohmail/app-logic/mail-state";
import { chordKeys, useKeyBindings, useModGlyph } from "@ohmail/app-logic/keys";
import {
  PULL_KEY,
  PullContext,
  usePullSyncActivity,
  type PullBinding,
} from "@ohmail/app-logic/session/pull-new-mail";
import { useOptionalTheme } from "@ohmail/ui/theme";
import { useFrame, useRailFoot, type RailFootModel } from "../../frame/index.js";
import { freshPress } from "../../frame/chords.js";
import { NONE } from "../../host/index.js";
import { PALETTE_CHORD } from "../../palette/index.js";
import { useText } from "../../text/index.js";
import { settingsSection } from "../../settings/menu.js";

function oldestMailbox(mailboxes: readonly MailboxFacts[]): MailboxFacts | undefined {
  let oldest: MailboxFacts | undefined;
  let oldestTime = Infinity;
  for (const mailbox of mailboxes) {
    const createdAt = Date.parse(mailbox.createdAt);
    const time = Number.isNaN(createdAt) ? Infinity : createdAt;
    if (oldest === undefined || time < oldestTime || (time === oldestTime && mailbox.id < oldest.id)) {
      oldest = mailbox;
      oldestTime = time;
    }
  }
  return oldest;
}

/** The foot's account line over the account's mailboxes, or null while it is withheld. */
function useAccountLine(): RailFootModel["account"] {
  const { host, commands } = useFrame();
  const t = useText("rail");
  const { mailboxes } = useMailState();
  const settings = host.features.places.settings !== NONE;
  return useMemo(() => {
    const { session } = host;
    if (!settings || session.state === "refused") return null;

    // The desktop and phone session readers bind the profile to their mounted device scope.
    const surface = host.device.build.surface;
    const confirmed =
      session.account !== null &&
      (surface === "desktop" || surface === "phone" || confirmedAccountForScope(host) !== null);
    const primary =
      !confirmed && (session.state === NONE || host.capabilities.service === "ownComputer")
        ? oldestMailbox(mailboxes ?? [])
        : undefined;
    const address = confirmed ? session.accountAddress : primary?.address;
    const displayName = confirmed ? session.accountDisplayName : primary?.displayName;
    const name = displayName?.trim() || address;
    if (!name) return null;

    return {
      name,
      address: address || name,
      note: mailboxes
        ? t("mailboxCount", { count: mailboxes.filter((row) => row.status !== "disabled").length })
        : "",
      title: t("mailboxes"),
      /* Read at the press: what the menu lists follows the host's answers as they stand then. A Settings place this
         entry did not make says nothing of its sections, and is asked for Mailboxes by name. */
      onPress: () =>
        commands.go({ place: "settings", sub: settingsSection(host, "mailboxes") ?? "mailboxes" }),
    };
  }, [mailboxes, settings, t, commands, host]);
}

/**
 * The scheme's one-press switch, where the host stands a theme: Light, then Dark, then Auto, which follows the system.
 * Its sign is the choice that stands (the screen's sign for Auto), and its name says what Auto shows right now.
 */
function useSchemeTool(): NonNullable<RailFootModel["tools"]>[number] | null {
  const t = useText("palette");
  const theme = useOptionalTheme();
  const resolved = theme?.resolved;
  const preference = theme?.preference;
  const setTheme = theme?.setTheme;
  return useMemo(() => {
    if (resolved === undefined || preference === undefined || setTheme === undefined) return null;
    const next = preference === "light" ? "dark" : preference === "dark" ? "system" : "light";
    return {
      id: "scheme",
      icon: preference === "system" ? "desktop" : preference === "dark" ? "moon" : "sun",
      label:
        preference === "system"
          ? t("themeAutoNow", { scheme: resolved })
          : t(preference === "dark" ? "themeDark" : "themeLight"),
      onPress: () => setTheme(next),
    };
  }, [resolved, preference, setTheme, t]);
}

/** Where no binding stands above (a foot fed alone): nothing to pull. */
const NO_PULL: PullBinding = { available: false, pulling: false, pull: () => undefined };

/** The foot as the ground feeds it. */
export function useMailRailFoot(): RailFootModel {
  const { host, commands, over } = useFrame();
  const ts = useText("sync");
  const tp = useText("palette");
  const mod = useModGlyph();
  const hasPalette = host.features.overs.palette !== NONE;
  /* The ground's one binding (`PullMount`): the foot, its key and the places' pulls are one flight. */
  const binding = useContext(PullContext) ?? NO_PULL;
  const engineSyncing = usePullSyncActivity(binding.available);
  const { state, freshness } = useMailState();
  const desktopCatchUp =
    host.reads.copyAge !== NONE &&
    freshness.state === "stale" &&
    (state.key === "stale" || state.key === "catchingUp");
  const syncing = engineSyncing || desktopCatchUp || state.quietPull === true;
  /* Its key, as the shipped shell bound it: listed always, resting where pulling is not offered or one is out. */
  const keys = useText("shortcuts");
  useKeyBindings(
    [
      {
        chord: PULL_KEY,
        group: "app",
        label: keys("pull"),
        disabled: !binding.available || binding.pulling,
        when: freshPress,
        run: () => binding.pull(),
      },
    ],
    "global",
  );
  const account = useAccountLine();
  const row = binding.result?.mailboxId;
  const scheme = useSchemeTool();
  return useMemo(() => {
    const tools: NonNullable<RailFootModel["tools"]>[number][] = [];
    if (hasPalette) {
      const keyHint = chordKeys(PALETTE_CHORD, mod).join(" ");
      tools.push({
        icon: "command",
        label: `${tp("ariaLabel")} · ${keyHint}`,
        keyHint,
        onPress: () => commands.over("palette"),
        dialogOpen: over === "palette",
      });
    }
    if (scheme) tools.push(scheme);
    return {
      account,
      pull: binding.available
        ? {
            label: ts(binding.pulling ? "pulling" : (binding.result?.key ?? "pull")),
            busy: binding.pulling,
            syncing,
            onPress: row
              ? () => commands.go({ place: "settings", sub: "mailboxes", words: { mailbox: row } })
              : binding.pull,
          }
        : null,
      ...(tools.length ? { tools } : {}),
    };
  }, [
    account,
    binding.available,
    binding.pulling,
    binding.pull,
    binding.result,
    syncing,
    row,
    scheme,
    ts,
    tp,
    mod,
    hasPalette,
    over,
    commands,
  ]);
}

/** The foot's feeder, standing in the ground for the frame's life. */
export function MailRail(): null {
  useRailFoot(useMailRailFoot());
  return null;
}
