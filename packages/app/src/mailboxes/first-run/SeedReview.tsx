/**
 * THE SENT-MAIL REVIEW: "you have written to these people; shall their mail go straight to your Ohbox?" The sentence,
 * what letting them in means and the two answers stand at the top and stay in the window however long the list is
 * (the kit's `Page listBelow`); under them the list, on a sheet of its own (`TickList`): a field that narrows it by
 * name, address or domain, all or none of what it shows, and every person a row to tick. The count on the button is
 * of the people ticked. It writes rules and moves nothing else; a refused confirm keeps every tick. Escape is Not now.
 */
import { useEffect, useRef, type KeyboardEventHandler, type ReactNode } from "react";
import { Button, Page, Sentence, type PageLinePart } from "@ohmail/ui/base";
import { SettingNote, Sheet, TickList } from "@ohmail/ui/mail";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import type { SeedOffer } from "@ohmail/app-logic/mailboxes/first-run/seed-offer";
import type { SeedReview as SeedReviewModel } from "@ohmail/app-logic/mailboxes/first-run/use-seed-review";
import { takeSetupEscape } from "./focus.js";
import type { Say } from "./words.js";

/**
 * The people, as the field finds them, on their sheet. Whoever a rule already stands for is shown and is no press: it
 * is never written again. All or none acts on what the field shows and nothing past it, and whether it is offered is a
 * question about the whole list, so it does not come and go under a filter.
 */
function People({ review, busy, say }: { review: SeedReviewModel; busy: boolean; say: Say }): ReactNode {
  const people = review.shown;
  const allOn = review.actionable.length > 0 && review.shownChecked === review.actionable.length;
  /* A narrowed list starts at its top: the box it scrolls in goes back up when the field changes. */
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    for (let box = sheet.current?.parentElement; box; box = box.parentElement)
      if (/auto|scroll/.test(getComputedStyle(box).overflowY)) {
        box.scrollTop = 0;
        return;
      }
  }, [review.filter]);
  return (
    <div ref={sheet}>
      <Sheet kind="plain">
        <TickList
          figure={String(people.length)}
          words={say("seed.listWords", { count: people.length })}
          label={say("seed.listLabel")}
          find={{
            label: say("seed.filterLabel"),
            placeholder: say("seed.filterPlaceholder"),
            value: review.filter,
            onChange: review.setFilter,
          }}
          {...(review.bulkOffered
            ? {
                all: {
                  label: say(allOn ? "seed.deselectShown" : "seed.selectShown"),
                  onPress: () => {
                    if (!busy) review.setShown(!allOn);
                  },
                },
              }
            : {})}
          people={people.map((c) => ({
            id: c.address,
            /* Labels only: the tick and the decision it writes keep the STORED address. */
            name: c.name ?? displayAddress(c.address),
            address: displayAddress(c.address),
            count: `${c.messages}×`,
            said: say("seed.wroteN", { count: c.messages }),
            on: review.checked.has(c.address),
            settled: c.alreadyDecided || busy,
          }))}
          onTick={(address) => {
            if (!busy) review.toggle(address);
          }}
        />
      </Sheet>
    </div>
  );
}

/** The review the frame read (`SeedReviewContext`, read where its offer is worked out), drawn on the stage. */
export function SeedReview({
  review,
  offer,
  say,
}: {
  review: SeedReviewModel;
  offer: SeedOffer;
  say: Say;
}): ReactNode {
  const { phase } = review;
  const said = (key: "errorConnection" | null): string =>
    key === "errorConnection" ? say("seed.errorConnection") : say("seed.errorGeneric");
  const dismissOnEscape: KeyboardEventHandler<HTMLElement> = (event) => {
    /* A held repeat only widens the list; it is consumed but never acts as "Not now", nor reaches a page below. */
    if (!takeSetupEscape(event)) return;
    /* A narrowed list widens first: the Escape in the field takes back what was typed, the next one is Not now. */
    if (review.filter !== "") {
      review.setFilter("");
      return;
    }
    offer.later();
  };
  if (phase.at === "loading")
    return (
      <Page acts={null}>
        <Sentence size="xl" level={1} end="hot">
          {say("seed.loading")}
        </Sentence>
      </Page>
    );
  if (phase.at === "unavailable")
    return (
      <Page
        /* Its own page: a press that holds the keys here is never the one that confirms people on the next. */
        key="unavailable"
        line={said(phase.said)}
        onKeyDown={dismissOnEscape}
        acts={
          <div className="mbx-run-acts" data-again="">
            <Button kind="ink" busy={phase.asking === true} onPress={review.again}>
              {say("mailboxes.tryAgain")}
            </Button>
            <Button kind="quiet" onPress={offer.later}>
              {say("seed.later")}
            </Button>
          </div>
        }
      >
        <Sentence size="xl" level={1} end="hot">
          {say("seed.errorTitle")}
        </Sentence>
      </Page>
    );
  if (review.nothing) {
    if (!offer.reopened) return null;
    return (
      <Page
        onKeyDown={dismissOnEscape}
        acts={
          <Button kind="two" onPress={offer.later}>
            {say("seed.close")}
          </Button>
        }
      >
        <Sentence size="xl" level={1} end="hot">
          {say("seed.nothingToDecide")}
        </Sentence>
      </Page>
    );
  }
  const busy = phase.at === "confirming";
  const failure = phase.at === "ready" && phase.error !== undefined ? said(phase.error) : null;
  const { candidates, excluded } = phase.review;
  const ticked = review.checked.size;
  const line: PageLinePart[] = [{ heavy: say("seed.summary") }, { note: say("seed.laterLine") }];
  return (
    <Page
      {...(failure === null ? {} : { refusal: [say("seed.errorTitle"), failure] as const })}
      onKeyDown={busy ? undefined : dismissOnEscape}
      /* The answers stay in the window: the list under them scrolls in its own box. */
      listBelow
      line={line}
      material={
        <div className="mbx-run-material">
          {/* THE REFUSAL SITS ABOVE THE LIST, NOT INSTEAD OF IT: every tick is still on screen and one press tries again. */}
          {failure === null ? null : <SettingNote>{say("seed.errorRetry")}</SettingNote>}
          <People review={review} busy={busy} say={say} />
          {excluded.length ? (
            <details className="mbx-run-folded">
              <summary>{say("seed.excludedSummary", { count: excluded.length })}</summary>
              <ul className="mbx-run-list">
                {excluded.map((e) => (
                  <li key={e.address} className="mbx-run-row">
                    <span>{displayAddress(e.address)}</span>
                    <span>{say(`seed.excluded.${e.reason}`)}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {offer.reopened ? <SettingNote>{say("seed.reopenConsequence")}</SettingNote> : null}
        </div>
      }
      acts={
        <div className="mbx-run-acts">
          <Button kind="ink" size="l" disabled={ticked === 0} busy={busy} onPress={review.confirm}>
            {busy ? say("seed.confirming") : say("seed.confirm", { count: ticked })}
          </Button>
          <Button kind="quiet" disabled={busy} onPress={offer.later}>
            {say("seed.later")}
          </Button>
        </div>
      }
    >
      <Sentence size="xl" level={1} end="hot">
        {say(offer.fresh ? "seed.titleMore" : "seed.title", { count: candidates.length })}
      </Sentence>
    </Page>
  );
}
