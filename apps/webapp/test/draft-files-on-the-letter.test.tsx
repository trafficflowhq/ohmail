// @vitest-environment jsdom
import { Blob as NodeBlob } from "node:buffer";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useMemo, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComposeAttachment } from "@ohmail/wire";
import { composeAttachCap } from "@ohmail/client-engine";
import { writeBesideOf } from "@ohmail/app-logic/writing/writing-of";
import { isOnServer } from "@ohmail/app-logic/write/files";
import { TextProvider } from "@ohmail/app/text";
import { WriteAbove } from "@ohmail/app/write";
import { Composer } from "@ohmail/ui/mail";
import { formatFileSize } from "@ohmail/ui/file-size";
import { FilesNote, useFiles } from "../../../packages/app/src/write/files/Files";
import en from "../messages/en.json";

/** A FILE ANOTHER DEVICE ATTACHED, on the letter as every other: its size without its bytes, and a look that fetches them. */
afterEach(cleanup);
// The page's own lacks `text()`, which every browser has.
Object.assign(globalThis, { Blob: NodeBlob });
const look = () => screen.getByRole("button", { name: en.attachments.preview.replace("{name}", "plan.txt") });

const away = (filename: string, contentType: string, sizeBytes: number): ComposeAttachment => {
  const file = { filename, contentType, contentBase64: "" };
  isOnServer(file, { slot: "compose:1", id: filename, sizeBytes, here: false });
  return file;
};

function Letter({ files, onServer, seen }: {
  files: ComposeAttachment[];
  onServer: NonNullable<Parameters<typeof useFiles>[0]["onServer"]>;
  seen?: (attaching: readonly string[], used: number) => void;
}) {
  const [list, setList] = useState(files);
  const now = useRef(list);
  const controls = useFiles({
    list, now: () => now.current, onList: (next) => { now.current = next; setList(next); }, cap: { bytes: composeAttachCap(null), binding: "mailbox" }, locked: false, forward: false, onServer,
  });
  seen?.(controls.model.attaching, controls.model.used);
  return (
    <Composer
      label="Letter" head={null} files={controls.files} note={controls.note ? <FilesNote sentence={controls.note} /> : undefined}
      foot={{ label: "Letter tools", attach: controls.attach }} onFiles={controls.onFiles}
    >
      <div />
    </Composer>
  );
}
function Page(props: Parameters<typeof Letter>[0]) {
  const beside = useMemo(() => writeBesideOf(null as never, "acc", "strict", false, (bytes) => formatFileSize(bytes, "en"), () => true), []);
  return (
    <TextProvider locale="en" messages={en} timeZone="UTC">
      <WriteAbove writing={{} as never} beside={beside}>
        <Letter {...props} />
      </WriteAbove>
    </TextProvider>
  );
}

describe("a file that is on the account's server alone", () => {
  it("shows its size and counts toward the letter's limit; its bytes are fetched for a look, once, and not before", async () => {
    const read = vi.fn(async () => new TextEncoder().encode("the plan in words"));
    const seen = vi.fn();
    render(<Page files={[away("plan.txt", "text/plain", 1_500_000)]} onServer={{ waiting: [], read }} seen={seen} />);
    expect(document.body.textContent).toContain("plan.txt");
    expect(document.body.textContent).toContain(formatFileSize(1_500_000, "en"));
    expect(seen).toHaveBeenLastCalledWith([], 1_500_000);
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(look());
    await waitFor(() => expect(document.body.textContent).toContain("the plan in words"));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("a look that is closed gives its fetch up, and one that fails says so", async () => {
    let signal: AbortSignal | undefined;
    const read = vi.fn((_file: ComposeAttachment, s?: AbortSignal) => { signal = s; return new Promise<Uint8Array>(() => {}); });
    const { unmount } = render(<Page files={[away("plan.txt", "text/plain", 10)]} onServer={{ waiting: [], read }} />);
    fireEvent.click(look());
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);

    render(<Page files={[away("plan.txt", "text/plain", 10)]} onServer={{ waiting: [], read: () => Promise.reject(new Error("no line")) }} />);
    const before = document.body.textContent;
    await act(async () => { fireEvent.click(look()); });
    await waitFor(() => expect(document.body.textContent).not.toBe(before));
    expect(document.body.textContent).not.toContain("undefined");
  });

  it("one that is still coming from the other device is said, and the letter waits for it as for one still being read", () => {
    const seen = vi.fn();
    render(<Page files={[away("plan.pdf", "application/pdf", 10)]} onServer={{ waiting: ["plan.pdf"], read: vi.fn() }} seen={seen} />);
    expect(seen).toHaveBeenLastCalledWith(["plan.pdf"], 10);
    expect(document.body.textContent).toContain("Still attaching plan.pdf.");
  });
});
