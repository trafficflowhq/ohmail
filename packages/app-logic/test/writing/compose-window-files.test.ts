import { afterEach, describe, expect, it } from "vitest";
import type { ComposeAttachment } from "@ohmail/wire";
import { isOnServer, serverFileOf } from "../../src/write/server-file.js";
import {
  offerComposeWindowFiles,
  receiveComposeWindowFiles,
  takeComposeWindowFiles,
} from "../../src/writing/compose-window-files.js";

/**
 * A LETTER MOVED INTO A WINDOW OF ITS OWN TAKES ITS FILES ALONG AS WHAT THEY ARE. A message between windows copies an
 * attachment: one that only the server holds arrived as an empty file, was handed over as a new one, and left with the letter
 * beside the real one.
 */
const owner = { id: "acc-window" } as never;
const ends: Array<() => void> = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
});
const file = (filename: string, contentBase64: string): ComposeAttachment => ({
  filename,
  contentType: "application/pdf",
  contentBase64,
});

async function move(
  files: ComposeAttachment[],
  whole: (id: string) => string | null,
): Promise<ComposeAttachment[]> {
  const offer = offerComposeWindowFiles(owner, "letter-1", files, whole)!;
  ends.push(offer.cancel);
  const got = await new Promise<boolean>((done) =>
    ends.push(receiveComposeWindowFiles(owner, "letter-1", done)),
  );
  expect([got, await offer.received]).toEqual([true, true]);
  return takeComposeWindowFiles(owner, "letter-1");
}

describe("the files of a letter that moves into its own window", () => {
  it("one the server alone holds stays that, by its number, size and checksum; one this window has too keeps both", async () => {
    const [there, both] = [file("there.pdf", ""), file("both.pdf", "aGVsbG8=")];
    isOnServer(there, { slot: "compose:1#1", id: "f-there", sizeBytes: 10, here: false });
    isOnServer(both, { slot: "compose:1#1", id: "f-both", sizeBytes: 5, here: true });
    const moved = await move([there, both], (id) => `sha-${id}`);
    expect(moved.map(serverFileOf)).toEqual([
      { slot: "", id: "f-there", sizeBytes: 10, here: false, contentSha256: "sha-f-there" },
      { slot: "", id: "f-both", sizeBytes: 5, here: true, contentSha256: "sha-f-both" },
    ]);
    expect(moved.map((f) => f.contentBase64)).toEqual(["", "aGVsbG8="]);
    expect(Object.keys(moved[0]!).sort(), "nothing beside an attachment's own fields").toEqual([
      "contentBase64",
      "contentType",
      "filename",
    ]);
  });

  it("one the server does not have whole goes by its bytes, as a new file of the other window; one nobody handed over too", async () => {
    const [half, plain] = [file("half.pdf", "aGVsbG8="), file("plain.pdf", "aGk=")];
    isOnServer(half, { slot: "compose:1#1", id: "f-half", sizeBytes: 5, here: true });
    const moved = await move([half, plain], () => null);
    expect(moved.map(serverFileOf)).toEqual([undefined, undefined]);
    expect(moved.map((f) => f.contentBase64)).toEqual(["aGVsbG8=", "aGk="]);
  });

  it("one moved on by a window that never reached the server keeps the number and checksum it came with", async () => {
    const both = file("both.pdf", "aGVsbG8=");
    isOnServer(both, { slot: "compose:1#1", id: "f-both", sizeBytes: 5, here: true });
    const between = await move([both], () => "sha-both");
    const [last] = await move(between, () => null);
    expect(serverFileOf(last!)).toEqual({
      slot: "",
      id: "f-both",
      sizeBytes: 5,
      here: true,
      contentSha256: "sha-both",
    });
  });
});
