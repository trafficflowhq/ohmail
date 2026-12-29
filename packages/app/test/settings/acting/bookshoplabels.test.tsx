/** @vitest-environment jsdom */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FoldersPane, foldersState, type FoldersModel } from "../../../src/settings/folders/index.js";
import { AboutPane, aboutStates } from "../../../src/settings/about/index.js";
import { drawn, said } from "./words.js";

afterEach(cleanup);

const shown = (words: string) => (document.body.textContent ?? "").includes(words);
const raw = ["Team", "xn--bcher-kva.example"].join("@");
const readable = "Team@bücher.example";
const states = aboutStates({ lines: [], address: "" }, "");

describe("Folders", () => {
  it("names the mailbox with its domain read as a human writes it", () => {
    const model: FoldersModel = {
      ...foldersState(true),
      mailboxes: [
        { id: "m1", address: raw, on: true },
        { id: "m2", address: "reader@example.org", on: true },
      ],
    };
    drawn(<FoldersPane model={model} />);
    expect(screen.getByRole("group", { name: readable })).toBeTruthy();
    expect(screen.getByRole("group", { name: "reader@example.org" })).toBeTruthy();
    expect(shown("xn--bcher-kva.example")).toBe(false);
  });
});

describe("About", () => {
  it("reads the mailbox in the sentence, for one mailbox and for several", () => {
    drawn(
      <AboutPane
        model={{
          ...states.neverSynced.model,
          mailboxes: { kind: "some", first: raw, others: 0, lastSyncAt: null },
        }}
      />,
    );
    expect(shown(`${readable} — ${said("en", "about", "neverSynced")}.`)).toBe(true);
    expect(shown("xn--bcher-kva.example")).toBe(false);
    cleanup();
    drawn(
      <AboutPane
        model={{
          ...states.neverSynced.model,
          mailboxes: { kind: "some", first: raw, others: 2, lastSyncAt: null },
        }}
      />,
    );
    expect(shown(`${readable} and 2 more`)).toBe(true);
    expect(shown("xn--bcher-kva.example")).toBe(false);
  });
});
