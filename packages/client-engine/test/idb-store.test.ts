import { describe, expect, it, vi, onTestFinished } from "vitest";
import { IDBDatabase, IDBObjectStore, IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  IndexedDbMirrorStore,
  OhmailEngine,
  flattenResponse,
  messagesByDateDesc,
} from "@ohmail/client-engine";
import { FixturesAdapter } from "@ohmail/testing/adapter";

/** IndexedDB persistence: hydrate-on-load, atomic page+cursor, wipe on re-bootstrap. */

function serialize(store: IndexedDbMirrorStore): string {
  const entries = [...store.snapshot().entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify(entries);
}

describe("IndexedDbMirrorStore", () => {
  it("can read a live mailbox in memory when the browser blocks opening the database", async () => {
    const factory = new IDBFactory();
    vi.spyOn(factory, "open").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    const store = new IndexedDbMirrorStore({ dbName: "private-window", factory });
    await store.load();
    const page = await new FixturesAdapter().sync({ since: "0", limit: 2000 });
    await store.applyResponse(page);
    expect(store.getCursor()).toBe(page.cursor);
    expect(store.snapshot().size).toBeGreaterThan(0);
    await expect(store.commitLocal([{ type: "outbox", id: "pending", entity: {} }], [])).rejects.toThrow();
    store.close();
  });

  it("persists entities + cursor + meta across instances (page and cursor land together)", async () => {
    const factory = new IDBFactory();
    const resp = await new FixturesAdapter().sync({ since: "0", limit: 2000 });

    const a = new IndexedDbMirrorStore({ dbName: "mirror-a", factory });
    await a.load();
    expect(a.getCursor()).toBe("0");
    await a.applyResponse(resp);
    await a.setMeta("theme", "dark");
    const stateA = serialize(a);
    a.close();

    const b = new IndexedDbMirrorStore({ dbName: "mirror-a", factory });
    await b.load();
    expect(serialize(b)).toBe(stateA);
    expect(b.getCursor()).toBe(resp.cursor);
    expect(b.maxSeq()).toBe(a.maxSeq());
    expect(b.getMeta("theme")).toBe("dark");
    b.close();
  });

  it("re-applying a persisted page (crash-before-cursor replay) converges", async () => {
    const factory = new IDBFactory();
    const resp = await new FixturesAdapter().sync({ since: "0", limit: 2000 });

    const a = new IndexedDbMirrorStore({ dbName: "mirror-b", factory });
    await a.load();
    await a.applyResponse(resp);
    const once = serialize(a);
    // Crash-replay: the same page arrives again (cursor had not advanced).
    await a.applyChanges(flattenResponse(resp));
    await a.applyResponse(resp);
    expect(serialize(a)).toBe(once);
    a.close();
  });

  it("resetForBootstrap wipes persisted state and resets the cursor to 0", async () => {
    const factory = new IDBFactory();
    const resp = await new FixturesAdapter().sync({ since: "0", limit: 2000 });

    const a = new IndexedDbMirrorStore({ dbName: "mirror-c", factory });
    await a.load();
    await a.applyResponse(resp);
    await a.resetForBootstrap();
    expect(a.snapshot().size).toBe(0);
    expect(a.getCursor()).toBe("0");
    a.close();

    const b = new IndexedDbMirrorStore({ dbName: "mirror-c", factory });
    await b.load();
    expect(b.snapshot().size).toBe(0);
    expect(b.getCursor()).toBe("0");
    b.close();
  });

  it("drives a full engine bootstrap and rehydrates without the adapter", async () => {
    const factory = new IDBFactory();
    const store = new IndexedDbMirrorStore({ dbName: "mirror-d", factory });
    const engine = new OhmailEngine({ adapter: new FixturesAdapter(), store, syncLimit: 7 });
    await engine.start(); // multi-page drain (hasMore) into IndexedDB
    const persisted = serialize(store);
    expect(store.snapshot().size).toBeGreaterThan(20);
    store.close();

    // Cold start: hydrate the mirror alone — the offline-first read path.
    const rehydrated = new IndexedDbMirrorStore({ dbName: "mirror-d", factory });
    await rehydrated.load();
    expect(serialize(rehydrated)).toBe(persisted);
    expect(rehydrated.getCursor()).toBe(store.getCursor());
    rehydrated.close();
  });

  it("hydration stamps the types — a warm mirror is visible to stamp-keyed derivations (INCIDENT-021)", async () => {
    const factory = new IDBFactory();
    const resp = await new FixturesAdapter().sync({ since: "0", limit: 2000 });

    const a = new IndexedDbMirrorStore({ dbName: "mirror-stamp", factory });
    await a.load();
    await a.applyResponse(resp);
    a.close();

    const b = new IndexedDbMirrorStore({ dbName: "mirror-stamp", factory });
    // The shell renders before load() resolves: this read seeds the date-order cache at stamp
    // 0, exactly as a live tab does on open.
    expect(messagesByDateDesc(b)).toHaveLength(0);
    await b.load();
    const held = b.list<unknown>("message").length;
    expect(held).toBeGreaterThan(0);
    // The incident's split: the bucket read sees the rows while a stamp-keyed cache would keep
    // serving the pre-hydration seed. Hydration must move the stamps with the records.
    expect(b.stampOf("message")).toBeGreaterThan(0);
    expect(messagesByDateDesc(b)).toHaveLength(held);
    b.close();
  });
});

describe("loading the local copy", () => {
  function pair() {
    const factory = new IDBFactory();
    const make = () => new IndexedDbMirrorStore({ factory, owner: "one" });
    return [make(), make()];
  }

  it("removes retired rows from disk on the first load only", async () => {
    const [a, b] = pair();
    await a.load();
    await a.setMeta("__startView", { groups: [] });
    const drop = vi.spyOn(IDBObjectStore.prototype, "delete");
    onTestFinished(() => vi.restoreAllMocks());
    await b.load();
    expect(b.getMeta("__startView")).toBeUndefined();
    await b.load();
    expect(drop.mock.calls.filter(([key]) => key === "__startView")).toHaveLength(1);
    a.close();
    b.close();
  });

  it("does not carry a pending disk body across adoption of another tab's wipe",async()=>{
    const [a,b]=pair();
    await a.load();
    await a.putLocal("message_body","one",{state:"ready",text:"old"});
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    onTestFinished(()=>vi.unstubAllGlobals());
    b.deferBodies(Promise.resolve());
    await b.load();
    await a.resetForBootstrap();
    await b.applyChanges([{type:"message",op:"delete",id:"two",seq:1,updatedAt:new Date().toISOString(),entity:null}]);
    expect(b.residentBody("one")).toBe(false);
    await a.load();
    expect(a.get("message_body","one")).toBeUndefined();
    a.close();b.close();
  });

  it("aborts the background read when a different connection replaces the generation", async () => {
    const [a, b] = pair();
    await a.load();
    await a.putLocal("message_body", "one", { state: "ready", text: "old" });
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    onTestFinished(() => vi.unstubAllGlobals());
    b.deferBodies(Promise.resolve());
    await b.load();
    await a.resetForBootstrap();
    await expect(b.loadResidentBodies()).rejects.toThrow();
    expect(b.get("message_body", "one")).toEqual({ state: "loading" });
    a.close();
    b.close();
  });

  it("loads body keys only, then preserves a newer write and a tombstone", async () => {
    const [a, b] = pair();
    await a.load();
    for (const id of ["keep", "replace", "delete"]) await a.putLocal("message_body", id, { state:"ready", text:"old" });
    await a.putLocal("message", "keep", { id:"keep" });
    await a.putLocal("tag", "end", { name:"end" });
    vi.stubGlobal("IDBKeyRange", IDBKeyRange); onTestFinished(() => vi.unstubAllGlobals());
    b.deferBodies(Promise.resolve());
    await b.load();
    expect(b.get("message", "keep")).toEqual({id:"keep"});
    expect(b.get("tag", "end")).toEqual({name:"end"});
    expect(b.get("message_body", "keep")).toEqual({state:"loading"});
    expect(b.bodyValuesRead).toBe(0);
    expect(b.residentBody("keep")).toBe(true);
    await b.putLocal("message_body", "replace", {state:"ready",text:"new"});
    await b.putLocal("message_body", "delete", null);
    await b.loadResidentBodies();
    expect(b.get("message_body", "keep")).toMatchObject({text:"old"});
    expect(b.get("message_body", "replace")).toMatchObject({text:"new"});
    expect(b.isTombstoned("message_body","delete")).toBe(true);
    a.close();
    b.close();
  });
});

it("keeps the ordinary browser statement sequence through load, deletion and eviction", async () => {
  const calls: string[] = [];
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  const factory = new IDBFactory();
  const store = new IndexedDbMirrorStore({ factory, owner: "one" });
  await store.load();
  for (const id of ["remote","local","window"]) await store.putLocal("message", id, {id});
  for (const op of ["get","getAll","getAllKeys","put","delete","clear"] as const) {
    const fn = IDBObjectStore.prototype[op];
    vi.spyOn(IDBObjectStore.prototype, op).mockImplementation(function(this: IDBObjectStore, ...args: unknown[]) {
      const key = args[op === "put" ? 1 : 0];
      calls.push([this.name,op,key instanceof IDBKeyRange ? "range" : key].filter(Boolean).join(" "));
      return Reflect.apply(fn, this, args);
    });
  }
  const tx=vi.spyOn(IDBDatabase.prototype,"transaction");
  const version = store.version();
  await store.load();
  const increments = store.version() - version;
  await store.applyChanges([{ type:"message", op:"delete", id:"remote", seq:1, updatedAt:new Date().toISOString(), entity:null }]);
  await store.applyChanges([{ type:"message", op:"delete", id:"remote", seq:2, updatedAt:new Date().toISOString(), entity:null }]);
  await store.commitLocal([], [{type:"message",id:"local"}]);
  await store.prune([{type:"message",id:"window"}]);
  store.close();
  expect({calls,increments,stores:tx.mock.calls.map(([names])=>names)}).toEqual({
    calls: ["entities getAllKeys","entities getAll","meta getAllKeys","meta getAll",
      // A window alone on its disk leaves its mark with every page and looks for nobody else's rows.
      "meta get __gen","meta get __writer","meta put __writer","entities put message:remote",
      "meta get __gen","meta get __writer","meta put __writer","entities put message:remote",
      "meta get __gen","entities delete message:local","entities delete message:window"],
    increments:2,stores:[["entities","meta"],["entities","meta"],["entities","meta"],["entities","meta"],["entities"]],
  });
});
