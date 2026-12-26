/** @vitest-environment jsdom */
import { TextProvider } from "../src/text/index.js";
import { useJunkWindow } from "@ohmail/app-logic/screener/junk-window";
import { usePileNote } from "@ohmail/app-logic/lists/pile-note";
import { useSeedOffer } from "@ohmail/app-logic/mailboxes/first-run/seed-offer";
import { readChannels, writeChannels, subscriptionWanted } from "@ohmail/app-logic/notices/browser-channels";
import { changeFolderPin } from "../src/folder/RailSeat.js";
import { cycleMailLayout } from "../src/mail/ground/MailKeys.js";
import { dismissOrganizingNotice } from "../src/ohbox/OhboxHead.js";
import { agendaWriter } from "../src/calendar/use-agenda-panel.js";
import { saveCalendarNotice } from "../src/settings/browser/MailSettings.js";
import { useNotificationSettings } from "../src/settings/browser/use-notification-settings.js";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { ConsentContext } from "@ohmail/app-logic/consent";
import { useReadingChoices } from "../src/settings/browser/GeneralSettings.js";
import { useSharedAppearance } from "../src/mail/ground/ConsentMount.js";
import { useFaceSettings } from "../src/settings/browser/face-settings.js";
import { useTagsPreference, TagsPreference } from "../src/tags/preference.js";
import { TrashInSidebar, useTrashInSidebar } from "../src/mail-state/trash-in-sidebar.js";
import { useSearchSort } from "../../app-logic/src/search/order.js";

const theme = vi.hoisted(() => ({
  deviceFaceExplicit: false,
  layoutEnabled: true,
  palette: "nord",
  setPalette: vi.fn(),
}));
vi.mock("@ohmail/ui/theme", async (original) => ({
  ...(await original<typeof import("@ohmail/ui/theme")>()),
  useOptionalTheme: () => theme,
  useTheme: () => theme,
}));
const scope = "display";
function fixture() {
  const change = vi.fn();
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <TextProvider locale="en" timeZone="UTC" messages={{ settings: { notifyClosedBody: "Mail" } }}>
        <ConsentContext.Provider value={{ preferences: { values: {}, change } } as never}>
          <TagsPreference scope={scope}>
            <TrashInSidebar scope={scope}>{children}</TrashInSidebar>
          </TagsPreference>
        </ConsentContext.Provider>
      </TextProvider>
    );
  }
  return { change, wrapper };
}
function controls() {
  const { wrapper, change } = fixture();
  const hook = renderHook(
    () => ({
      reading: useReadingChoices(scope),
      tags: useTagsPreference(),
      trash: useTrashInSidebar(),
      sort: useSearchSort(scope, false),
      look: useFaceSettings(
        { accountWrite: null },
        () => "",
        () => {},
      ),
    }),
    { wrapper },
  );
  return { ...hook, change };
}

it("keeps an account writer at each reading, search, tag and palette control", () => {
  theme.deviceFaceExplicit = false;
  const { result, change, unmount } = controls();
  const { reading, tags, trash, sort, look } = result.current;
  const check = (member: string, value: unknown, press: () => void) => {
    change.mockClear();
    act(press);
    expect(change.mock.calls, member).toEqual([[{ member, value, mode: "edit", action: "set" }]]);
  };
  for (const member of ["imageQuality", "afterVerb"] as const) {
    const choice = reading[member];
    const next = choice.choices.find((item) => item !== choice.value)!;
    check(member, next, () => choice.set(next));
  }
  check("mailboxChip", false, () => reading.mailboxChip.set(false));
  check("subjectHeading", "each", () => reading.subject.set("each"));
  check("threadOrder", "top", () => reading.threadOrder.set("top"));
  check("tagsEnabled", false, () => tags.setEnabled(false));
  check("trashInSidebar", true, () => trash.set(true));
  check("searchSort", "sender", () => sort[1]("sender"));
  check("palette", "lumon", () => look.palette?.set("lumon"));
  unmount();
});

it("keeps an account writer from repainting a pinned palette until the account governs again", () => {
  theme.deviceFaceExplicit = true;
  theme.setPalette.mockClear();
  const hook = renderHook(() => useSharedAppearance("lumon", undefined));
  expect(theme.setPalette).not.toHaveBeenCalled();
  const { result, change, unmount } = controls();
  act(() => result.current.look.palette?.set("gruvbox"));
  expect(change).not.toHaveBeenCalled();
  expect(theme.setPalette).toHaveBeenCalledWith("gruvbox");
  theme.deviceFaceExplicit = false;
  hook.rerender();
  expect(theme.setPalette).toHaveBeenLastCalledWith("lumon");
  hook.unmount();
  unmount();
});

it("keeps an account writer at each mail and calendar notification control", () => {
  const { wrapper, change } = fixture();
  const door = { permission: () => "granted", emitter: "none" } as const;
  const hook = renderHook(
    () =>
      useNotificationSettings(door as never, scope, true, {
        readChannels,
        writeChannels,
        subscriptionWanted,
      }),
    { wrapper },
  );
  for (const member of ["ohbox", "pairing", "scheduled", "screener"] as const) {
    const { channels, set } = hook.result.current;
    const value = !channels[member];
    act(() => set({ ...channels, [member]: value }));
    expect(change).toHaveBeenLastCalledWith({ member, value, mode: "edit", action: "set" });
  }
  hook.unmount();
  const view = { values: {}, change, rejected: false };
  const save = saveCalendarNotice(view, scope);
  for (const member of [
    "cal_alert",
    "cal_summary",
    "cal_invitation",
    "cal_answer",
    "cal_change",
    "cal_found",
  ] as const) {
    save(member, true);
    expect(change).toHaveBeenLastCalledWith({ member, value: true, mode: "edit", action: "set" });
  }
  save("summaryAt", 620);
  expect(change).toHaveBeenLastCalledWith({
    member: "summaryMinute",
    value: 620,
    mode: "edit",
    action: "set",
  });
  agendaWriter(view, vi.fn())(true);
  expect(change).toHaveBeenLastCalledWith({
    member: "dayAgendaClosed",
    value: true,
    mode: "edit",
    action: "set",
  });
});

it("keeps an account writer at pins, layout and each dismissal", async () => {
  const { wrapper, change } = fixture();
  const view = { values: {}, change, rejected: false };
  const id = crypto.randomUUID();
  changeFolderPin(view, { id }, "folder", "pin", vi.fn());
  expect(change).toHaveBeenLastCalledWith({ member: "folderPins", value: id, mode: "edit", action: "pin" });
  cycleMailLayout(view, { layout: "classic", setLayout: vi.fn() } as never);
  expect(change).toHaveBeenLastCalledWith({ member: "layout", value: "zero", mode: "edit", action: "set" });
  const notice = JSON.stringify(["stopped", true, [id]]);
  dismissOrganizingNotice(view, notice, { set: vi.fn() });
  expect(change).toHaveBeenLastCalledWith({
    member: "organizingNotice",
    value: notice,
    mode: "edit",
    action: "add",
  });
  const seed = renderHook(
    () =>
      useSeedOffer({
        demo: false,
        known: true,
        supported: true,
        hasMailbox: true,
        seedConfirmedAt: null,
        scope,
      }),
    { wrapper },
  );
  act(() => seed.result.current.later());
  expect(change).toHaveBeenLastCalledWith({ member: "seedReview", value: "1", mode: "edit", action: "set" });
  seed.unmount();
  const door = { pileUnscreened: async () => ({ total: 4, atLeast: false }) };
  for (const pile of ["news", "receipts"] as const) {
    const hook = renderHook(() => usePileNote(door as never, pile, true, vi.fn(), scope), { wrapper });
    await waitFor(() => expect(hook.result.current).toBeTruthy());
    act(() => hook.result.current?.dismiss());
    expect(change).toHaveBeenLastCalledWith({ member: pile + "Note", value: 4, mode: "edit", action: "set" });
    hook.unmount();
  }
  const wire = {
    list: async () => ({ mailboxes: [], items: [] }),
    sweepPreview: async () => ({ mailboxes: [{ id, candidates: 2 }], movable: 2 }),
  };
  const junk = renderHook(() => useJunkWindow(true, vi.fn(), wire as never, vi.fn() as never), { wrapper });
  await waitFor(() => expect(junk.result.current.sweep.phase).toBe("offer"));
  act(() => junk.result.current.sweep.dismiss());
  expect(change).toHaveBeenLastCalledWith({
    member: "junkSweep",
    value: id + ":2",
    mode: "edit",
    action: "set",
  });
  junk.unmount();
});
