import { useRef, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { Avatar, Button, Menu, MenuItem, Page, RadioLines, Slot, Tag } from "@ohmail/ui/base";
import { drawsNoWords } from "@ohmail/app-logic/reader";
import { useDecisionChoice } from "@ohmail/app-logic/mailboxes/first-run/use-decide";
import type { FirstRunSender } from "@ohmail/app-logic/mailboxes/first-run/ground";
import { DoorSheet } from "../../doors/stage/DoorSheet.js";
import { SaidWith } from "../../text/Said.js";
import { useText } from "../../text/index.js";
import { StepForm, stepTop, type StepProps } from "./parts.js";
import { usePlaceKey } from "./place-key.js";
import { PLACES } from "./words.js";

export function Decide({ run, say }: StepProps): ReactNode {
  const sender = run.about.sender;
  const onboarding = useText("onboarding");
  const anchor = useRef<HTMLButtonElement>(null);
  const placeOf = usePlaceKey(sender?.address, run.mailbox?.id);
  const [how, setHow] = useDecisionChoice<"keyboard" | "pointer" | null>(
    run.mailbox?.id,
    sender?.address,
    null,
  );
  const open = how !== null;
  const toggle = (event: MouseEvent<HTMLButtonElement>): void =>
    open ? setHow(null) : setHow(event.detail === 0 ? "keyboard" : "pointer");
  const [place, setPlace] = useDecisionChoice<(typeof PLACES)[number]>(
    run.mailbox?.id,
    sender?.address,
    PLACES[0],
  );
  const other = place.to === "screened" ? PLACES[0] : PLACES[3];
  if (sender === null || run.wait.awaiting) {
    return (
      <StepForm run={run} submit={run.acts.away}>
        <Page
          {...stepTop(run, say)}
          acts={
            <Button kind="two" type="submit">
              {say("onboarding.pullLeave")}
            </Button>
          }
        >
          <p className="mbx-run-status" role="status">
            {say(run.wait.awaiting ? "onboarding.windowCheckingHolder" : "onboarding.decideLoading")}
          </p>
          {run.wait.slow ? (
            <Button kind="two" disabled={run.wait.retrying} onPress={run.wait.retry}>
              {say("onboarding.resumeRetry")}
            </Button>
          ) : null}
        </Page>
      </StepForm>
    );
  }

  const { decide } = run;
  /* The Screener's own number, whichever mailbox the run is about: the next page leads there. */
  const waiting = Math.max(1, sender.waiting);
  const keys = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return;
    const choice = placeOf(event);
    if (choice !== undefined && choice !== "first") run.acts.decide(choice.to, false);
  };
  const top = stepTop(run, say);
  return (
    <Page
      {...top}
      columns={2}
      aside={
        <span className="mbx-run-row">
          <Tag>{say("onboarding.decideLeft", { count: waiting })}</Tag>
          {top.aside}
        </span>
      }
      material={
        <div className="mbx-run-material" role="group" aria-label={sender.name} tabIndex={0} onKeyDown={keys}>
          <Held sender={sender} say={say} />
          {decide.sharedDomain ? null : (
            <div className="mbx-run-row">
              <RadioLines<"sender" | "domain">
                kind="switch"
                label={say("screener.barScopeAria")}
                value={decide.scope}
                onChange={decide.setScope}
                options={[
                  { value: "sender", label: say("screener.barScopeSender") },
                  { value: "domain", label: say("screener.barScopeDomain") },
                ]}
              />
            </div>
          )}
        </div>
      }
      acts={
        <>
          <Button size="l" onPress={() => run.acts.decide(place.to, false)}>
            {say(place.name)}
          </Button>
          <Button
            kind="two"
            size="l"
            keyHint={other.key}
            shortcut={other.key}
            onPress={() => run.acts.decide(other.to, false)}
          >
            {say(other.name)}
          </Button>
        </>
      }
    >
      <SaidWith
        level={1}
        parts={onboarding.rich("decideGoes", {
          name: sender.name,
          place: () => <PlaceSlot anchor={anchor} open={open} name={say(place.name)} onPress={toggle} />,
        })}
      />
      <DestinationMenu
        anchor={anchor}
        open={open}
        fromKeyboard={how === "keyboard"}
        close={() => setHow(null)}
        place={place}
        choose={setPlace}
        senderAddress={sender.address}
        mailboxId={run.mailbox?.id}
        say={say}
      />
    </Page>
  );
}

/** The place word in the sentence: the one control that opens the menu. */
function PlaceSlot({
  anchor,
  open,
  name,
  onPress,
}: {
  anchor: RefObject<HTMLButtonElement | null>;
  open: boolean;
  name: string;
  onPress: (event: MouseEvent<HTMLButtonElement>) => void;
}): ReactNode {
  return (
    <Slot kind="fill" ref={anchor} expanded={open} onPress={onPress}>
      {name}
    </Slot>
  );
}

/** Who waits, and the letter the answer is about: nobody can say where a name belongs without seeing what it wrote. */
function Held({ sender, say }: { sender: FirstRunSender; say: StepProps["say"] }): ReactNode {
  const { letter } = sender;
  return (
    <DoorSheet kind="facts">
      <div className="mbx-run-row">
        <Avatar name={sender.name} address={sender.address} size="s" /> <span>{sender.address}</span>
        <Tag>{say("onboarding.decideHeld", { count: sender.held })}</Tag>
      </div>
      {letter === undefined ? null : (
        <div className="mbx-run-letter">
          <p className="mbx-run-subject">
            {drawsNoWords(letter.subject) ? say("onboarding.decideNoSubject") : letter.subject}
          </p>
          {drawsNoWords(letter.begins) ? null : <p className="mbx-run-begins">{letter.begins}</p>}
        </div>
      )}
    </DoorSheet>
  );
}

/** Choosing a destination changes the sentence. The action below it files the sender. */
function DestinationMenu({
  anchor,
  open,
  fromKeyboard,
  close,
  place,
  choose,
  senderAddress,
  mailboxId,
  say,
}: {
  anchor: RefObject<HTMLButtonElement | null>;
  open: boolean;
  fromKeyboard: boolean;
  close: () => void;
  place: (typeof PLACES)[number];
  choose: (place: (typeof PLACES)[number]) => void;
  senderAddress: string;
  mailboxId: string | undefined;
  say: StepProps["say"];
}): ReactNode {
  const placeOf = usePlaceKey(senderAddress, mailboxId);
  const pick = (choice: (typeof PLACES)[number]): void => {
    choose(choice);
    close();
  };
  return (
    <Menu
      anchor={anchor}
      open={open}
      label={say("onboarding.decidePlace")}
      initialFocusOnTouch={fromKeyboard}
      onClose={close}
      onKey={(event) => {
        const choice = placeOf(event);
        if (choice !== undefined && choice !== "first") pick(choice);
        return choice !== undefined;
      }}
    >
      {PLACES.map((choice) => (
        <MenuItem
          key={choice.to}
          checked={choice.to === place.to}
          keyHint={choice.key}
          onPress={() => pick(choice)}
        >
          {say(choice.name)}
        </MenuItem>
      ))}
    </Menu>
  );
}
