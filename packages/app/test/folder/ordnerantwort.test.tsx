/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import frameDe from "../../messages/frame.de.json" with { type: "json" };
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import { TextProvider } from "../../src/text/index.js";
import { FolderRailSeat } from "../../src/folder/RailSeat.js";
const world = vi.hoisted(() => ({
  report: vi.fn(),
  summary: vi.fn(),
  press: null as null | { dispatchPress: (act: unknown) => Promise<{ kind: string }> },
}));
type RailRun = (act: { kind: string; folderId: string; mailboxId: string; name: string }) => Promise<void>;
const seat = vi.hoisted(() => ({ run: null as RailRun | null }));
vi.mock("../../src/folder/FolderRail.js", () => ({
  FolderRail: (props: { writable?: { run?: RailRun } }) => {
    seat.run = props.writable?.run ?? null;
    return null;
  },
}));
vi.mock("@ohmail/app-logic/folder", async (load) => ({
  ...(await load<typeof import("@ohmail/app-logic/folder")>()),
  useFolderRailLive: () => ({ ready: true, folders: [], messages: [] }),
}));
vi.mock("@ohmail/app-logic/consent", () => ({
  useConsent: () => ({ foldersStorable: true, folderMailboxesOff: {} }),
}));
vi.mock("@ohmail/app-logic/mail-state", () => ({
  useMailState: () => ({ mailboxes: [{ id: "box", address: "ada@example.org", status: "active" }] }),
}));
vi.mock("@ohmail/app-logic/mail-state/mail-state", () => ({ isRemovedMailbox: () => false }));
vi.mock("@ohmail/app-logic/reader", () => ({ mailboxAddressCount: () => 1 }));
vi.mock("@ohmail/app-logic/session/sync-scheduler", () => ({ syncMayRead: () => true }));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: { engine: {}, session: { scope: "test" }, wires: { folderSummary: world.summary } },
    route: { place: "ohbox" },
    commands: {},
    report: world.report,
    plan: {},
  }),
  useDragFeed: () => null,
}));
vi.mock("../../src/frame/feeds.js", () => ({ useSignal: () => null }));
vi.mock("../../src/frame/room.js", () => ({ usePressWhereOn: () => world.press }));
const create = { kind: "folder_create", folderId: "trips", mailboxId: "box", name: "Trips" };
function holdRefusal(): () => void {
  let refuse!: (verdict: { kind: string }) => void;
  const holding = new Promise<{ kind: string }>((resolve) => {
    refuse = resolve;
  });
  world.press = { dispatchPress: () => holding };
  return () => refuse({ kind: "refused" });
}
afterEach(() => {
  cleanup();
  seat.run = null;
  world.press = null;
  world.report.mockClear();
});

it("a refusal that lands after a switch to German is said in German", async () => {
  const refuse = holdRefusal();
  const view = render(
    <TextProvider locale="en" messages={frameEn} timeZone="UTC">
      <FolderRailSeat />
    </TextProvider>,
  );
  const run = seat.run;
  expect(run).not.toBeNull();
  const pressing = run!(create);
  view.rerender(
    <TextProvider locale="de" messages={frameDe} timeZone="UTC">
      <FolderRailSeat />
    </TextProvider>,
  );
  await act(async () => {
    refuse();
    await pressing;
  });
  expect(world.report).toHaveBeenCalledTimes(1);
  expect(world.report).toHaveBeenCalledWith(frameDe.rail.folderVerbFailed);
});

it("the same refusal on a screen that stays English is said in English", async () => {
  const refuse = holdRefusal();
  render(
    <TextProvider locale="en" messages={frameEn} timeZone="UTC">
      <FolderRailSeat />
    </TextProvider>,
  );
  const pressing = seat.run!(create);
  await act(async () => {
    refuse();
    await pressing;
  });
  expect(world.report).toHaveBeenCalledTimes(1);
  expect(world.report).toHaveBeenCalledWith(frameEn.rail.folderVerbFailed);
});
