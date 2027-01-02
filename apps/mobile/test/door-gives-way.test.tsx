/** @vitest-environment jsdom */
/**
 * WHEN THE DOOR LEAVES BY ITSELF. A door nobody asked for gives way to an open mailbox and to a start that goes on, as
 * does the list asked for while the account was still opening. A press that holds it is looked at again when it ends, or
 * an account opened meanwhile would leave the list standing.
 */
import { act, createElement as h } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { mount } from "./_rendered-dom";

const scene = vi.hoisted(() => ({
  conn: { state: { k: "idle" }, profiles: [] } as { state: object; profiles: object[] },
  left: [] as string[],
  busy: false,
  host: null as null | { settled?: () => void },
}));

vi.mock("react-native", async () => ({
  ...(await import("./_rendered-dom")).rnDom,
  useColorScheme: () => "light",
  BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
  Keyboard: { addListener: () => ({ remove: () => undefined }) },
}));
vi.mock("expo-camera", () => ({ CameraView: () => null, useCameraPermissions: () => [null, async () => ({ granted: false })] }));
vi.mock("expo-crypto", () => ({ getRandomBytes: () => new Uint8Array(16) }));
vi.mock("expo-router", () => ({ router: { replace: (to: string) => void scene.left.push(to), canGoBack: () => false } }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("../src/net/connection", () => ({ useConnection: () => scene.conn }));
vi.mock("../src/ui/useNotifyPermission", () => ({ useNotifyPermission: () => ({ open: false, answer: () => undefined }) }));
vi.mock("../src/ui/NotifyPermission", () => ({ NotifyPermission: () => null }));
vi.mock("../src/ui/AppLock", () => ({ AppLockSetting: () => null }));
vi.mock("../src/ui/posture/posture-native", () => ({ nativePosture: () => null }));
vi.mock("../src/ui/base", () => ({ Txt: () => null }));
vi.mock("../src/variant-native", async () => ({ APP: (await import("../src/variant")).variantOfAppId("app.ohcal") }));
vi.mock("../src/engine/notification-permission-native", () => ({ openNotificationSettings: async () => undefined }));
vi.mock("../src/engine/engine-artifact", () => ({ phoneEngineStart: () => null }));
vi.mock("../src/shell/shell-stores-native", () => ({ markCalendarCopiesPrepared: () => undefined, sha256Hex: vi.fn() }));
vi.mock("../src/shell/doors", () => ({ wakeShell: () => undefined }));
vi.mock("../src/shell/shell-native", () => ({ shellNative: () => null, shellView: () => () => null }));
vi.mock("../src/shell/door-host", () => ({
  DoorHost: class {
    constructor(deps: { settled?: () => void }) { scene.host = deps; }
    busy() { return scene.busy; }
    changed() {}
    send() {}
    close() {}
  },
}));

import { DoorScreen } from "../src/shell/DoorScreen";

const open = { k: "shell", session: { profile: { id: "row-1" } } };
afterEach(() => {
  scene.conn = { state: { k: "idle" }, profiles: [] };
  scene.left.splice(0);
  scene.busy = false;
});

it.each([["an open mailbox", open], ["a start that goes on", { k: "starting" }]])("gives way to %s", (_name, state) => {
  const view = mount(h(DoorScreen, { asked: null }));
  expect(scene.left).toEqual([]);
  scene.conn = { state, profiles: [] };
  view.render(h(DoorScreen, { asked: null }));
  expect(scene.left).toEqual(["/"]);
  view.unmount();
});

it("stays where a person asked for the list", () => {
  scene.conn = { state: open, profiles: [] };
  const view = mount(h(DoorScreen, { asked: "servers" }));
  expect(scene.left).toEqual([]);
  view.unmount();
});

it("gives way to the account that was opening when a person asked for the list", () => {
  scene.conn = { state: { k: "connecting", origin: "https://mail.example" }, profiles: [] };
  const view = mount(h(DoorScreen, { asked: "servers" }));
  expect(scene.left).toEqual([]);
  scene.conn = { state: open, profiles: [] };
  view.render(h(DoorScreen, { asked: "servers" }));
  expect(scene.left).toEqual(["/"]);
  view.unmount();
});

it("leaves once the press that held it has ended", () => {
  scene.busy = true;
  scene.conn = { state: open, profiles: [] };
  const view = mount(h(DoorScreen, { asked: null }));
  expect(scene.left).toEqual([]);
  scene.busy = false;
  act(() => scene.host!.settled?.());
  expect(scene.left).toEqual(["/"]);
  view.unmount();
});
