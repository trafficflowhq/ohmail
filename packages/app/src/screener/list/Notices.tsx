/** The Screener notices that need attention on Waiting. */
import { useEffect, useState } from "react";
import { OHBOX_UNSCREENED_MESSAGES_MAX, refused, type ScreenerView } from "@ohmail/app-logic/screener";
import { documentHidden } from "@ohmail/app-logic/session/document-hidden";
import { Button, NoticeSlot, type NoticeAct, type SlotNotice } from "@ohmail/ui/base";
import { useFrame } from "../../frame/commands.js";
import { useSuggestionSettings } from "../../settings/browser/ScreenerSettings.js";
import { AutoSuggest } from "../../settings/screener/SuggestSheet.js";
import { useScreenerLearningSettings } from "../../settings/screener/useLearningSettings.js";
import { useText } from "../../text/index.js";
import { Claimed } from "../asks/Claimed.js";
import { useScreener, useScreenerBeside } from "../contract.js";

function useLearningNotice(waiting: boolean): SlotNotice | null {
  const learning = useScreenerLearningSettings();
  const t = useText("settingsScreener");
  const { commands } = useFrame();
  const read = learning?.read;
  const key = learning?.mailboxes.map((box) => box.id).join(",") ?? "";
  const [pending, setPending] = useState<{ read: typeof read; key: string; ids: string[] }>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!waiting || !read || !key) return;
    let active = true;
    const ids = key.split(",");
    void Promise.allSettled(ids.map((id) => read(id))).then((results) => {
      if (!active) return;
      const first = results.flatMap((result, index) =>
        result.status === "fulfilled" && result.value.enabled && result.value.aiEnabled && result.value.notice
          ? [ids[index]!]
          : [],
      );
      setPending({ read, key, ids: first });
    });
    return () => {
      active = false;
    };
  }, [waiting, key, read]);

  if (!learning || !pending || pending.read !== read || pending.key !== key || !pending.ids.length)
    return null;
  return {
    id: "screener-learning",
    rank: 4,
    title: t("learning.description").replace(/\.$/, ""),
    ...(learning.metered ? { line: t("learning.price") } : {}),
    acts: [
      { label: t("learning.settings"), onPress: () => commands.go({ place: "settings", sub: "screener" }) },
      {
        label: t("learning.ok"),
        busy,
        onPress: () => {
          if (busy) return;
          setBusy(true);
          void Promise.allSettled(pending.ids.map((id) => learning.change(id, { kind: "notice" }))).then(
            (results) => {
              setPending((current) =>
                current === pending
                  ? {
                      ...pending,
                      ids: pending.ids.filter((_, index) => results[index]?.status !== "fulfilled"),
                    }
                  : current,
              );
              setBusy(false);
            },
          );
        },
      },
    ],
  };
}

function AutomaticSuggestionOffer() {
  const { host } = useFrame();
  const { suggest } = useSuggestionSettings(true, true, host.capabilities.rulesMarked);
  return suggest?.on === false ? (
    <div>
      <AutoSuggest suggest={suggest} offer />
    </div>
  ) : null;
}

export function Notices({ view }: { view: ScreenerView }) {
  const t = useText("screener");
  const frame = useText("frame");
  const { windowNotice, mailboxWord, autoOptIn } = useScreenerBeside();
  const { impersonationFiled: claimed, unscreened, role, waitingCount } = useScreener();
  const { commands, host } = useFrame();
  const [front, setFront] = useState<string | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const learning = useLearningNotice(view.segment === "waiting");
  const waiting = view.segment === "waiting";
  const offer =
    waiting &&
    waitingCount > 0 &&
    !refused(role) &&
    autoOptIn?.supported === true &&
    host.capabilities.service === "managed";
  const notices: SlotNotice[] = [];
  if (waiting && role.oauthOnly) {
    notices.push({
      id: "oauth",
      rank: 0,
      title: t(role.name === null ? "oauthDeciderUnknown" : "oauthDecider", { name: role.name ?? "" }),
      line: t("oauthDecideElsewhere"),
      acts: [
        {
          label: t("readerBarOpenMailboxes"),
          onPress: () => commands.go({ place: "settings", sub: "mailboxes" }),
        },
      ],
    });
  }
  if (waiting && windowNotice) {
    const { state, mailboxId, holderName } = windowNotice;
    const mailbox = mailboxWord(mailboxId);
    const key = mailbox
      ? holderName === null
        ? `${state}MailboxUnknown`
        : `${state}Mailbox`
      : holderName === null
        ? `${state}Unknown`
        : state;
    notices.push({
      id: "screening-window",
      rank: 2,
      title: t("place.windowNotice.title"),
      line: t(`place.windowNotice.${key}`, { mailbox: mailbox ?? "", holder: holderName ?? "" }),
    });
  }
  if (waiting && unscreened) {
    notices.push({
      id: "undecided",
      rank: 3,
      title: t(unscreened.atLeast ? "unscreenedLeadAtLeast" : "unscreenedLead", { count: unscreened.total }),
      acts: [
        {
          label: t("unscreenedAll", { count: Math.min(unscreened.total, OHBOX_UNSCREENED_MESSAGES_MAX) }),
          onPress: () => unscreened.screen(),
          busy: unscreened.screening,
        },
      ],
    });
  }
  if (learning) notices.push(learning);
  if (notices.length === 0 && !(claimed && claimed.items.length > 0) && !offer) return null;
  return (
    <>
      <div className="sc-notices">
        {claimed && claimed.items.length > 0 ? (
          <div className="sc-claimed-line">
            <Button
              kind="quiet"
              size="s"
              wrap
              opens="dialog"
              expanded={claimed.open}
              onPress={() => {
                if (!documentHidden()) claimed.markSeen();
                claimed.toggle();
              }}
            >
              {t("impersonationFiled", { count: claimed.items.length })}
            </Button>
            {claimed.said ? (
              <span className="oh-text sc-claimed-said" role="status">
                {t(claimed.said === "failed" ? "impersonationFailed" : "impersonationRequested")}
              </span>
            ) : null}
          </div>
        ) : null}
        <NoticeSlot
          place="bar"
          notices={notices}
          front={front}
          onFront={setFront}
          more={{
            label: t("place.noticesMore", { count: notices.length - 1 }),
            name: t("place.noticesMoreName"),
            collapse: frame("notice.showFewer"),
          }}
          open={open}
          onOpen={setOpen}
        />
        {offer ? <AutomaticSuggestionOffer /> : null}
      </div>
      {claimed && claimed.items.length > 0 ? <Claimed notice={claimed} /> : null}
    </>
  );
}
