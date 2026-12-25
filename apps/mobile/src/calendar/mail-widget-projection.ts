import { type MailWidgetRecord, type MailWidgetRow, widgetMailLine } from "./mail-widget-record";
import {
  arrivalMs, consentPartition, foldOhboxRows, FOLDER_OF_VIEW, isOwnSent, messagesIn, ohboxView, presentationReader, screenerSegments,
  triagePiles, type EngineMessage, type EntityReader,
} from "../state/surface";

function row(message: EngineMessage, members: readonly EngineMessage[], showDetails: boolean): MailWidgetRow {
  const squares = members.slice(0, 7).reverse().map((letter) => isOwnSent(letter) ? "s" : letter.unread ? "u" : "r").join("");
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
  const view = ohboxView(presented);
  const folded = foldOhboxRows({ resurfaced: [], new: view.newForYou, earlier: view.previouslySeen }, [], presented);
  const unread = [...folded.new, ...folded.earlier].filter((entry) => entry.unreadCount > 0);
  const answers = triagePiles(presented).replyLater;
  return {
    foot: {
      news: Math.min(9999, messagesIn(presented, FOLDER_OF_VIEW.reads).filter((item) => item.unread).length),
      receipts: Math.min(9999, messagesIn(presented, FOLDER_OF_VIEW.receipts).filter((item) => item.unread).length),
    },
    unread: Math.min(9999, unread.length),
    waiting: Math.min(9999, screenerSegments(presented).waitingTotal),
    later: Math.min(9999, answers.length),
    rows: unread.slice(0, 5).map((entry) => row(entry.openTarget, entry.members, showDetails)),
    answers: answers.slice(0, 5).flatMap((entry) => {
      const letter = entry.messageId === undefined ? undefined : presented.get<EngineMessage>("message", entry.messageId);
      const members = (entry.memberIds ?? []).flatMap((id) => presented.get<EngineMessage>("message", id) ?? []);
      return letter === undefined ? [] : [row(letter, members.length > 0 ? members : [letter], showDetails)];
    }),
  };
}
