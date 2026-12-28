/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Frame } from "../../src/frame/Frame.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeHost, NO_ENGINE } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";
import { FRAME_WORDS } from "../support/frame-words.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };

const words = frameEn.viewError;
const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function mount(thrown: unknown) {
  const { host } = fakeHost({
    engine: NO_ENGINE,
    service: "self",
    scope: "account",
    window: fakeWindow("desktop"),
    address: fakeAddress("#/history"),
    places: {
      history: {
        id: "history",
        body: "history",
        rail: null,
        panes: {
          kind: "wide",
          Wide: () => {
            throw thrown;
          },
        },
      },
    },
  });
  render(
    <TextProvider locale="en" timeZone="UTC" messages={{ ...FRAME_WORDS.en, viewError: words }}>
      <Frame
        host={{ ...host, device: { ...host.device, build: { ...host.device.build, commit: "abc123" } } }}
      />
    </TextProvider>,
  );
  return within(screen.getByRole("region", { name: words.title }));
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
});

it("scopes the changed action text so the whole alert is not read again", async () => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn(async () => undefined) },
  });
  const card = mount(new Error("fixture"));
  const alertElement = card.getByRole("alert");
  const alert = within(alertElement);
  fireEvent.click(card.getByRole("button", { name: words.copyDetails }));
  const done = await card.findByRole("button", { name: words.copied });
  // The alert stays whole after the copy: heading, details and all three buttons still inside it.
  expect(alert.getByRole("heading", { name: "This view did not load" })).toBeTruthy();
  expect(alert.getByText("Error · build abc123 · view history")).toBeTruthy();
  expect(alert.getByRole("button", { name: words.action })).toBeTruthy();
  expect(alert.getByRole("button", { name: "Ohbox" })).toBeTruthy();
  // Only the changed action text needs a read: the actions group carries its own atomic scope.
  const scope = done.closest("[aria-atomic]");
  expect(scope?.getAttribute("aria-atomic")).toBe("false");
  expect(scope !== null && scope !== alertElement && alertElement.contains(scope)).toBe(true);
  expect(alert.getByRole("button", { name: words.copied })).toBe(done);
});
