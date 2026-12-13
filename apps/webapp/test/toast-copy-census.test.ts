import { sentCopyReport } from "@ohmail/app-logic/writing/mail-send";
import { parse, TYPE, type MessageFormatElement } from "@formatjs/icu-messageformat-parser";
import { expect, it } from "vitest";
import en from "../messages/en.json" with { type: "json" };
import de from "../messages/de.json" with { type: "json" };
// Check every branch, including nested plurals, before personal values are substituted.
function lines(parts: MessageFormatElement[]): string[] {
  return parts.reduce<string[]>(
    (prefixes, part) => {
      const choices =
        part.type === TYPE.plural || part.type === TYPE.select
          ? Object.values(part.options).flatMap((option) => lines(option.value))
          : [part.type === TYPE.literal ? part.value : part.type === TYPE.pound ? "6" : "Ada"];
      return prefixes.flatMap((prefix) => choices.map((choice) => prefix + choice));
    },
    [""],
  );
}
// Reports with historical names also enter the same slot.
const reports = new Set([
  "ohbox.pressStillRunning",
  "ohbox.pressQueuedOrganized",
  "ohbox.pressQueuedOrganizedUnknown",
  "ohbox.pressPartlyRefused",
  "ohbox.pressPartlyQueued",
  "ohbox.pressPartlyRetrying",
  "ohbox.refusedPress",
  "ohbox.deleteNoTrash",
  "ohbox.deleteFailed",
  "ohbox.deleteFailedMany",
  "ohbox.deleteQueuedMany",
  "ohbox.deleteReplayRetrying",
  "ohbox.deleteReplayFailed",
  "ohbox.deleteUndone",
  "ohbox.deleteUndoneMany",
  "ohbox.deleteUndoneLeft",
  "ohbox.deleteUndoneLeftMany",
  "screening.moveQueuedForOrganizer",
  "screening.deleteQueuedForOrganizer",
  "screening.routeReport",
  "drafts.reportDiscarded",
  "drafts.reportUndo",
  "session.noUndoHere",
  "compose.restoreDraft",
  "compose.cancelAlreadySent",
  "compose.cancelElsewhere",
  "compose.cancelUnknown",
  "compose.cancelUnreachable",
  "compose.changedElsewhere",
  "compose.changedElsewhereUnsaved",
  "compose.discardUndoKept",
  "compose.discardUndoUnsaved",
  "compose.keptAsNewElsewhere",
  "compose.needRecipient",
  "compose.notSentMany",
  "compose.notSentOpenBlocked",
  "compose.sentElsewhereMovedToDrafts",
  "compose.signatureRemoved",
  "drafts.bodyUnavailable",
  "drafts.discardChanged",
  "drafts.discardRefusedUnnamed",
  "drafts.discardSettled",
  "drafts.discardUnsupported",
  "drafts.discardedNotSent",
  "drafts.heldReopenBlocked",
  "drafts.reopenBlockedUnsaved",
  "screener.pendingDecided",
  "screener.pendingDecidedUnknown",
  "screener.readerRefused",
  "screener.readerRefusedUnknown",
  "screener.readerRefusedNobody",
  "screener.readerMoveRefused",
  "screener.readerMoveRefusedUnknown",
  "screener.readerMoveRefusedNobody",
  "screener.notFiled",
  "screener.heldReleaseFailed",
  "screener.junkFailed",
  "screener.junkRescueDismissFailed",
  "screener.junkRescueDismissed",
  "screener.junkRescueFailed",
  "screener.unscreenedFailed",
  "screener.unscreenedMoved",
  "screener.unscreenedMovedNone",
  "screener.unscreenedWaiting",
  "reader.replyCopyWaiting",
  "shortcuts.nothingToUndo",
  "devices.webGroupDone",
  "write.files.refused",
  "write.files.unreadable",
  "write.forwardSelection.count",
  "write.forwardSelection.sensitive",
  "desktopDoor.linkNotOpened",
  "desktopDoor.linkNoBrowser",
  "desktopDoor.linkAddressCopied",
  "desktopDoor.linkAddressNotCopied",
]);
function collect(table: object, prefix = ""): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const [key, value] of Object.entries(table)) {
    const path = prefix + key;
    if (value && typeof value === "object") {
      for (const [nested, words] of collect(value, path + ".")) result.set(nested, words);
    } else if (
      reports.has(path) ||
      /toast|^screening\.(verdict|subjectRule)|^sentCopy\.(missing|waiting)|^action\.report\./i.test(path)
    ) {
      result.set(path, lines(parse(value)));
    }
  }
  return result;
}

it("keeps both translations of each toast within one line", () => {
  // At 720px, reserve 144px for the button and spacing and average 7.2px per character.
  const a = collect(en);
  const b = collect(de);
  expect([...a.keys()].sort()).toEqual([...b.keys()].sort());
  for (const deck of [a, b]) {
    for (const [key, words] of deck) {
      for (const word of words) {
        expect(word.trim(), key).not.toBe("");
        expect(word.length, key).toBeLessThanOrEqual(80);
        expect(word, key).not.toMatch(/\bohmail\b/i);
      }
    }
  }
});

it("covers decisions handed to another device and reader load failures", () => {
  for (const table of [en, de]) {
    const entries = collect(table);
    for (const key of ["screener.pendingDecided", "screener.pendingDecidedUnknown"]) {
      expect.soft(entries.has(key), key).toBe(true);
    }
    expect.soft(table.body.liveUnreachable).not.toMatch(/ohmail/i);
    expect.soft(table.body.liveUnreachable).toMatch(/try again|erneut/i);
  }
});

it("says delivery once in every combined copy report and preserves the deadline", () => {
  for (const table of [en, de]) {
    const outcomes = [table.compose.toastSent, table.compose.toastEarlierWent, table.reply.toastSent,
      table.reply.toastForwarded, table.reply.toastSentAndDone, table.reply.toastSentFilingIncomplete];
    for (const [key, detail] of Object.entries(table.sentCopy)) {
      if (!/^(waiting|missing)/.test(key)) continue;
      for (const outcome of outcomes) {
        const combined = sentCopyReport(outcome, detail.replace("{time}", "Friday 15:30"));
        expect.soft(combined).not.toContain("..");
        expect.soft(combined.length, combined).toBeLessThanOrEqual(80);
        expect.soft(detail, combined).not.toMatch(/^(Sent|Gesendet)\b/);
        if (key.endsWith("Until")) expect.soft(combined).toContain("Friday 15:30");
      }
    }
  }
});
