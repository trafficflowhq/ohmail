import { useId, type ReactNode } from "react";
import { Button } from "../../base/Primitives/Button.js";
import { DescriptionWords } from "../../base/DescriptionWords.js";
import { CalendarSquare } from "../Grids/CalendarSquare.js";
import type { CalendarTone } from "../tone.js";
import "./invitation-card.css";

export interface InvitationCardProps {
  /** What it is: "Invitation", "New time proposed". */
  kind: string;
  title: string;
  /** The time in full, and the time it replaced, struck before it. */
  when: string;
  compactWhen?: string;
  compactNote?: string;
  was?: string;
  /** The place, who it is from: a quiet line each. */
  lines?: readonly ReactNode[];
  /** What stands around it, two lines at most: the neighbour's square, its time and title, and a tag (overlaps, free). */
  around?: readonly { tone?: CalendarTone; text: string; tag: string }[];
  /** The answer: the answer switch. Left out for a sender who still waits at the door. */
  answers?: ReactNode;
  /** Where it goes: a sentence that is a control, with the calendar as a slot and its dot. */
  goes?: ReactNode;
  /** The way to the event on the calendar, as a word. */
  show?: { label: string; onPress?: () => void };
  /** A one-line summary placed above a long letter. It keeps the same answer controls as the full card. */
  compact?: boolean;
  /** Its day as a calendar leaf beside the words. */
  date?: { month: string; day: string };
}

/**
 * An invitation, in the letter it came in: answered where it is read. The answer goes to its
 * sender at once, so there is no second place for it in mail.
 */
export function InvitationCard({
  kind,
  title,
  when,
  compactWhen,
  compactNote,
  was,
  lines,
  around,
  answers,
  goes,
  show,
  compact = false,
  date,
}: InvitationCardProps) {
  const leaf = date ? (
    <span className="oh-invcard-date" aria-hidden="true">
      <small className="oh-invcard-month">{date.month}</small>
      <b className="oh-invcard-day">{date.day}</b>
    </span>
  ) : null;
  const saidId = useId();
  if (compact) {
    const conflict = around?.[0];
    const conflictDescription = conflict && conflict.text ? `${conflict.tag} ${conflict.text}` : undefined;
    return (
      <div
        className="oh-invcard oh-invcard-compact"
        role="group"
        aria-label={kind}
        aria-description={conflictDescription}
        aria-describedby={conflictDescription ? saidId : undefined}
      >
        {conflictDescription ? <DescriptionWords id={saidId} text={conflictDescription} /> : null}
        {leaf}
        <span className="oh-invcard-compact-main">
          <span className="oh-invcard-heading">
            <b className="oh-text oh-display oh-invcard-title" title={title}>
              {title}
            </b>
            {compactNote && (
              <span className="oh-invcard-note" title={compactNote}>
                {compactNote}
              </span>
            )}
            {around?.[0] ? (
              <span
                className="oh-tag oh-invcard-tag"
                title={around[0].text}
                aria-hidden={conflictDescription ? true : undefined}
              >
                {around[0].tag}
              </span>
            ) : null}
          </span>
          {when && (
            <span className="oh-text oh-invcard-when" title={when}>
              <span className="oh-vh">{when}</span>
              <span aria-hidden="true" className="oh-invcard-full-when">
                {when}
              </span>
              {compactWhen && (
                <span aria-hidden="true" className="oh-invcard-short-when">
                  {compactWhen}
                </span>
              )}
            </span>
          )}
        </span>
        {answers ? <div className="oh-invcard-compact-action">{answers}</div> : null}
      </div>
    );
  }
  // Repeated cards say which appointment the show button opens.
  const showWords = [title, when].filter(Boolean).join(" ");
  const said = (
    <>
      <p className="oh-text oh-invcard-kind">{kind}</p>
      <h3 className="oh-text oh-display oh-invcard-title">{title}</h3>
      {when || was ? (
        <p className="oh-text oh-invcard-when">
          {was ? <s className="oh-invcard-was">{was}</s> : null}
          {when && was ? <span className="oh-vh">{", "}</span> : null}
          {when}
        </p>
      ) : null}
      {lines?.map((line, i) => (
        <p key={i} className="oh-text oh-invcard-line">
          {line}
        </p>
      ))}
      {around?.map((a, i) => (
        <p key={i} className="oh-text oh-invcard-around">
          {a.tone === undefined ? null : <CalendarSquare tone={a.tone} />}
          <span className="oh-invcard-text">{a.text}</span>
          <span className="oh-tag oh-invcard-tag">{a.tag}</span>
        </p>
      ))}
      {answers ? <div className="oh-invcard-answers">{answers}</div> : null}
      {goes || show ? (
        <div className="oh-invcard-foot">
          {goes ? <span className="oh-invcard-goes">{goes}</span> : null}
          <span className="oh-invcard-room" />
          {show ? <ShowWay show={show} saidId={saidId} words={showWords} /> : null}
        </div>
      ) : null}
    </>
  );
  if (!leaf) return <div className="oh-invcard">{said}</div>;
  return (
    <div className="oh-invcard oh-invcard-dated">
      {leaf}
      <div className="oh-invcard-said">{said}</div>
    </div>
  );
}

/** The way to the calendar, said with the appointment it opens, so two cards differ by ear. */
function ShowWay({
  show,
  saidId,
  words,
}: {
  show: NonNullable<InvitationCardProps["show"]>;
  saidId: string;
  words: string;
}) {
  return (
    <>
      <Button kind="quiet" size="s" onPress={show.onPress} describedBy={words ? saidId : undefined}>
        {show.label}
      </Button>
      {words ? <DescriptionWords id={saidId} text={words} /> : null}
    </>
  );
}
