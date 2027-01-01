/**
 * THE SHELL'S PAGE: its engine's transport, its account rule and its answer to the host contract.
 * The transport posts root-relative paths only; the account rule refuses a feed page that names
 * another account and leaves every other capability the bare adapter's; `phoneHost` answers each of
 * its four settings as the plan's table does, held whole, so a flipped answer is red by its key.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpAdapter, MemoryMirrorStore, OhmailEngine, winningStates, type SyncResponse } from "@ohmail/client-engine";
import { setStorageOwner, storageOwnerState } from "@ohmail/app-logic/storage/storage-owner";
import { CANNOT, NONE, type DeviceNotifications, type HostContract } from "@ohmail/app/host";
import { MailGround, mailPlaces } from "@ohmail/app/mail";
import type { ShellSetting } from "../src/shell/bridge-kinds";
import { AccountMismatch, accountGuarded } from "../web/src/account-guard";
import { BENCH_MARKER, benchDoor } from "../web/src/bench";
import { createBridge } from "../web/src/bridge";
import { bridgeFetch } from "../web/src/bridge-fetch";
import { phoneFrameSupplies, systemAppearance } from "../web/src/frame-supplies";
import ohcalMounted from "../web/src/mounted.ohcal";
import ohmailMounted from "../web/src/mounted.ohmail";
import { phoneHost, type PhoneSupplies } from "../web/src/host";
import { ownStorage, StorageNotOwned } from "../web/src/owner";
import type { PagePort } from "../web/src/port";
import { startPhoneSync } from "../web/src/sync";
import { onlineEvents } from "../web/src/signals";

/** A native double that answers every `http` request with `reply` and records what it was asked. */
function nativeAnswering(reply: (req: Record<string, unknown>) => object) {
  const asked: Record<string, unknown>[] = [];
  let take: ((t: string) => void) | null = null;
  const port: PagePort = {
    post(text) {
      const m = JSON.parse(text) as Record<string, unknown>;
      asked.push(m);
      queueMicrotask(() => take?.(JSON.stringify({ ...reply(m), id: m.id, epoch: m.epoch, ok: true })));
    },
    listen(t) {
      take = t;
      return () => { take = null; };
    },
  };
  return { port, asked };
}

const page = (accountId: string, id: string) => ({
  changes: { creates: [{ type: "message", id, seq: 1, entity: { id, accountId, subject: "s" } }], updates: [], deletes: [], moves: [] },
  next: "1", hasMore: false,
});

describe("the page's transport", () => {
  it("posts a root-relative path as the bridge's http kind and reads the answer back", async () => {
    const native = nativeAnswering(() => ({ status: 200, headers: [["content-type", "application/json"]], body: { as: "text", text: "{\"a\":1}" } }));
    const fetch = bridgeFetch(createBridge(native.port, "e1"), "p0");
    const res = await fetch("/mailboxes?counts=1", { method: "GET", headers: { accept: "application/json" } });
    expect(await res.json()).toEqual({ a: 1 });
    expect(native.asked[0]).toMatchObject({ kind: "http", scope: "p0", method: "GET", path: "/mailboxes?counts=1", headers: [["accept", "application/json"]] });
  });

  it("refuses an address before anything is posted", async () => {
    const native = nativeAnswering(() => ({}));
    const fetch = bridgeFetch(createBridge(native.port, "e1"), "p0");
    await expect(fetch("https://elsewhere.example/sync")).rejects.toThrow(/root-relative/);
    await expect(fetch("//elsewhere.example/sync")).rejects.toThrow(/root-relative/);
    expect(native.asked).toHaveLength(0);
  });
});

describe("the account rule on the page's engine", () => {
  it("refuses a feed page that names another account, and passes this account's", async () => {
    const native = nativeAnswering((m) => ({
      status: 200, headers: [["content-type", "application/json"]],
      body: { as: "text", text: JSON.stringify(String(m.path).includes("since=1") ? page("acct-2", "m2") : page("acct-1", "m1")) },
    }));
    const adapter = new HttpAdapter({ baseUrl: "", fetch: bridgeFetch(createBridge(native.port, "e1"), "p0"), getCookie: () => null });
    const guarded = accountGuarded(adapter, "acct-1");
    await expect(guarded.sync({ since: "0" })).resolves.toBeTruthy();
    await expect(guarded.sync({ since: "1" })).rejects.toBeInstanceOf(AccountMismatch);
  });

  it("leaves every other capability the bare adapter's", () => {
    const bare = new HttpAdapter({ baseUrl: "", fetch: async () => new Response(null), forwardPartsCheck: true, scheduleFilesCheck: true });
    const guarded = accountGuarded(bare, "acct-1");
    const names = new Set<string>();
    for (let o: object | null = bare; o !== null && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      for (const n of Object.getOwnPropertyNames(o)) names.add(n);
    }
    for (const n of names) {
      const b = (bare as unknown as Record<string, unknown>)[n];
      const g = (guarded as unknown as Record<string, unknown>)[n];
      expect(typeof g, n).toBe(typeof b);
      expect(n in guarded, n).toBe(n in bare);
    }
    expect(names.has("requestPull") && names.has("forwardPartsAnnounced") && names.has("listTrash")).toBe(true);
  });
});

describe("the phone shell's answers, per setting", () => {
  const named = <T,>(name: string) => ({ named: name }) as unknown as T;
  const has: PhoneSupplies = {
    signOut: named("signOut"),
    notifications: named<DeviceNotifications>("notifications"),
    files: named("files"),
    mailFetch: async (path) => {
      if (path === "/mailboxes?counts=1") {
        return Response.json({ items: [{ id: "mailbox", address: "Fixture mailbox", status: "connected", messageCount: 8 }] });
      }
      if (path === "/consent") return Response.json({ dormancyDays: 28 });
      return Response.json({}, { status: 503 });
    },
    frame: {
      places: named("places"), stages: named("stages"), reader: named("reader"), above: named("above"), overs: named("overs"), address: named("address"),
      window: named("window"), appearance: named("appearance"), recover: named("recover"), calendar: NONE,
    },
    signals: {
      linkIn: named("linkIn"), posture: named("posture"), insets: named("insets"), keyboard: named("keyboard"),
      back: named("back"), wake: named("wake"),
    },
  };
  const engine = named<HostContract["engine"]>("engine");
  const of = (setting: ShellSetting, calendar: PhoneSupplies["frame"]["calendar"], calendarOnly = false) =>
    phoneHost(engine, {
      setting, scope: "p0123456789abcdef0123456789abcdef", accountId: "acct-1", build: { version: "2.0.0", commit: "abc" },
    }, { ...has, frame: { ...has.frame, calendar }, calendarOnly });

  it("quotes Screener suggestions on the managed phone through its account transport", async () => {
    const sender = ["new-sender", "example.invalid"].join("@");
    const requests: Array<{ path: string; init?: RequestInit }> = [];
    const host = phoneHost(engine, {
      setting: "managed", scope: "managed-mail", accountId: "acct-1", build: { version: null, commit: null },
    }, {
      ...has,
      mailFetch: async (path, init) => {
        requests.push({ path, init });
        return Response.json({ quoted: 1, quotedCredits: 1 });
      },
    });

    expect(host.capabilities.suggest).toBe("pressed");
    const wire = host.wires.suggest;
    if (wire === NONE) throw new Error("No Screener suggestions on the managed phone");
    await expect(wire.suggest([sender], { dryRun: true, automatic: true })).resolves.toMatchObject({
      quoted: 1, quotedCredits: 1,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ path: "/screener/suggest", init: { method: "POST" } });
    expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({ senders: [sender], dryRun: true, automatic: true });
  });

  it("hands signed-in mail accounts back to browser setup", () => {
    const resumeSetup = vi.fn();
    for (const setting of ["managed", "selfHosted"] as const) {
      const facts = { setting, scope: "phone", accountId: "account", build: { version: null, commit: null } };
      const setup = phoneHost(engine, facts, { ...has, resumeSetup }).setup;
      if (setup && setup !== NONE) setup.resume();
      expect(phoneHost(engine, facts, { ...has, resumeSetup, calendarOnly: true }).setup).toBe(NONE);
    }
    expect(resumeSetup).toHaveBeenCalledTimes(2);
    for (const setting of ["standalone", "desktopHost"] as const) {
      const facts = { setting, scope: "phone", accountId: "account", build: { version: null, commit: null } };
      expect(phoneHost(engine, facts, { ...has, resumeSetup }).setup).toBe(NONE);
    }
  });

  it("keeps mail readers and mail usage panes closed on the calendar phone", () => {
    const host = of("managed", named("calendar"), true);
    expect(host.reads.mailboxes).toBe(NONE);
    expect(host.wires).toMatchObject({ mailboxes: NONE, consent: NONE, screening: NONE });
    expect(host.capabilities.searchBy).toBe(CANNOT.searchBy);
    expect(host.features.storage).toBe(NONE);
    expect(host.features.subscription).toBe(NONE);
  });

  const NO_WIRE = Object.fromEntries([
    "organizerNotice", "gapLetters", "liveBody", "away", "profileImport", "images", "olderBody", "junk", "trash",
    "suggest", "draftReply", "firstRun", "screening", "autoFiled", "seedReview", "folderSummary", "ownModelAutoSuggest", "connect", "mailboxes",
    "calendar",
  ].map((w) => [w, NONE]));
  const NO_FEATURE = {
    ...Object.fromEntries([
      "account", "mailboxes", "ai", "subscription", "storage", "storageCard", "accountStrip", "invites", "security", "about",
      "desktop", "devices", "defaultMail", "stageCard", "screener", "help",
    ].map((f) => [f, NONE])),
    places: has.frame.places,
    stages: has.frame.stages,
    overs: has.frame.overs,
    reader: has.frame.reader,
    above: has.frame.above,
    calendar: has.frame.calendar,
  };
  const DEVICE = {
    build: { surface: "phone", version: "2.0.0", commit: "abc", mailtoLeaves: true, desktopDownload: null },
    notifications: has.notifications,
    badge: NONE, language: NONE, openLink: NONE, pickFile: NONE, saveFile: NONE, defaultMail: NONE,
    address: has.frame.address, window: has.frame.window, appearance: has.frame.appearance,
    textSize: NONE, fold: NONE, liveTheme: NONE,
  };
  const SIGNALS = {
    hostConnection: NONE, sessionState: NONE, copyAge: NONE, access: NONE, updateOffer: NONE, droppedFiles: NONE,
    ...has.signals,
  };
  const capabilities = (service: string, unsubscribeFrom: string, account: string) => ({
    ...CANNOT, service, rulesMarked: true, unsubscribeFrom, account, language: "install",
  });

  const table: [ShellSetting, object][] = [
    ["managed", { session: { state: "live", account: "acct-1", signOut: has.signOut }, capabilities: { ...capabilities("managed", "service", "signOutOnly"), sendCeiling: 15_000_000 } }],
    ["selfHosted", { session: { state: "live", account: "acct-1", signOut: has.signOut }, capabilities: { ...capabilities("self", "service", "signOutOnly"), sendCeiling: 15_000_000 } }],
    ["desktopHost", { session: { state: NONE, account: null, signOut: has.signOut }, capabilities: capabilities("ownComputer", "computer", "signOutOnly") }],
    ["standalone", { session: { state: NONE, account: null, signOut: NONE }, capabilities: { ...capabilities("ownComputer", "computer", NONE), searchBy: "people" } }],
  ];
  const calendarFrame = named<Exclude<PhoneSupplies["frame"]["calendar"], typeof NONE>>("calendar");
  const cases = table.flatMap(([setting, want]) =>
    ([NONE, calendarFrame] as const).map((calendar) => ({ setting, want, calendar, frame: calendar === NONE ? "absent" : "present" })),
  );
  it.each(cases)("answers the whole record on $setting with the Calendar frame $frame and the mail bridge", async ({ setting, want, calendar }) => {
    const w = want as { session: { state: string; account: string | null; signOut: unknown }; capabilities: object };
    const hosted = calendar !== NONE && (setting === "managed" || setting === "selfHosted");
    const host = of(setting, calendar);
    expect(host).toEqual({
      engine,
      setup: NONE,
      session: {
        resolve: NONE, confirmed: NONE, state: w.session.state, scope: "p0123456789abcdef0123456789abcdef",
        account: w.session.account, scopeAccount: w.session.account, mirrorAccount: "acct-1", accountAddress: null, accountDisplayName: null, signOut: w.session.signOut,
        recover: has.frame.recover, today: NONE,
      },
      reads: { mailboxes: expect.any(Function), copyAge: NONE, access: NONE },
      wires: {
        ...NO_WIRE,
        consent: expect.objectContaining({ state: expect.any(Function) }),
        ...(setting === "managed" ? {
          suggest: expect.objectContaining({ list: expect.any(Function), suggest: expect.any(Function) }),
        } : {}),
        screening: {
          read: expect.any(Function), change: expect.any(Function),
          readLearning: expect.any(Function), changeLearning: expect.any(Function),
          readNeedsAction: expect.any(Function), changeNeedsAction: expect.any(Function),
        },
        // The windows and acts every engine door serves, over the page's one transport, as the desktop's.
        organizerNotice: expect.any(Function), gapLetters: expect.any(Function), liveBody: expect.any(Function),
        olderBody: { body: expect.any(Function) }, folderSummary: expect.any(Function),
        junk: expect.objectContaining({ list: expect.any(Function), rescue: expect.any(Function) }),
        trash: { list: expect.any(Function), body: expect.any(Function) },
        autoFiled: { list: expect.any(Function), putBack: expect.any(Function) },
        seedReview: { read: expect.any(Function), confirm: expect.any(Function) },
        // A paired phone's pictures come through its server's proxy; the phone's own engine fetches none.
        ...(setting === "standalone" ? {} : {
          images: { address: expect.any(Function), load: expect.any(Function), record: expect.any(Function) },
          draftReply: expect.objectContaining({
            create: expect.any(Function), read: expect.any(Function), discardStoredProposal: expect.any(Function),
            fromText: setting === "desktopHost" ? "none" : expect.any(Function),
          }),
        }),
      },
      capabilities: {
        ...w.capabilities,
        ...(setting === "managed" ? { suggest: "pressed" } : {}),
        ...(setting === "standalone" ? {} : { imagesFrom: setting === "desktopHost" ? "computer" : "service" }),
        ...(calendar === NONE ? {} : { products: "calendar" }),
        ...(hosted ? { pairing: "account", account: "here" } : {}),
      },
      features: {
        ...NO_FEATURE,
        calendar,
        ...(calendar === NONE ? {} : {
          about: { name: "about", render: expect.any(Function) },
          devices: { name: "devices", render: expect.any(Function) },
        }),
        ...Object.fromEntries((hosted ? ["account", "subscription", "storage", "invites", "security"] : [])
          .map((name) => [name, { name, render: expect.any(Function) }])),
      },
      device: {
        ...DEVICE,
        openLink: expect.any(Function),
        saveFile: has.files,
      },
      signals: SIGNALS,
    });
    const { mailboxes } = host.reads;
    const { consent } = host.wires;
    if (mailboxes === NONE || consent === NONE) throw new Error("The mail page is missing its account reads");
    await expect(mailboxes({ counts: true })).resolves.toEqual([
      { id: "mailbox", address: "Fixture mailbox", status: "connected", messageCount: 8 },
    ]);
    await expect(mailboxes()).rejects.toThrow(/503/);
    await expect(consent.state()).resolves.toEqual({ dormancyDays: 28 });
  });
});

describe("what the page hands the frame", () => {
  const native = nativeAnswering(() => ({}));
  const bridge = createBridge(native.port, "e1");
  const paired = { setting: "managed", scope: "p0", accountId: "acct-1", serverName: "Fixture server", os: "android", build: { version: null, commit: null } } as const;
  /** A window with an address bar: a fragment, its history, and its `hashchange`. */
  function windowWith(hash: string) {
    const listeners = new Map<string, Set<(event: Event) => void>>();
    let at = hash;
    // As a browser does it: each listener hears its own kind of event, and is given it.
    const announce = (event: Event) => { for (const l of [...(listeners.get(event.type) ?? [])]) l(event); };
    const win = {
      location: { get hash() { return at; }, set hash(next: string) { at = next; announce(new Event("hashchange")); } },
      history: { state: null, replaceState: (_s: unknown, _t: string, next: string) => { at = next; } },
      dispatchEvent: (event: Event) => { announce(event); return true; },
      addEventListener: (type: string, l: (event: Event) => void) => { listeners.set(type, (listeners.get(type) ?? new Set()).add(l)); },
      removeEventListener: (type: string, l: (event: Event) => void) => { listeners.get(type)?.delete(l); },
      innerWidth: 412, innerHeight: 915,
    };
    return win as unknown as Window;
  }

  it("follows Android appearance events even when the browser media query stays light", () => {
    let take = (_text: string) => {};
    const bridge = createBridge({ post() {}, listen(handle) { take = handle; return () => {}; } }, "page");
    const media = new EventTarget() as MediaQueryList;
    Object.defineProperty(media, "matches", { value: false });
    const win = Object.assign(windowWith(""), { matchMedia: () => media });
    const appearance = systemAppearance(win, bridge);
    const read = () => appearance.read().scheme;
    const say = (scheme: string, epoch = "page") => take(JSON.stringify({ epoch, type: "appearance", scheme }));
    expect(read()).toBe("light");
    say("dark", "ended-page");
    expect(read()).toBe("light");
    say("dark");
    expect(read()).toBe("dark");
    const changed = vi.fn();
    const off = appearance.subscribe(changed);
    media.dispatchEvent(new Event("change"));
    say("dark");
    expect(changed).not.toHaveBeenCalled();
    say("light");
    expect(read()).toBe("light");
    expect(changed).toHaveBeenCalledTimes(1);
    off();
    say("dark");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("puts the address back where native kept it, then tells native each place it moves to, once", () => {
    const told: string[] = [];
    const win = windowWith("");
    const frame = phoneFrameSupplies(ohmailMounted(bridge, paired), "#/news", (f) => told.push(f), win);
    expect(frame.address.read()).toBe("#/news");
    expect(told).toEqual([]);
    frame.address.write("#/ohbox", "push");
    frame.address.write("#/ohbox", "push");
    frame.address.write("#/ohbox/m/42", "replace");
    expect(told).toEqual(["#/ohbox", "#/ohbox/m/42"]);
  });

  it("seats the shared places and stages and opens the mail reader over their ground", () => {
    const mail = ohmailMounted(bridge, paired);
    const calendar = ohcalMounted(bridge, paired);
    const frame = phoneFrameSupplies(mail, null, () => {}, windowWith(""));
    const shared = mailPlaces();
    for (const place of ["history", "search"] as const) {
      expect(shared[place]).toBeDefined();
      expect(mail.places[place]).toBe(shared[place]);
    }
    expect(frame.places).toEqual({ ...calendar.places, ...shared, settings: expect.any(Object) });
    expect(frame.stages).toEqual({ firstRun: NONE });
    expect(frame.overs).toEqual({ palette: NONE, keys: NONE });
    expect(frame.above).toBe(MailGround);
    expect(frame.reader).not.toBe(NONE);
    expect(frame.calendar).toBe(NONE);
    expect(frame.recover).toBe(NONE);
    expect(frame.address.read()).toBe("");
    expect(native.asked).toEqual([]);
  });

  it("offers Settings in the calendar app without mounting mail places or stages", () => {
    const mounted = ohcalMounted(bridge, paired);
    const frame = phoneFrameSupplies(mounted, null, () => {}, windowWith(""));
    const { settings, ...mail } = mounted.places;
    expect(settings).toMatchObject({ id: "settings", body: "settings" });
    expect(Object.values(mail).every((p) => p === NONE)).toBe(true);
    expect(Object.values(mounted.stages).every((s) => s === NONE)).toBe(true);
    expect(frame.overs).toEqual({ palette: NONE, keys: NONE });
    expect(frame.places).toBe(mounted.places);
    expect(frame.stages).toBe(mounted.stages);
    expect(frame.calendar).toMatchObject({
      places: { agenda: { id: "agenda" }, day: { id: "day" }, week: { id: "week" }, calsettings: { id: "calsettings" } },
      stage: expect.any(Object),
    });
    expect(frame.above).toBe(NONE);
    expect(frame.reader).toBe(NONE);
    expect(frame.recover).toBe(NONE);
    expect(frame.address.read()).toBe("");
  });

  it("tells the sync loop only of a return to the network", () => {
    let online = false;
    const changed = new Set<() => void>();
    const signal = { read: () => online, subscribe: (c: () => void) => (changed.add(c), () => changed.delete(c)) };
    const set = (next: boolean) => { online = next; for (const c of [...changed]) c(); };
    const events = onlineEvents(signal);
    let told = 0;
    const listener = () => { told += 1; };
    events.addEventListener("online", listener);
    set(false);
    set(true);
    set(true);
    set(false);
    set(true);
    expect(told).toBe(2);
    events.removeEventListener("online", listener);
    set(false);
    set(true);
    expect(told).toBe(2);
  });
});

describe("the page's storage", () => {
  const scope = "p0123456789abcdef0123456789abcdef";
  afterEach(() => {
    vi.unstubAllGlobals();
    setStorageOwner(null);
  });

  it("is the scope's, as the host's answer, read back before anything mounts", () => {
    ownStorage(scope);
    expect(storageOwnerState()).toMatchObject({ owner: scope, source: "host" });
  });

  it("refuses the mount when a cookie names another owner, or the scope is not id-shaped", () => {
    for (const secure of [false, true]) {
      vi.stubGlobal("isSecureContext", secure);
      vi.stubGlobal("document", { cookie: `${secure ? "__Host-" : ""}tf_owner=acct-other` });
      expect(() => ownStorage(scope)).toThrow(StorageNotOwned);
      vi.unstubAllGlobals();
    }
    expect(() => ownStorage("p:not/shaped")).toThrow(StorageNotOwned);
  });
});

describe("the bench's door", () => {
  it("types into kept families only, queues a send as Send does, reads counts, and presses the switch", async () => {
    const storage = new Map<string, string>();
    const kv = {
      get length() { return storage.size; },
      key: (i: number) => [...storage.keys()][i] ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
    };
    const sent: unknown[] = [];
    const engine = { mutate: async (m: unknown) => (sent.push(m), { status: "queued" }) } as unknown as Parameters<typeof benchDoor>[0];
    const store = { entries: (type: string) => (type === "outbox_entry" ? [{ id: "o1" }, { id: "o2" }] : []) } as unknown as Parameters<typeof benchDoor>[1];
    const pressed: unknown[] = [];
    const other = { open: async (place: unknown) => (pressed.push(place), "opened" as const) } as unknown as Parameters<typeof benchDoor>[3]["door"];
    const door = benchDoor(engine, store, kv, { door: other, arrival: () => ({ to: "event", id: "e-1" }) });
    expect(await door.switchTo({ to: "last" })).toBe("opened");
    expect(pressed).toEqual([{ to: "last" }]);
    expect(door.arrival()).toEqual({ to: "event", id: "e-1" });
    door.words("ohmail.ui.compose.p0", "half a letter");
    expect(() => door.words("ohmail.ui.theme", "dark")).toThrow(/kept family/);
    storage.set("ohmail.ui.theme", "dark");
    expect(await door.send({ to: ["a@example.com"], subject: "s", body: "b", mailboxId: "mb1" })).toBe("queued");
    expect(sent).toEqual([{
      kind: "mail_send", inReplyTo: null, body: "b", subject: "s", mailboxId: "mb1", to: [{ name: null, address: "a@example.com" }],
    }]);
    expect(door.counts()).toEqual({ outbox: 2, words: 1 });
    expect(door.marker).toBe(BENCH_MARKER);
  });
});

describe("a letter booked to return on the phone", () => {
  it.each([true, false])("follows the shared page’s poll cadence with booking %s", async (booked) => {
    vi.useFakeTimers();
    const start = Date.UTC(2026, 11, 7, 8, 58);
    const due = start + 84_000;
    vi.setSystemTime(start);
    const rounds: number[] = [];
    const engine = new OhmailEngine({
      store: new MemoryMirrorStore(),
      adapter: {
        async sync({ peek }): Promise<SyncResponse> {
          const now = Date.now();
          const round = peek ? 0 : rounds.push(now - start);
          const changed = booked && (round === 1 || (round > 1 && now > due));
          const state = now > due ? "resurfaced" : "bubbled_up";
          return {
            changes: {
              creates: changed ? [{
                type: "message_state", op: "create", id: "claim", seq: round,
                updatedAt: new Date(now).toISOString(),
                entity: { messageId: "booked-letter", state, updatedAt: new Date(now).toISOString(), bubbleUpAt: new Date(due).toISOString() },
              }] : [],
              updates: [], moves: [], deletes: [],
            },
            cursor: String(round), hasMore: false, serverTime: new Date(now).toISOString(),
          };
        },
        async mutate() { throw new Error("This test reads the mirror"); },
        async fetchBody() { throw new Error("This test reads message state"); },
        async withdrawSend() { return { outcome: "unsupported" as const }; },
      },
    });
    const stop = startPhoneSync(engine, true, {});
    try {
      await vi.advanceTimersByTimeAsync(83_999);
      expect(rounds.at(-1)).toBe(80_000);
      expect(winningStates(engine.read()).get("booked-letter")?.state).toBe(booked ? "bubbled_up" : undefined);
      await vi.advanceTimersByTimeAsync(1);
      expect(rounds.at(-1)).toBe(booked ? 84_000 : 80_000);
      await vi.advanceTimersByTimeAsync(booked ? 8_000 : 4_000);
      expect(rounds.at(-1)).toBe(booked ? 92_000 : 88_000);
      expect(winningStates(engine.read()).get("booked-letter")?.state).toBe(booked ? "resurfaced" : undefined);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });
});
