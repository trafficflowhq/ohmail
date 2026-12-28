import { readFileSync } from "node:fs";
import { createContext, Script } from "node:vm";
import { expect, test } from "vitest";

type Port = {
  postMessage: (value: unknown) => void;
  close: () => void;
  onmessage?: (event: { data: unknown }) => Promise<void>;
};
type Connect = (event: { source: unknown; data: unknown; ports: Port[] }) => void;

const source = readFileSync(new URL("../../pdf-preview/frame.mjs", import.meta.url), "utf8");

async function runFrame(numPages: number) {
  const posted: unknown[] = [];
  let getPageCalls = 0;
  const getPage = () => {
    getPageCalls += 1;
    return {
      getViewport: () => ({ width: 100, height: 100 }),
      render: () => ({ promise: Promise.resolve() }),
    };
  };
  let connect: Connect | undefined;
  const host = {
    origin: "null",
    parent: {},
    removeEventListener: () => {},
    addEventListener: (kind: string, listener: Connect) => {
      if (kind === "message") connect = listener;
    },
    document: { querySelector: () => ({ getContext: () => ({}) }) },
    pdfjsLib: {
      PDFWorker: { create: () => ({}) },
      getDocument: () => ({ promise: Promise.resolve({ numPages, getPage }) }),
    },
  };
  const context = createContext({
    host,
    ArrayBuffer,
    Uint8Array,
    atob: globalThis.atob,
    Blob,
    URL: { createObjectURL: () => "blob:test", revokeObjectURL: () => {} },
    Worker: class {
      addEventListener() {}
    },
  });
  new Script(`${source}\nstartPdfFrame(host, "", {});`).runInContext(context);
  const port: Port = { postMessage: (value) => posted.push(value), close: () => {} };
  connect?.({ source: host.parent, data: "pdf-preview", ports: [port] });
  expect(port.onmessage).toBeTypeOf("function");
  await port.onmessage?.({ data: new ArrayBuffer(4) });
  return { posted, getPageCalls };
}

test("a PDF without pages ends instead of rendering forever", async () => {
  const { posted, getPageCalls } = await runFrame(0);
  expect(posted).toEqual(["ready", "failed"]);
  expect(getPageCalls).toBe(0);
});

test("a one-page PDF still paints its page", async () => {
  const { posted, getPageCalls } = await runFrame(1);
  expect(posted).toEqual(["ready", { page: 1, total: 1 }]);
  expect(getPageCalls).toBe(1);
});
