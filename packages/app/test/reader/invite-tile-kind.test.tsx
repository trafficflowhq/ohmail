// @vitest-environment jsdom
/**
 * A CALENDAR PART'S TILE KIND. The calendar reader recognizes both `text/calendar` and
 * `application/ics`; the tile must say ICS for both, whatever the filename ends in — an invite
 * saved as invite.dat is still an invite. Any other declared type keeps the name's ending.
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ReaderFile, ReaderFiles } from "../../src/reader/ports.js";
import { letter, mountReader } from "./support/mail.js";

afterEach(cleanup);

const file = (id: string, filename: string, mimeType: string): ReaderFile => ({
  id,
  filename,
  mimeType,
  sizeBytes: 2048,
  state: "idle",
  inline: false,
});

function strip(mimeType: string, filename: string) {
  const files = {
    hold: () => () => {},
    itemsOf: () => ({ state: "ready", items: [file("a1", filename, mimeType)] }),
    open: () => {},
    ensure: () => {},
    downloadAll: () => {},
    downloadingAll: () => false,
    cidImagesOf: () => new Map(),
    needCidImages: () => {},
  } as unknown as ReaderFiles;
  mountReader({ letters: [letter("m1")], open: "m1", parts: { files } });
}

it("says ICS for a meeting file of type application/ics, with its own name", () => {
  strip("application/ics; method=REQUEST", "meeting.ics");
  expect(screen.getByText("ICS")).toBeTruthy();
  expect(screen.getByText("meeting.ics")).toBeTruthy();
});

it("says ICS for an invite of type Application/ICS whatever its name ends in", () => {
  strip("Application/ICS", "invite.dat");
  expect(screen.getByText("ICS")).toBeTruthy();
  expect(screen.getByText("invite.dat")).toBeTruthy();
});

it("still says DAT for a binary-typed file named invite.dat", () => {
  strip("application/octet-stream", "invite.dat");
  expect(screen.getByText("DAT")).toBeTruthy();
  expect(screen.getByText("invite.dat")).toBeTruthy();
});
