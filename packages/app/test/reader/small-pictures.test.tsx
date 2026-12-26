// @vitest-environment jsdom
/**
 * A PHOTO SHOWS A SMALL LOOK AT ITSELF in the square of its tile once this device has it, and only then: until it is
 * drawn, and where it cannot be, the square says what the file is. No address of a sender's is ever loaded, nothing is
 * asked of the door, and the tile keeps its size, its press, its Download and its one Tab stop each.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ContextType } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import words from "../../messages/reader.en.json" with { type: "json" };
import { FrameContext } from "../../src/frame/commands.js";
import { LetterFiles } from "../../src/reader/files/Files.js";
import type { ReaderFile, ReaderFiles, ReaderParts } from "../../src/reader/ports.js";
import { TextProvider } from "../../src/text/index.js";

const HELD_NAME = "0123456789abcdef".repeat(2);
let drawn: HTMLImageElement[];

beforeEach(() => {
  drawn = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ({ clearRect() {}, drawImage: (from: HTMLImageElement) => drawn.push(from) }) as never,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const photo = (over: Partial<ReaderFile>): ReaderFile => ({
  id: "a",
  filename: "kiln.jpg",
  mimeType: "image/jpeg",
  sizeBytes: 2_400_000,
  state: "ready",
  inline: false,
  ...over,
});

function strip(first: ReaderFile) {
  let items = [first];
  const asked = { ensure: vi.fn(), open: vi.fn() };
  const door = {
    ...asked,
    hold: () => () => {},
    itemsOf: () => ({ state: "ready", items }),
    downloadAll: () => {},
    downloadingAll: () => false,
    cidImagesOf: () => new Map(),
    needCidImages: () => {},
  } as unknown as ReaderFiles;
  const frame = { api: { host: { session: { recover: "none" } } } } as ContextType<typeof FrameContext>;
  const draw = () => (
    <TextProvider locale="en" messages={words} timeZone="UTC">
      <FrameContext.Provider value={frame}>
        <LetterFiles messageId="m1" parts={{ files: { ...door }, look: (() => {}) as ReaderParts["look"] }} />
      </FrameContext.Provider>
    </TextProvider>
  );
  const view = render(draw());
  return {
    ...asked,
    turn: (item: ReaderFile) => {
      items = [item];
      view.rerender(draw());
    },
  };
}
const square = () => document.querySelector<HTMLElement>(".oh-file .oh-file-kind")!;
const source = () => document.querySelector<HTMLImageElement>(".oh-files img");
function arrive(width = 4000, height = 3000): HTMLImageElement {
  const from = source()!;
  Object.defineProperties(from, { naturalWidth: { value: width }, naturalHeight: { value: height } });
  act(() => void fireEvent.load(from));
  return from;
}

it("keeps the letters until the photo is drawn, and shows nothing broken in between", () => {
  const { ensure, open } = strip(photo({ state: "idle" }));
  expect(square().textContent).toBe("IMG");
  expect(source()).toBeNull();
  cleanup();

  strip(photo({ objectUrl: "blob:here/1" }));
  expect(square().textContent).toBe("IMG");
  expect(source()!.hidden, "a picture still on its way stood on the page").toBe(true);
  const from = arrive();
  expect(square().textContent).toBe("");
  expect(square().querySelector("canvas")!.getAttribute("aria-hidden")).toBe("true");
  expect(drawn.at(-1)).toBe(from);
  expect(source(), "the full picture stayed on the page").toBeNull();
  expect(screen.getAllByRole("button", { name: /kiln\.jpg/ })).toHaveLength(2);
  expect(ensure).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("a new address of the same photo replaces the one drawn without a gap, and the old one's failure is nobody's", () => {
  const { turn } = strip(photo({ objectUrl: `attachment-preview://localhost/${HELD_NAME}` }));
  const old = arrive();
  turn(photo({ objectUrl: "data:image/jpeg;base64,AQ==" }));
  expect(square().querySelector("canvas"), "the square went back to letters").not.toBeNull();
  const next = arrive(96, 72);
  act(() => void fireEvent.error(old));
  expect(drawn.at(-1)).toBe(next);
  expect(square().querySelector("canvas")).not.toBeNull();

  turn(photo({ objectUrl: "blob:here/2" }));
  act(() => void fireEvent.error(source()!));
  expect(square().textContent, "a photo that cannot be drawn left an empty square").toBe("IMG");
  expect(source()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Download kiln.jpg" }));
  turn(photo({ state: "idle" }));
  expect(square().textContent).toBe("IMG");
});

it("draws no picture past the size this device may decode unasked", () => {
  strip(photo({ objectUrl: "blob:here/1" }));
  arrive(8000, 6000);
  expect(square().textContent).toBe("IMG");
  expect(drawn).toEqual([]);
});

it("loads no address but one of this device's own", () => {
  for (const item of [
    photo({ objectUrl: "https://pictures.example/a.jpg" }),
    photo({ objectUrl: "attachment-preview://localhost/expired" }),
    photo({ objectUrl: `http://attachment-preview.localhost.example/${HELD_NAME}` }),
    photo({ objectUrl: "blob:here/1", mimeType: "image/svg+xml", filename: "a.jpg" }),
    photo({ objectUrl: "blob:here/1", mimeType: "application/pdf" }),
    photo({ objectUrl: "blob:here/1", state: "loading" }),
  ]) {
    strip(item);
    expect(source(), item.objectUrl).toBeNull();
    cleanup();
  }
});
