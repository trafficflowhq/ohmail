/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { letterBody as Letter } from "@ohmail/app/reader/body";
import { TextProvider } from "@ohmail/app/text";
import { OhmailEngine } from "@ohmail/client-engine";
import { forgetMailDocs } from "@ohmail/letter-body/cache";
import messages from "../messages/en.json";

const chunk = vi.hoisted(() => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release, paper: vi.fn(), history: vi.fn() };
});

vi.mock("../../../packages/client-engine/src/letter-paper.js", async (original) => {
  chunk.paper();
  return original();
});
vi.mock("../../../packages/client-engine/src/quoted-history.js", async (original) => {
  chunk.history();
  return original();
});
vi.mock("../../../packages/app/src/reader/body/LetterBody.js", async (original) => {
  await chunk.wait;
  return original();
});

afterEach(cleanup);

it("leaves letter layout out of the engine and sign-out, and opens a letter during preload", async () => {
  expect(OhmailEngine).toBeDefined();
  expect(forgetMailDocs).toBeDefined();
  expect(chunk.paper).not.toHaveBeenCalled();
  expect(chunk.history).not.toHaveBeenCalled();

  const ready = Letter.preload();
  render(
    <TextProvider locale="en" messages={messages} timeZone="UTC">
      <Letter messageId="first" text="Meet on Thursday" html={null} subject="Plans" scheme="light"
        owner={null} onNotice={vi.fn()} onControls={vi.fn()} imageProxy={null}
        remoteLoaded={false} loadTrackingPixels={false} />
    </TextProvider>,
  );
  expect(await screen.findByText(messages.viewError.loading)).toBeTruthy();
  await act(async () => {
    chunk.release();
    await ready;
  });
  expect(screen.getByText("Meet on Thursday")).toBeTruthy();
  expect(chunk.paper).toHaveBeenCalledOnce();
  expect(chunk.history).toHaveBeenCalledOnce();
});
