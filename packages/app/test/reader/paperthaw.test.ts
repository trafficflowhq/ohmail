import { readFileSync } from "node:fs";
import { createContext, Script } from "node:vm";
import { expect, test } from "vitest";

type Port = {
  postMessage: (value: unknown) => void;
  close: () => void;
  onmessage?: (event: { data: unknown }) => Promise<void>;
};
type Connect = (event: { source: unknown; data: unknown; ports: Port[] }) => void;
type Hide = (event: { persisted: boolean }) => void;
const source = readFileSync(new URL("../../pdf-preview/frame.mjs", import.meta.url), "utf8");
async function runFrame() {
  const posted: unknown[] = [];
  const cancelLog: number[] = [];
  const revoked: string[] = [];
  const counts = { destroy: 0, workerDestroy: 0, terminate: 0, close: 0 };
  const hides: { fn: Hide; once: boolean }[] = [];
  let connect: Connect | undefined;
  let renderIndex = 0;
  const host = {
    origin: "null",
    parent: {},
    removeEventListener: (kind: string, fn: unknown) => {
      const found = hides.findIndex((entry) => kind === "pagehide" && entry.fn === fn);
      if (found >= 0) hides.splice(found, 1);
    },
    addEventListener: (kind: string, fn: unknown, options?: { once?: boolean }) => {
      if (kind === "message") connect = fn as Connect;
      if (kind === "pagehide") hides.push({ fn: fn as Hide, once: Boolean(options?.once) });
    },
    document: { querySelector: () => ({ getContext: () => ({}) }) },
    pdfjsLib: {
      PDFWorker: { create: () => ({ destroy: () => (counts.workerDestroy += 1) }) },
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 2,
          getPage: () => ({
            getViewport: () => ({ width: 100, height: 100 }),
            render: () => {
              const id = renderIndex++;
              return { cancel: () => cancelLog.push(id), promise: Promise.resolve() };
            },
          }),
        }),
        destroy: async () => ++counts.destroy,
      }),
    },
  };
  const context = createContext({
    host,
    ArrayBuffer,
    Uint8Array,
    atob: globalThis.atob,
    Blob,
    URL: { createObjectURL: () => "blob:test", revokeObjectURL: (url: string) => revoked.push(url) },
    Worker: class {
      addEventListener() {}
      terminate() {
        counts.terminate += 1;
      }
    },
  });
  new Script(`${source}\nstartPdfFrame(host, "", {});`).runInContext(context);
  const port: Port = { postMessage: (value) => posted.push(value), close: () => (counts.close += 1) };
  connect?.({ source: host.parent, data: "pdf-preview", ports: [port] });
  await port.onmessage?.({ data: new ArrayBuffer(4) });
  const fireHide = (persisted: boolean) =>
    [...hides].forEach((entry) => {
      entry.fn({ persisted });
      if (entry.once) hides.splice(hides.indexOf(entry), 1);
    });
  return { posted, cancelLog, revoked, counts, fireHide, port };
}

test("a cached hide leaves the frame ready for the next page", async () => {
  const { posted, cancelLog, revoked, counts, fireHide, port } = await runFrame();
  expect(posted).toEqual(["ready", { page: 1, total: 2 }]);
  fireHide(true);
  expect(counts).toEqual({ destroy: 0, workerDestroy: 0, terminate: 0, close: 0 });
  expect(cancelLog).toEqual([]);
  expect(revoked).toEqual([]);
  await port.onmessage?.({ data: 2 });
  expect(posted).toEqual(["ready", { page: 1, total: 2 }, { page: 2, total: 2 }]);
  expect(cancelLog).toEqual([0]);
});

test("the final hide releases everything once", async () => {
  const { posted, cancelLog, revoked, counts, fireHide, port } = await runFrame();
  fireHide(true);
  await port.onmessage?.({ data: 2 });
  expect(posted).toEqual(["ready", { page: 1, total: 2 }, { page: 2, total: 2 }]);
  fireHide(false);
  expect(cancelLog).toEqual([0, 1]);
  expect(counts).toEqual({ destroy: 1, workerDestroy: 1, terminate: 1, close: 1 });
  expect(revoked).toEqual(["blob:test"]);
  fireHide(false);
  expect(counts).toEqual({ destroy: 1, workerDestroy: 1, terminate: 1, close: 1 });
});
