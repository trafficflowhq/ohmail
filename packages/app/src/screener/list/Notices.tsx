/** The Screener notices that need attention on Waiting. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  OHBOX_UNSCREENED_MESSAGES_MAX,
  refused,
  type ImpersonationFiledNotice,
  type ScreenerView,
} from "@ohmail/app-logic/screener";
import { pageModal } from "@ohmail/app-logic/session/modal-gate";
import { NoticeSlot, Tag, type SlotNotice } from "@ohmail/ui/base";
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
  const { commands, host } = useFrame();
  const account = host.session.scope;
  const read = learning?.read;
  const key = learning?.mailboxes.map((box) => box.id).join(",") ?? "";
  const [pending, setPending] = useState<{
    account: typeof account;
    read: typeof read;
    key: string;
    ids: string[];
    failed?: boolean;
    busy?: boolean;
  }>();
  // A read started before a save settled must not restore an acknowledged mailbox.
  const inFlight = useRef<{ account: typeof account; read: typeof read; key: string } | null>(null);
  useEffect(() => {
    if (!waiting || !read || !key) return;
    let active = true;
    const request = { account, read, key };
    inFlight.current = request;
    const ids = key.split(",");
    void Promise.allSettled(ids.map((id) => read(id))).then((results) => {
      if (!active || inFlight.current !== request) return;
      const first = results.flatMap((result, index) =>
        result.status === "fulfilled" && result.value.enabled && result.value.aiEnabled && result.value.notice
          ? [ids[index]!]
          : [],
      );
      setPending((current) => {
        if (current && current.account === account && current.read === read && current.key === key) {
          if (current.busy) return current;
          const failed = current.failed && current.ids.some((id) => first.includes(id));
          return { account, read, key, ids: first, failed };
        }
        return { account, read, key, ids: first };
      });
    });
    return () => {
      active = false;
    };
  }, [waiting, account, key, read]);

  if (
    !waiting ||
    !learning ||
    !pending ||
    pending.account !== account ||
    pending.read !== read ||
    pending.key !== key ||
    !pending.ids.length
  )
    return null;
  return {
    id: "screener-learning",
    rank: 4,
    title: t("learning.description").replace(/\.$/, ""),
    line: pending.failed
      ? t("learning.acknowledgementFailed")
      : learning.metered
        ? t("learning.price")
        : undefined,
    acts: [
      { label: t("learning.settings"), onPress: () => commands.go({ place: "settings", sub: "screener" }) },
      {
        label: t("learning.ok"),
        busy: pending.busy,
        onPress: () => {
          if (pending.busy) return;
          const saving = { ...pending, busy: true };
          setPending(saving);
          void Promise.allSettled(pending.ids.map((id) => learning.change(id, { kind: "notice" }))).then(
            (results) => {
              const request = inFlight.current;
              if (request && request.account === account && request.read === read && request.key === key) {
                inFlight.current = null;
              }
              const ids = pending.ids.filter((_, index) => results[index]?.status !== "fulfilled");
              setPending((current) =>
                current === saving ? { ...pending, ids, busy: false, failed: ids.length > 0 } : current,
              );
            },
          );
        },
      },
    ],
  };
}

function canReview(button: HTMLButtonElement): boolean {
  const doc = button.ownerDocument;
  if (
    !button.isConnected ||
    doc.visibilityState === "hidden" ||
    button.closest("[inert], [hidden], [aria-hidden='true']")
  )
    return false;
  const modal = pageModal(doc);
  return modal === null || modal.contains(button);
}

function ClaimedLine({
  notice,
  returnFocus,
}: {
  notice: ImpersonationFiledNotice | null | undefined;
  returnFocus: () => HTMLButtonElement | null;
}) {
  const t = useText("screener");
  const count = notice?.lineCount ?? 0;
  // Keep the label in place while the collapsed row fades out.
  const [lastCount, setLastCount] = useState(count);
  if (count && count !== lastCount) setLastCount(count);

  const [focused, setFocused] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const present = notice?.present;
  const leave = notice?.leave;
  useEffect(() => {
    const control = button.current;
    if (!present || !count || !control) return;
    if (canReview(control)) {
      present();
      return;
    }
    const doc = control.ownerDocument;
    const Watch = doc.defaultView?.MutationObserver;
    const stop = () => {
      observer?.disconnect();
      doc.removeEventListener("visibilitychange", show);
    };
    const show = () => {
      if (!canReview(control)) return;
      stop();
      present();
    };
    const observer = Watch ? new Watch(show) : null;
    observer?.observe(doc.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["inert", "hidden", "aria-hidden", "aria-modal"],
    });
    doc.addEventListener("visibilitychange", show);
    return stop;
  }, [count, present]);
  useEffect(() => () => leave?.(), [leave]);
  const open = notice?.open ?? false;
  useLayoutEffect(() => {
    if (count || !focused || open) return;
    const control = button.current;
    if (control && control.ownerDocument.activeElement === control)
      returnFocus()?.focus({ preventScroll: true });
    setFocused(false);
  }, [count, focused, open, returnFocus]);

  const focus = (inside: boolean) => {
    setFocused(inside);
    notice?.hold(inside);
  };

  return (
    <div
      className="sc-claimed-line"
      data-shown={count ? "" : undefined}
      aria-hidden={!count && !focused}
      inert={!count && !focused}
    >
      <div className="sc-claimed-content">
        {lastCount ? (
          <button
            ref={button}
            type="button"
            className="oh-control sc-claimed-press"
            aria-haspopup="dialog"
            aria-expanded={open}
            onFocus={() => focus(true)}
            onBlur={() => focus(false)}
            onClick={(event) => {
              if (!canReview(event.currentTarget)) return;
              present?.();
              notice?.toggle();
            }}
          >
            <Tag wrap>{t("impersonationFiled", { count: count || lastCount })}</Tag>
          </button>
        ) : null}
        {notice?.said ? (
          <span className="oh-text sc-claimed-said" role="status">
            {t(notice.said === "failed" ? "impersonationFailed" : "impersonationRequested")}
          </span>
        ) : null}
      </div>
    </div>
  );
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
  const { windowNotice, mailboxWord, autoOptIn, noModel } = useScreenerBeside();
  const { impersonationFiled: claimed, unscreened, role, waitingCount } = useScreener();
  const { commands, host } = useFrame();
  const [front, setFront] = useState<string | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const region = useRef<HTMLDivElement>(null);
  const returnFocus = useCallback(
    () =>
      region.current
        ?.closest("[data-screener-list]")
        ?.querySelector<HTMLButtonElement>("header[data-sections] button[aria-pressed='true']") ?? null,
    [],
  );
  const learning = useLearningNotice(view.segment === "waiting");
  const waiting = view.segment === "waiting";
  const offer =
    waiting &&
    waitingCount > 0 &&
    !refused(role) &&
    autoOptIn?.supported === true &&
    !noModel &&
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
          // Keeps the button's slot when only the count in its label changes.
          actionId: "screen",
        },
      ],
    });
  }
  if (learning) notices.push(learning);
  return (
    <>
      <div className="sc-notices" ref={region}>
        <ClaimedLine notice={claimed} returnFocus={returnFocus} />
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
      {claimed?.open ? <Claimed notice={claimed} returnFocus={returnFocus} /> : null}
    </>
  );
}
