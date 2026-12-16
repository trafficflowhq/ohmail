// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LearningControls } from "../../src/settings/screener/LearningControls.js";
import { useScreenerLearningSettings } from "../../src/settings/screener/useLearningSettings.js";
import { TextProvider } from "../../src/text/index.js";
import en from "../../messages/settings-screener.en.json" with { type: "json" };
import { WORDS, modelOf, mountPlace } from "./screener-world.js";

const readLearning = vi.fn(async (_id: string) => ({
  enabled: true,
  aiEnabled: true,
  notice: true,
  text: "",
  updatedAt: null,
  lessons: [],
}));
vi.mock("@ohmail/app-logic/mail-state", async (original) => ({
  ...(await original<typeof import("@ohmail/app-logic/mail-state")>()),
  useMailboxFacts: () => [
    { id: "gone", address: "Birch", status: "disabled" },
    { id: "pine", address: "Pine", status: "active" },
    { id: "oak", address: "Oak", status: "disabled", legacyStandDown: true },
  ],
}));
vi.mock("@ohmail/app-logic/engine", async (original) => ({
  ...(await original<typeof import("@ohmail/app-logic/engine")>()),
  useDemoMode: () => false,
}));
vi.mock("../../src/frame/commands.js", async (original) => {
  const frame = await original<typeof import("../../src/frame/commands.js")>();
  const { useContext } = await import("react");
  return {
    ...frame,
    useFrame: () => {
      const api = useContext(frame.FrameContext)?.api;
      return {
        ...api,
        host: {
          ...api?.host,
          capabilities: { service: "self" },
          features: {},
          wires: { ...api?.host.wires, screening: { readLearning, changeLearning: vi.fn() } },
        },
      };
    },
  };
});
afterEach(() => {
  cleanup();
  readLearning.mockClear();
});

it("Waiting reads only the live mailbox and the legacy stand-down", async () => {
  Object.assign(WORDS.en, en);
  mountPlace(modelOf({ flushes: 0 }));
  expect(await screen.findByRole("button", { name: "OK" })).toBeTruthy();
  expect(readLearning.mock.calls.flat()).toEqual(["pine", "oak"]);
});

function Settings() {
  const learning = useScreenerLearningSettings();
  return learning && <LearningControls learning={learning} />;
}

it("starts on the live mailbox and leaves removed mailboxes out of the chooser", async () => {
  render(
    <TextProvider locale="en" messages={{ ...WORDS.en, ...en }} timeZone="UTC">
      <Settings />
    </TextProvider>,
  );
  expect(await screen.findByRole("switch")).toBeTruthy();
  expect(readLearning.mock.calls.flat()).toEqual(["pine"]);
  fireEvent.click(screen.getByRole("button", { name: "Pine · Mailbox" }));
  expect(screen.queryByRole("menuitemradio", { name: "Birch" })).toBeNull();
  expect(screen.getByRole("menuitemradio", { name: "Oak" })).toBeTruthy();
});
