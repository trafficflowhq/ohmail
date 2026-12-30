"use client";

/**
 * WHAT SAYS THE FIRST RUN IS OWED, for the frame's life. The stage `firstRun` is drawn while the address names it or
 * while something that lives as long as the frame says it is owed; this is that something. Two duties the old shell
 * did for the whole app, each as it stood there:
 *
 * 1. THE REVIEW OF WHO THE PERSON WRITES TO. Its offer is worked out once per frame (`useSeedOffer`), handed to the
 *    stage and to every other reader as `SeedOfferContext`. ITS READ IS MADE HERE, NOT ON THE STAGE (`useSeedReview`,
 *    provided as `SeedReviewContext`): the stage holds the whole app inert, and a browser drops the focus of a box
 *    made inert, so the person's next words went nowhere when every cold load stood the stage for a read that then
 *    found nobody. Offered, the review takes the stage at whatever address (`useStageOwed`) once its read has people
 *    to decide about or a refusal to say; opened again from Settings it stands while it reads, as the person asked
 *    for it. The stage's own body draws the review where no run is named. After the first review, or when adding
 *    to an account that already organizes mail, the Sent import accepts correspondents silently.
 * 2. THE ORGANIZE QUESTION, ONCE AT AN UNTOUCHED LAUNCH, about a mailbox nobody decided about: the address is led to the run
 *    for that mailbox, a re-run where setup was left before. A person who closes it is not asked again until the
 *    app is opened again (`decision-asked`: the stage marks the launch when it draws a step).
 *
 * Neither on the demo, and neither over a host that has no first run: the review needs the host's wire for it, the
 * question a host that hands the stage with its verbs and its door.
 */
import { useEffect, useMemo, useState } from "react";
import { useConsent } from "@ohmail/app-logic/consent";
import { useDemoMode } from "@ohmail/app-logic/engine";
import { isTypingTarget } from "@ohmail/app-logic/keys/keymap";
import { useMailState } from "@ohmail/app-logic/mail-state";
import { useDecisionReopensOncePerLaunch } from "@ohmail/app-logic/mailboxes/first-run/decision-reopen";
import {
  hasLiveMailbox,
  historyThroughOf,
  useSeedOffer,
  type SeedOffer,
} from "@ohmail/app-logic/mailboxes/first-run/seed-offer";
import { useSeedReview, type SeedReview } from "@ohmail/app-logic/mailboxes/first-run/use-seed-review";
import type { FrameNotice } from "../../frame/contract.js";
import { useFrameElement } from "../../frame/FrameRoot.js";
import { isCalendarPlace, useFrame, useNotice, useStageOwed } from "../../frame/index.js";
import { NONE } from "../../host/index.js";
import { useText } from "../../text/index.js";

/**
 * Whether the review takes the stage now: opened again from Settings, or asked for from its notice, at once; offered
 * the first time (setup's last step), with its read answered with someone to decide about or a refusal. Offered again
 * after its answer it never takes the stage by itself: that is the notice's ({@link seedNoticeOwed}).
 */
export function seedStands(
  offer: Pick<SeedOffer, "owed" | "reopened" | "fresh">,
  review: Pick<SeedReview, "phase" | "nothing">,
  asked: boolean,
): boolean {
  if (!offer.owed) return false;
  if (offer.reopened || asked) return true;
  return offer.fresh !== true && review.phase.at !== "loading" && !review.nothing;
}

/** Offered again, not asked for yet, and its read found people to decide about: the notice stands. */
export function seedNoticeOwed(
  offer: Pick<SeedOffer, "owed" | "reopened" | "fresh">,
  review: Pick<SeedReview, "phase" | "nothing">,
  asked: boolean,
): boolean {
  return (
    offer.owed &&
    !offer.reopened &&
    !asked &&
    offer.fresh === true &&
    review.phase.at === "ready" &&
    !review.nothing
  );
}

/**
 * THE FIRST OFFER NEVER TAKES THE KEYBOARD. Its read answers some seconds after the app opened, and by then a person may
 * be writing: the stage makes the app inert, a browser drops the focus of an inert box, and the words go nowhere. Then
 * the review waits as the notice. Asked once, as the offer falls due, so a stage that stands is not taken away by what
 * is typed on it.
 */
function useGivesWay(due: boolean, writing: () => boolean): boolean {
  const [kept, keep] = useState<"stage" | "notice" | null>(null);
  const way = due ? (kept ?? (writing() ? "notice" : "stage")) : null;
  if (way !== kept) keep(way);
  return way === "notice";
}

/** Once work starts, leave setup to the Ohbox notice. A late read must never take focus. */
export function useLaunchInterrupted(place: string): boolean {
  const frame = useFrameElement();
  const [initialPlace] = useState(place);
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (started) return;
    if (place !== initialPlace) {
      setStarted(true);
      return;
    }
    const doc = frame?.current?.ownerDocument;
    if (!doc) return;
    /* Once the event is over: a draw while it still travels puts a field's old text back over what was just typed. */
    let noted: ReturnType<typeof setTimeout> | undefined;
    const begin = () => {
      noted ??= setTimeout(() => setStarted(true));
    };
    const events = ["pointerdown", "click", "keydown", "input", "wheel", "touchstart"];
    for (const event of events) doc.addEventListener(event, begin, { capture: true, passive: true });
    return () => {
      clearTimeout(noted);
      for (const event of events) doc.removeEventListener(event, begin, true);
    };
  }, [frame, initialPlace, place, started]);
  return started || place !== initialPlace;
}

/**
 * The frame's one offer of the review and its one read, with the stage stood while the review has something to show
 * and the question asked once.
 */
export function useFirstRunOwed(): { readonly offer: SeedOffer; readonly review: SeedReview } {
  const { host, route, commands } = useFrame();
  const demo = useDemoMode();
  const consent = useConsent();
  const { mailboxes: facts } = useMailState();
  const liveMailboxes = facts?.filter((mailbox) => mailbox.status !== "disabled") ?? [];
  const offer = useSeedOffer({
    demo,
    known: consent.known,
    supported: host.wires.seedReview !== NONE,
    seedConfirmedAt: consent.seedConfirmedAt,
    hasMailbox: hasLiveMailbox(facts),
    historyThrough: historyThroughOf(facts),
    scope: host.session.scope,
    silentSent:
      consent.seedConfirmedAt !== null ||
      (liveMailboxes.length > 1 && liveMailboxes.some((mailbox) => mailbox.organizeConsentedAt != null)),
  });
  const seedWire = host.wires.seedReview;
  const review = useSeedReview({
    wire: offer.owed && seedWire !== NONE ? seedWire : null,
    onDone: offer.done,
    freshOnly: offer.fresh === true,
    /* Read again as setup ends too: whoever was decided in it is decided here. */
    asOf: [historyThroughOf(facts), consent.onboardingCompletedAt].join(" "),
    ...(offer.reopened ? {} : { onNothingToDecide: offer.nothingToDecide }),
  });
  /* Review pressed on the notice: the review stands until it is answered or put off. */
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!offer.owed) setAsked(false);
  }, [offer.owed]);
  const due = seedStands(offer, review, asked);
  const frame = useFrameElement();
  const waits = useGivesWay(
    due && !offer.reopened && !asked,
    () =>
      route.stage === null &&
      (route.place === "write" || isTypingTarget(frame?.current?.ownerDocument.activeElement ?? null)),
  );
  /* A question about letters waits while the calendar is on screen, and stands over the mail when that is. */
  const onMail = !isCalendarPlace(route.place);
  useStageOwed("firstRun", onMail && due && !waits);
  const t = useText("seed");
  const people =
    review.phase.at === "ready" ? review.phase.review.candidates.filter((c) => !c.alreadyDecided) : [];
  /* A read that failed while the person wrote has nobody to show: it stays owed, and the next start reads again. */
  const noticed = seedNoticeOwed(offer, review, asked) || (waits && review.phase.at === "ready");
  const notice: FrameNotice | null =
    onMail && noticed
      ? {
          kind: "sentPeople",
          title: t("noticeTitle", { count: people.length }),
          line: t("noticeLine"),
          acts: [
            { label: t("noticeReview"), onPress: () => setAsked(true) },
            { label: t("later"), kind: "quiet", onPress: offer.later },
          ],
        }
      : null;
  useNotice(notice);
  const stage =
    !demo &&
    host.features.stages.firstRun !== NONE &&
    host.wires.firstRun !== NONE &&
    host.capabilities.firstRunDoor !== NONE;
  const scope = host.session.scope;
  const interrupted = useLaunchInterrupted(route.place);
  useDecisionReopensOncePerLaunch(
    interrupted || route.stage !== null || route.place === "settings",
    { facts, consent, stage, scope },
    (run) =>
      commands.go({
        place: route.place,
        stage: { id: "firstRun", words: { ...(run.rerun ? { how: "again" } : {}), mailbox: run.mailboxId } },
      }),
  );
  /* One object while nothing of the offer moved: its readers draw when it does, not at every draw of this mount. */
  const { owed, reopened, fresh, reopen, later, nothingToDecide, done } = offer;
  const kept = useMemo(
    () => ({ owed, reopened, fresh, reopen, later, nothingToDecide, done }),
    [owed, reopened, fresh, reopen, later, nothingToDecide, done],
  );
  return { offer: kept, review };
}
