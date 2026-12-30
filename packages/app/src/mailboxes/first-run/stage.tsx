/**
 * THE FIRST RUN AS A STAGE OF THE FRAME: the screens between installing ohmail and the first Screener decision, and
 * the sent-mail review when it is owed. The stage reads only the host (its first-run verbs, the connect form's wire,
 * the seed review's wire, which first run it walks and whose service it is), the route (`#/first-run`, `/again`,
 * `/add`, the mailbox it names) and the ground's facts, which its registration's `ground` stands: on the mail ground
 * that is the stage's own seat (`Seat.ts`), named by the mail's stages. It holds no value of a shell.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { OnboardingDoor, OnboardingStep } from "@ohmail/app-logic/doors/onboarding";
import type { FirstRunGround, FirstRunVerbs } from "@ohmail/app-logic/mailboxes/first-run/ground";
import { useSeedOfferHere } from "@ohmail/app-logic/mailboxes/first-run/seed-offer";
import { useSeedReviewHere } from "@ohmail/app-logic/mailboxes/first-run/use-seed-review";
import { useMailboxFacts } from "@ohmail/app-logic/mail-state";
import { useFirstRun } from "@ohmail/app-logic/mailboxes/first-run/use-first-run";
import type { MailboxId } from "@ohmail/app-logic/mailboxes/connect/types";
import { subjectOf } from "@ohmail/app-logic/mailboxes/connect/subject";
import { useModalGate } from "@ohmail/app-logic/session/modal-gate";
import type { PaneProps, Route, StageEntry } from "../../frame/contract.js";
import { useFrame } from "../../frame/index.js";
import { LoadingPane } from "../../frame/lazy-view.js";
import { fragmentOf } from "../../frame/route.js";
import { confirmedAccountForScope, NONE } from "../../host/index.js";
import { useTextLookup } from "../../text/index.js";
import { Ai, Provider } from "./Ai.js";
import { Consent } from "./Consent.js";
import { Decide } from "./Decide.js";
import { Elsewhere } from "./Elsewhere.js";
import { takeSetupEscape, takeStageEscape, useStepEntry } from "./focus.js";
import { MailboxStep } from "./MailboxStep.js";
import { Choose, Vanished, Welcome } from "./Opening.js";
import { Confirms, type StepProps } from "./parts.js";
import { Pull } from "./Pull.js";
import { runWordsOf } from "./run-words.js";
import { SeedReview } from "./SeedReview.js";
import type { FirstRunSlots } from "./slots.js";
import { Pair, Summary } from "./Summary.js";
import { Window } from "./Window.js";
import { sayOf, type Say } from "./words.js";
import "./placement.css";

/** One file a step; the table is total, so a step the derivation can answer always has its screen. */
const STEPS: Readonly<Record<OnboardingStep, (props: StepProps) => ReactNode>> = {
  welcome: Welcome,
  vanished: Vanished,
  choose: Choose,
  mailbox: MailboxStep,
  elsewhere: Elsewhere,
  consent: (props) => (props.run.wait.awaiting ? <Consent {...props} /> : <Window {...props} />),
  window: Window,
  ai: Ai,
  provider: Provider,
  pull: Pull,
  decide: Decide,
  summary: Summary,
  pair: Pair,
};

/** The stage's registration. Made once by the shell that mounts it, never inline. */
export function firstRunStage(slots: FirstRunSlots): StageEntry {
  function Body(props: PaneProps): ReactNode {
    return <FirstRunBody {...props} slots={slots} />;
  }
  return { id: "firstRun", Body };
}

function FirstRunBody({ route, slots }: PaneProps & { slots: FirstRunSlots }): ReactNode {
  const { host } = useFrame();
  const say = sayOf(useTextLookup());
  const offer = useSeedOfferHere();
  const review = useSeedReviewHere();
  const named = route.stage?.id === "firstRun";
  /* The review stands while it is owed, drawn from the frame's one read; an address that names the run wins. */
  const reviewing =
    !named && offer !== null && offer.owed && review !== null && host.wires.seedReview !== NONE;
  const root = useRef<HTMLDivElement | null>(null);
  /* A failed read takes the keys onto its one answer, so one Escape is "Not now" and not a miss on the body. */
  useStepEntry(root, reviewing && review?.phase.at === "unavailable" ? "review" : null);
  /* THE PAGE HEARS ESCAPE, BUT THE KEYS CAN REST ON THE STAGE AROUND IT: there the same Escape is the page's, once
     per press. A press the page's own handler already took is skipped; words in the field go first, as from the page.
     Only a ready review listens: a held read, a refusal and a confirmation in progress keep what they do today. */
  useEffect(() => {
    if (!reviewing || review === null || review.phase.at !== "ready") return;
    const stage = root.current?.closest<HTMLElement>(".fr-stage") ?? null;
    if (stage === null) return;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      const target = event.target instanceof Node ? event.target : null;
      if (target === null || (target !== stage && !stage.contains(target))) return;
      if (!takeStageEscape(event)) return;
      if (review.filter !== "") review.setFilter("");
      else offer.later();
    };
    stage.ownerDocument.addEventListener("keydown", onKey);
    return () => stage.ownerDocument.removeEventListener("keydown", onKey);
  });
  if (reviewing)
    return (
      <div ref={root} className="mbx-run" data-onboarding="" tabIndex={-1}>
        <SeedReview review={review} offer={offer} say={say} />
      </div>
    );
  const verbs = host.wires.firstRun;
  const door = host.capabilities.firstRunDoor;
  if (!named || verbs === NONE || door === NONE) return null;
  return <Run route={route} slots={slots} verbs={verbs} door={door} say={say} />;
}

interface RunProps {
  route: Route;
  slots: FirstRunSlots;
  verbs: FirstRunVerbs;
  door: OnboardingDoor;
  say: Say;
}

/**
 * A RUN STARTS ON ANSWERS, NEVER ON DEFAULTS. Until the account's mailboxes and its consent row have answered, the
 * consent row by the live read, the ground's facts rest as "nothing has happened yet" (its rows are `null`), and a run
 * that began over the resting values would keep them: what a run chooses once, as it opens (the window a re-run shows
 * is what the account stored), would be chosen from nothing. A boot cache is no answer: the device's cached row holds
 * neither the window's scope nor the stamp of setup. So the run's model is mounted only once the ground has answered;
 * until then the stage shows the pane of a view still arriving, and no step and nothing of an account.
 */
function Run(p: RunProps): ReactNode {
  const ground = p.slots.ground();
  const { host } = useFrame();
  // Naming the new mailbox remounts Walk while the original roster read is still running.
  const [reads, setReads] = useState(0);
  const refresh = async () => {
    setReads((n) => n + 1);
    try {
      await ground.refresh();
    } finally {
      setReads((n) => n - 1);
    }
  };
  if (ground.rows === null) return <LoadingPane />;
  const { how, word, list, fromChooser } = runWordsOf(p.route);
  const implicitMailbox =
    word === null ? subjectOf(ground.rows, word, how === "add" ? "add" : "run").mailbox : null;
  /* A refresh can change the mailbox in a run that names none. */
  return (
    <Walk
      key={JSON.stringify([host.session.scope, how, word, list, fromChooser, implicitMailbox?.id])}
      {...p}
      ground={{ ...ground, refresh }}
      refreshing={reads > 0}
    />
  );
}

function Walk(p: RunProps & { ground: FirstRunGround; refreshing: boolean }): ReactNode {
  const { route, slots, verbs, door, say, ground } = p;
  const { host, commands } = useFrame();
  const { how, word, list, fromChooser } = runWordsOf(route);
  const wire = host.wires.connect;
  const run = useFirstRun({
    verbs,
    door,
    ground,
    how,
    word,
    list,
    scope: host.session.scope,
    ...(fromChooser && (ground.rows?.length ?? 0) > 1
      ? {
          returnToChooser: () =>
            commands.go(
              { place: route.place, stage: { id: "firstRun", words: { how: "again" } } },
              { replace: true },
            ),
        }
      : {}),
    factor: slots.factor !== NONE,
    /* Leaving hands the route back to the app behind the stage. */
    leave: () => commands.go({ place: route.place }),
    /* The run's mailbox is written into its address: a REPLACE for the row an add just made (Back must not walk into
       a form for a mailbox that now exists), a step of history for one the person chose. */
    name: (id: MailboxId, mode: "replace" | "push") => {
      /* Continue on the list: setup goes on about that mailbox. While the account's first setup is open that is the
         first run itself; once setup was left a first run stays closed, so the add goes on as the add it is, at the
         new mailbox's own Agree. */
      const words: Record<string, string> =
        list && mode === "push"
          ? ground.account.onboardingCompletedAt
            ? { how: "add", mailbox: String(id) }
            : { mailbox: String(id) }
          : how === "add" && mode === "replace"
            ? { how, mailbox: word ?? id, list: "1" }
            : {
                ...(how === "run" ? {} : { how }),
                ...(how === "again" && word === null && (ground.rows?.length ?? 0) > 1
                  ? { chooser: "1" }
                  : {}),
                mailbox: id,
              };
      const stage = { id: "firstRun" as const, words };
      if (mode === "push") commands.go({ place: route.place, stage });
      else host.device.address.write(fragmentOf({ ...route, open: null, stage }), "replace");
    },
    addMailbox: () =>
      commands.go({
        place: route.place,
        stage: { id: "firstRun", words: { how: "add", ...(word === null ? {} : { mailbox: word }) } },
      }),
  });
  /* THE STAGE KEEPS FOCUS: it takes the modal gate, so no binding of the app behind it runs. */
  useModalGate(true);
  const root = useRef<HTMLDivElement | null>(null);
  const step = list ? "mailbox" : run.cursor.step;
  const ask = run.gated.ask;
  /* The keys stand in what was asked last: a step as it opens (`focus.ts`); a question is the kit's dialog, which
     takes them and gives them back (`parts.tsx`); the second factor's dialog keeps its own. */
  useStepEntry(root, run.confirm === null && ask === null ? step : null);
  const mailboxes = useMailboxFacts();
  if (run.rows === null || step === null) return null;
  const confirmed = confirmedAccountForScope(host) !== null;
  const Step = STEPS[step];
  const props: StepProps = {
    run,
    refreshing: p.refreshing,
    say,
    door,
    service: host.capabilities.service,
    slots,
    connect: wire,
    deviceReady: confirmed,
    sender: { own: confirmed ? host.session.accountDisplayName : null, mailboxes: mailboxes ?? [] },
  };
  return (
    <div
      ref={root}
      className="mbx-run"
      data-onboarding=""
      tabIndex={-1}
      onKeyDown={(event) => {
        /* A held repeat is consumed but never acts: only a true press asks. */
        if (takeSetupEscape(event)) run.acts.escape();
      }}
    >
      <Step {...props} />
      <Confirms run={run} say={say} />
      {/* The second factor, asked beside the step it unblocks; a verified factor sends the parked press once more. */}
      {ask !== null && slots.factor !== NONE ? (
        <div className="mbx-run-factor">{slots.factor(ask)}</div>
      ) : null}
    </div>
  );
}
