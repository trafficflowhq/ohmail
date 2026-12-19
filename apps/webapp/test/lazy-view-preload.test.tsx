/** @vitest-environment jsdom */
import { lazyView } from "@ohmail/app/frame";
import { BrowserChunkLoads, page } from "../app/chunk-loads";
import { TextProvider } from "@ohmail/app/text";
import messages from "../messages/en.json";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("retries a refused preload and draws the loaded view on the first render", async () => {
  const load = vi.fn()
    .mockRejectedValueOnce(new Error("Loading chunk failed"))
    .mockResolvedValue({ default: () => <p>Loaded</p> });
  const loading = vi.fn();
  const View = lazyView(load, { loading });
  await expect(View.preload()).rejects.toThrow("Loading chunk failed");
  await View.preload();
  render(<View />);
  expect(screen.getByText("Loaded")).not.toBeNull();
  expect(loading).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledTimes(2);
});

it("prepares the stored letter and reply with the editor before going offline", async () => {
  const loaded = new Set<string>();
  vi.doMock("../../../packages/app/src/reader/body/LetterBody.js", () => {
    loaded.add("letter");
    return { LetterBody: () => null };
  });
  vi.doMock("../../../packages/app/src/write/Reply.js", () => {
    loaded.add("reply");
    return { ReplySheet: () => null };
  });
  const { prepareWriting } = await import("@ohmail/app/mail");
  await prepareWriting();
  expect(loaded).toEqual(new Set(["letter", "reply"]));
}, 30_000);

const RELOAD = messages.viewError.action;
const buttons = (host: HTMLElement) =>
  Array.from(host.querySelectorAll("[role=alert] button")).map((b) => b.textContent ?? "");

function server(answer: () => Promise<Response>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(answer);
}

async function mountFailing(cause: unknown) {
  const load = vi.fn(async (): Promise<{ default: () => null }> => { throw cause; });
  const View = lazyView(load);
  const result = render(
    <TextProvider locale="en" messages={messages} timeZone="UTC">
      <BrowserChunkLoads paired><View /></BrowserChunkLoads>
    </TextProvider>,
  );
  await within(result.container).findByRole("alert");
  return { host: result.container, loads: () => load.mock.calls.length };
}

it.each(["js", "css"])("reloads a paired page after its hashed %s file goes away", async (extension) => {
  const url = location.origin + "/assets/Rules-abcdefgh." + extension;
  const asked = server(async () => new Response(null, { status: 404 }));
  const reload = vi.spyOn(page, "reload").mockImplementation(() => {});
  const cause = new TypeError("Failed to fetch dynamically imported module: " + url);
  const { host, loads } = await mountFailing(cause);
  expect(buttons(host)).toEqual([RELOAD]);
  expect(asked).toHaveBeenCalledWith(url, expect.objectContaining({method:"HEAD",cache:"no-store"}));
  fireEvent.click(host.querySelector<HTMLButtonElement>("[role=alert] button")!);
  expect(reload).toHaveBeenCalledOnce();
  expect(loads()).toBe(1);
});

it("checks the paired entry script when the browser omits the import URL", async () => {
  const entry = document.createElement("script");
  entry.type = "module";
  entry.src = "/assets/index-abcdefgh.js";
  document.head.append(entry);
  try {
    const asked = server(async () => new Response(null, {status:410}));
    const { host } = await mountFailing(new TypeError("Importing a module script failed."));
    expect(asked).toHaveBeenCalledWith(entry.src, expect.objectContaining({method:"HEAD"}));
    expect(buttons(host)).toEqual([RELOAD]);
  } finally {
    entry.remove();
  }
});

it("only probes the paired build's own hashed files", async () => {
  const asked = server(async () => new Response(null, {status:404}));
  for (const path of ["/api/bootstrap","/assets/name.js","/assets/nested/name-abcdefgh.js"]) {
    const { host } = await mountFailing(new TypeError("Import failed " + location.origin + path));
    expect(buttons(host)).toEqual([messages.viewError.tryAgain]);
  }
  expect(asked).not.toHaveBeenCalled();
});
