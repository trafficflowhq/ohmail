/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { NONE } from "../../../src/host/index.js";
import { ConnectForm } from "../../../src/mailboxes/connect/index.js";
import { TextProvider } from "../../../src/text/index.js";
import { fakeDoor, P, WORDS } from "./support.js";

/**
 * THE PROTON NOTE NAMES A CHOICE OUT LOUD, SO THE NAME HAS TO BE ON A TILE.
 *
 * Both of its sentences point at the generic entry by quoted name — "“X” here does not reach it",
 * "choose “X” and type 127.0.0.1". On the paged chooser the generic tile is the compact one, and the
 * note quoted the long label instead: a person reading the warning could not find the choice it
 * named. The note quotes the name the same chooser's tile carries, in both sentences.
 */
afterEach(cleanup);

const page = (material: ReactNode): ReactNode => material;

/** The connect form as a paged surface mounts it: the chooser of tiles, nothing else. */
function chooser(localBridge: boolean): HTMLElement {
  const { door } = fakeDoor({ localServerWait: localBridge });
  const view = render(
    <TextProvider locale="en" messages={WORDS as never} timeZone="UTC">
      <ConnectForm
        ask={{ purpose: { kind: "firstRun" }, onDone: () => {} }}
        door={door}
        factor={NONE}
        page={page}
      />
    </TextProvider>,
  );
  return view.container;
}

const tileNames = (el: HTMLElement): string[] =>
  [...el.querySelectorAll<HTMLButtonElement>(".oh-choicetiles button")].map((b) =>
    (b.textContent ?? "").trim(),
  );

/** Open the Proton note and return its text. */
function protonNote(el: HTMLElement): string {
  fireEvent.click(screen.getByRole("button", { name: P.protonShort }));
  return el.querySelector(".oh-settingnote")?.textContent ?? "";
}

/** The name a note quotes, read off the note itself. */
const quoted = (note: string): string => note.match(/“([^”]+)”/)?.[1] ?? "";

describe("the Proton note quotes the generic tile as the chooser shows it", () => {
  it("the warning names the tile that stands, and no name that does not", () => {
    const el = chooser(false);
    const names = tileNames(el);
    expect(names, "the generic entry is the compact tile on this chooser").toContain(P.otherShort);
    const note = protonNote(el);
    expect(quoted(note)).toBe(P.otherShort);
    expect(names, "the quoted name is one the person can see").toContain(quoted(note));
    expect(note).toBe(P.protonNote.replace("{other}", P.otherShort));
    expect(note, "no tile is called by the long label here").not.toContain(P.otherLabel);
  });

  it("the sentence that says how to reach Bridge on this computer names the same tile", () => {
    const el = chooser(true);
    const names = tileNames(el);
    const note = protonNote(el);
    expect(quoted(note)).toBe(P.otherShort);
    expect(names).toContain(quoted(note));
    expect(note).toBe(P.protonNoteDesktop.replace("{other}", P.otherShort));
  });
});
