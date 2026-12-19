/** @vitest-environment jsdom */
import { act, createElement as h, useState, useContext } from "react";
import { expect, it, vi } from "vitest";
import { mount } from "./_rendered-dom";
import { AppLockGate } from "../src/ui/AppLock";
import { IDBFactory } from "fake-indexeddb";
import { KeptIdbStore } from "../web/src/kept-store";
import { MirrorViewport,OhboxStartupContext,SavedOhboxList } from "@ohmail/app/mail";
import { bindAccessVerdicts,recordVerdict,resetAccessVerdictsForTests } from "../src/state/access-verdict";
import RootLayout from "../app/_layout";
import Shell from "../app/shell";

const rig = vi.hoisted(() => ({page:()=>null as React.ReactNode,providers:({children}:{children:React.ReactNode})=>children,
  session:{profile:{id:"paired",flavor:"managed"},lifetime:new AbortController().signal,ownerKey:"scope"},
  change: (_: string) => {} }));
vi.mock("react-native", () => ({
  Platform:{OS:"android"},
  AppState: {
    addEventListener: (_: string, change: typeof rig.change) => {
      rig.change = change;
      return { remove() {} };
    },
  },
  StyleSheet: { create: (styles: object) => styles },
  View: ({ children }: { children: React.ReactNode }) => h("div", null, children),
}));
vi.mock("../src/calendar/calendar-native", () => ({
  recoverWidgetLaunch:()=>{},
  calendarNative: () => ({ widgetAppLockEnabled: () => true, authenticateWidgetAppLock: async () => true }),
}));
vi.mock("../src/ui/base", () => ({
  Button: ({ onPress }: { onPress: () => void }) => h("button", { onClick: onPress }),
  useTopPad:()=>0,
  ViewHead: () => null,
  Txt: () => null,
}));
vi.mock("../src/copy", () => ({ Copy: {} }));
vi.mock("../src/theme", () => ({ ThemeProvider:rig.providers,useTheme: () => ({ c: { canvas: "" } }) }));
vi.mock("../src/i18n/LocaleProvider", () => ({ LocaleProvider:rig.providers,useLocale: () => "en" }));

vi.mock("expo-router",()=>({Redirect:()=>null,Stack:Object.assign(()=>h(Shell),{Screen:()=>null})}));
vi.mock("expo-constants",()=>({default:{}}));
vi.mock("expo-status-bar",()=>({StatusBar:()=>null}));
vi.mock("react-native-safe-area-context",()=>({SafeAreaProvider:rig.providers}));
vi.mock("../src/ui/posture",()=>({PostureProvider:rig.providers,WindowControlsInsets:rig.providers}));
vi.mock("../src/ui/BrowserCodeSheet",()=>({BrowserCodeSheet:()=>null}));
vi.mock("../src/ui/ErrorBoundary",()=>({SurfaceBoundary:rig.providers}));
vi.mock("../src/ui/AccountWall",()=>({AccountWall:()=>null}));
vi.mock("../src/ui/UpdateCard",()=>({UpdateCard:()=>null}));
vi.mock("../src/net/activity",()=>({noteActivity:()=>{}}));
vi.mock("../src/state/wake",()=>({WakeProvider:rig.providers}));
vi.mock("../src/state/servers-native",()=>({secureKV:()=>({})}));
vi.mock("../src/engine/engine-bundle-native",()=>({registerBundledPhoneEngine:()=>{}}));
vi.mock("../src/engine/engine-log-native",()=>({installNativeEngineLogWriter:()=>{}}));
vi.mock("../src/i18n/device",()=>({setPadDevice:()=>{}}));
vi.mock("../src/variant-native",()=>({APP:{carries:{organizes:false}}}));
vi.mock("../src/variant",()=>({assertEmbeddedApp:()=>{}}));
vi.mock("../src/net/connection",()=>({ConnectionProvider:rig.providers,useConnection:()=>({state:{k:"shell",session:rig.session},profiles:[rig.session.profile]})}));
vi.mock("../src/net/access-lock",()=>({accessLock:()=>null,accessSessionIsCurrent:()=>true,onAccessLock:()=>()=>{}}));
vi.mock("../src/net/update-answer",()=>({updateAnswer:()=>null,onUpdateAnswer:()=>()=>{}}));
vi.mock("../src/net/account",()=>({readAccess:()=>new Promise(()=>{})}));
vi.mock("../src/shell/page-ground",()=>({usePageGround:()=>""}));
vi.mock("../src/shell/ShellScreen",()=>({ShellScreen:()=>rig.page()}));

it("the page cannot open a saved viewport until authentication and unmounts on lock", async () => {
  localStorage.setItem("ohmail.switch.savedList", "on");
  const { startPhoneViewport }=await import("../web/src/start-viewport");
  const store=new KeptIdbStore({factory:new IDBFactory(),owner:"scope"},{rows:async()=>[],write:async()=>true});
  await store.load();
  await store.writeStartView({scope:"scope",locale:"en"},{groups:[{label:"New",rows:[{id:"one",who:"Jun",subject:"Plans",preview:"Today",when:"Now"}]}],anchor:{id:"one",offset:0}});
  const read=vi.spyOn(store,"readStartView");
  const get=vi.fn(async (key:string)=>key==="ohmail.access"?JSON.stringify({paired:"closed"}):null);
  await bindAccessVerdicts({get,set:async()=>{},remove:async()=>{}});
  expect(get).toHaveBeenCalledWith("ohmail.access");
  function List(){
    const startup=useContext(OhboxStartupContext);
    const saved=startup?.launch.saved;
    return startup && saved ? h(SavedOhboxList,{startup,saved,title:"Ohbox"}) : null;
  }
  rig.page=()=>{
    const [source]=useState(()=>startPhoneViewport(window,store,"scope","en",()=>true,new Promise(()=>{})));
    return h(MirrorViewport,{source,children:h(List)});
  };
  const view = mount(h(RootLayout));
  try {
    expect(view.el.textContent).not.toContain("Plans");
    expect(read).not.toHaveBeenCalled();
    await act(async () => { view.el.querySelector("button")!.click(); });
    expect(read).not.toHaveBeenCalled();
    expect(view.el.querySelector("[data-saved-list]")).toBeNull();
    recordVerdict("paired","open");
    view.render(h(RootLayout));
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,50));});
    expect(view.el.textContent).toContain("Plans");
    await act(async () => rig.change("background"));
    expect(view.el.textContent).not.toContain("Plans");
    const reads=read.mock.calls.length;
    view.render(h(RootLayout));
    expect(read.mock.calls.length).toBe(reads);
  } finally {
    view.unmount();
    store.close();
    resetAccessVerdictsForTests();
    localStorage.removeItem("ohmail.switch.savedList");
  }
});
