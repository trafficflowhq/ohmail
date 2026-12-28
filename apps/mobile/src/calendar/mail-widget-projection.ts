import { type MailWidgetRecord, type MailWidgetRow, widgetMailLine } from "./mail-widget-record";
import {
  arrivalMs, consentPartition, feedPartition, isOwnSent, ohboxRows, presentationReader, screenerSegments,
  triagePiles, type EngineMessage, type EntityReader,
} from "../state/surface";

const mark = (letter: EngineMessage) => (isOwnSent(letter) ? "s" : letter.unread ? "u" : "r");

function row(message: EngineMessage, members: readonly EngineMessage[], showDetails: boolean, unreadRow = false): MailWidgetRow {
  // Seven squares only; swap the oldest slot for an unread letter that sits further back.
  const shown = members.slice(0, 7);
  if (unreadRow && members.length > 7 && !shown.some((letter) => mark(letter) === "u")) {
    const unread = members.find((letter) => mark(letter) === "u");
    if (unread) shown[6] = unread;
  }
  const squares = shown.reverse().map(mark).join("");
  const sensitivity = message.sensitivity;
  const mayShowDetails = showDetails && sensitivity?.sensitive === false && sensitivity.category === null;
  const sender = mayShowDetails ? widgetMailLine(message.from.name) : null;
  const subject = mayShowDetails ? widgetMailLine(message.subject) : null;
  // Dates before the epoch project negative; the widget reader only knows zero as unknown time.
  return { id: message.id, squares, at: Math.max(0, arrivalMs(message) ?? 0),
    ...(sender && subject ? { details: { sender, subject } } : {}) };
}

/** Project the account's visible Ohbox and piles. Open shows permitted sender names and subjects. */
export function mailWidgetRecord(reader: EntityReader, showDetails = false): MailWidgetRecord {
  const presented = presentationReader(reader, consentPartition(reader));
  const folded = ohboxRows(presented);
  const unread = [...folded.resurfaced, ...folded.new, ...folded.earlier].filter((entry) => entry.unreadCount > 0);
  const answers = triagePiles(presented).replyLater;
  return {
    foot: {
      news: Math.min(9999, feedPartition(presented, "reads").newCount),
      receipts: Math.min(9999, feedPartition(presented, "receipts").newCount),
    },
    unread: Math.min(9999, unread.reduce((sum, entry) => sum + entry.unreadCount, 0)),
    waiting: Math.min(9999, screenerSegments(presented).waitingTotal),
    later: Math.min(9999, answers.length),
    rows: unread.slice(0, 5).map((entry) => row(entry.openTarget, entry.members, showDetails, true)),
    answers: answers.slice(0, 5).flatMap((entry) => {
      const letter = entry.messageId === undefined ? undefined : presented.get<EngineMessage>("message", entry.messageId);
      const members = (entry.memberIds ?? []).flatMap((id) => presented.get<EngineMessage>("message", id) ?? []);
      return letter === undefined ? [] : [row(letter, members.length > 0 ? members : [letter], showDetails)];
    }),
  };
}
