/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConsentContext, SCREENER_ACKNOWLEDGEMENTS, type ConsentRow } from "@ohmail/app-logic/consent";
import { WriteAbove } from "../../src/write/above.js";
import { ReplySheet } from "../../src/write/reply-views.js";
import { writeEntry } from "../../src/write/entry.js";
import type { WriteBeside, WriteParts, Writing } from "../../src/write/ports.js";
import writeEn from "../../messages/write.en.json" with { type: "json" };
import { fakeAddress } from "../support/fake-window.js";
import { letter, mountReader, READER_PLACE, WORDS } from "./support/mail.js";

const sizes = ["desktop", "phone"] as const;
const sender = { name: "Studio", address: "studio@sample.invalid" };
const first = { name: "Ari", address: "ari@sample.invalid" };
const second = { name: "Robin", address: "robin@sample.invalid" };
const third = { name: "Sage", address: "sage@sample.invalid" };
const ownMailbox = {
  id: "mb-1",
  address: sender.address,
  displayName: sender.name,
  addressIsOwn: true,
  status: "active",
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

function panel() {
  return within(screen.getByRole("toolbar", { name: "Actions" }));
}

it.each(sizes)("keeps a refused or rejected clipboard write available to retry on %s", async (size) => {
  const copied: string[] = [];
  mountReader({
    letters: [letter("m1", { cc: [first] })],
    open: "m1",
    size,
    parts: {
      copy: async (text) => {
        copied.push(text);
        if (copied.length === 1) return false;
        if (copied.length === 2) throw new Error("Clipboard denied");
        return true;
      },
    },
  });
  const card = () => screen.getByRole("dialog", { name: "Options for Ari" });
  fireEvent.click(screen.getByRole("button", { name: "Ari" }));
  for (let attempt = 0; attempt < 2; attempt++) {
    await act(async () => fireEvent.click(within(card()).getByRole("button", { name: "Copy address" })));
    expect(within(card()).getByRole("status").textContent).toBe(
      "The address could not be copied. Try again.",
    );
  }
  await act(async () => fireEvent.click(within(card()).getByRole("button", { name: "Copy address" })));
  expect(copied).toEqual([first.address, first.address, first.address]);
  expect(screen.queryByRole("dialog", { name: "Options for Ari" })).toBeNull();
});

function Consent({ children }: { children: ReactNode }) {
  const [screenerAcknowledgements, remember] = useState(0);
  const row = {
    screenerAcknowledgements,
    acknowledgeScreener: (kind: keyof typeof SCREENER_ACKNOWLEDGEMENTS) =>
      remember((previous) => previous | SCREENER_ACKNOWLEDGEMENTS[kind]),
  } as ConsentRow;
  return <ConsentContext.Provider value={row}>{children}</ConsentContext.Provider>;
}

it.each(sizes.flatMap((size) => (["ohbox", "search"] as const).map((place) => ({ size, place }))))(
  "confirms the first reader Delete in $place on $size and offers Undo after confirmation",
  async ({ size, place }) => {
    const address = fakeAddress(`#/${place}/m/m1`);
    mountReader({
      letters: [letter("m1"), letter("m2")],
      open: "m1",
      size,
      wrapper: Consent,
      host: { address, places: { ohbox: READER_PLACE, search: { ...READER_PLACE, id: "search" } } },
    });
    const deleteFromMore = () => {
      fireEvent.click(panel().getByRole("button", { name: "More" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    };
    const question = () => screen.getByRole("dialog", { name: /Move to Trash/ });
    deleteFromMore();
    fireEvent.click(within(question()).getByRole("button", { name: "Cancel" }));
    expect(address.read()).toContain("/m/m1");
    deleteFromMore();
    fireEvent.click(within(question()).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(address.read()).not.toContain("/m/m1"));
    fireEvent.click(screen.getByRole("button", { name: /Undo/ }));
    act(() => address.visit(`#/${place}/m/m2`));
    deleteFromMore();
    expect(screen.queryByRole("dialog", { name: /Move to Trash/ })).toBeNull();
    await waitFor(() => expect(address.read()).not.toContain("/m/m2"));
  },
);

const sensitivity = (category: NonNullable<ReturnType<typeof letter>["sensitivity"]>["category"]) => ({
  sensitive: true,
  category,
  no_ai: true,
  no_forward: true,
  no_kb: true,
  priority: false,
});

it("names the protection on each letter and leaves the ordinary letter unmarked", () => {
  const categories = ["otp", "verification", "security_alert", "password_reset", null] as const;
  mountReader({
    letters: [
      ...categories.map((category, index) =>
        letter(`protected-${index}`, {
          from: { ...first, name: `Protected sender ${index}` },
          threadId: "thread",
          sensitivity: sensitivity(category),
          date: new Date(Date.UTC(2026, 10, 10, 9, index)).toISOString(),
        }),
      ),
      letter("ordinary", {
        from: second,
        threadId: "thread",
        date: new Date(Date.UTC(2026, 10, 10, 9, 6)).toISOString(),
      }),
    ],
    open: "ordinary",
  });
  const head = (name: RegExp) => screen.getByRole("button", { name }).closest("header")!;
  expect(
    categories.map((_, i) =>
      within(head(new RegExp(`^Protected sender ${i} `)))
        .getByRole("note")
        .textContent?.trim(),
    ),
  ).toEqual([
    "Verification code",
    "Account verification",
    "Security alert",
    "Password reset",
    "Protected message",
  ]);
  expect(within(head(/^Robin /)).queryByRole("note")).toBeNull();
});

const writer = writeEntry({} as WriteParts).reply;

function ForwardWriter({ children }: { children: ReactNode }) {
  const [forward, setForward] = useState<string | null>(null);
  const writing = {
    openForward: setForward,
    reply: forward === null ? null : { mode: "forward", messageId: forward },
    forwardAsk: forward === null ? null : "security_alert",
    draftReply: { offered: false },
    replyBody: { text: "", html: "" },
    replySendState: () => ({ phase: "idle" }),
    closeReply: () => setForward(null),
    outgoing: () => null,
  } as Writing;
  return (
    <WriteAbove writing={writing} beside={{} as WriteBeside}>
      {children}
    </WriteAbove>
  );
}

it("starts the reply and editor together on reader mount and on a press before either has arrived", () => {
  const blocked = () => new Promise<void>(() => {});
  const sheet = vi.spyOn(ReplySheet, "preload").mockImplementation(blocked);
  const editor = Object.assign(() => null, { preload: vi.fn(blocked) });
  try {
    mountReader({
      letters: [letter("m1", { sensitivity: sensitivity("security_alert") })],
      open: "m1",
      parts: { reply: writeEntry({ editor }).reply },
      words: { ...WORDS.en, ...writeEn },
      wrapper: ForwardWriter,
    });
    expect(sheet).toHaveBeenCalledOnce();
    expect(editor.preload).toHaveBeenCalledOnce();
    fireEvent.click(panel().getByRole("button", { name: "Forward" }));
    expect(sheet).toHaveBeenCalledTimes(2);
    expect(editor.preload).toHaveBeenCalledTimes(2);
  } finally {
    sheet.mockRestore();
  }
});

it("returns focus to the reader after closing the forward warning by its backdrop", async () => {
  mountReader({
    letters: [letter("m1", { sensitivity: sensitivity("security_alert") })],
    open: "m1",
    parts: { reply: writer },
    words: { ...WORDS.en, ...writeEn },
    wrapper: ForwardWriter,
  });
  const forward = () => panel().getByRole("button", { name: "Forward" });
  // Pointer activation need not focus the button on every desktop browser.
  fireEvent.click(forward());
  const warning = screen.getByRole("alertdialog", { name: "Forward this message" });
  expect(warning.textContent).toContain("ohmail flagged this message as a security alert about an account.");
  fireEvent.pointerDown(warning.closest("[data-scrim]")!);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(forward()));
  expect(document.activeElement?.closest("[data-read-column]")).not.toBeNull();
});

it.each(sizes.flatMap((size) => [1, 2].map((count) => ({ size, count }))))(
  "keeps the forwarded audience distinct from the sender contact on $size with $count To recipients",
  async ({ size, count }) => {
    const to = [first, second].slice(0, count);
    mountReader({
      letters: [letter("m1", { from: sender, folder: "Sent", subject: "Fwd: Plans", to })],
      host: { mailboxes: async () => [ownMailbox] },
      open: "m1",
      size,
    });
    const audience = screen.getByText(/^Forwarded to Ari/);
    expect(audience.closest("button")).toBeNull();
    const from = await screen.findByRole("button", { name: /^You / });
    fireEvent.click(from);
    expect(screen.getByRole("dialog", { name: "Options for Studio" })).toBeTruthy();
    fireEvent.click(from);
    for (const person of to) {
      const recipient = screen.getByRole("button", { name: person.name });
      fireEvent.click(recipient);
      expect(screen.getByRole("dialog", { name: `Options for ${person.name}` })).toBeTruthy();
      fireEvent.click(recipient);
    }
  },
);

it("marks blind recipients on the same line as To on a phone", async () => {
  mountReader({
    letters: [
      letter("m1", { from: sender, folder: "Sent", physicalFolder: "Sent", to: [first], sentBcc: [third] }),
    ],
    host: { mailboxes: async () => [ownMailbox] },
    open: "m1",
    size: "phone",
  });
  await screen.findByRole("button", { name: /^You / });
  const row = screen.getByRole("button", { name: first.name }).closest("p")!;
  // What the eye reads: the words said beside each name stand hidden in the row.
  const drawn = row.cloneNode(true) as HTMLElement;
  drawn.querySelectorAll("[hidden]").forEach((words) => words.remove());
  expect(drawn.textContent).toContain("to Ari, Bcc Sage");
  expect(row.querySelectorAll("[data-recipient-field]")).toHaveLength(1);
});

it.each(sizes)("shows the blind audience and its details on the sender's Sent letter on %s", async (size) => {
  mountReader({
    letters: [
      letter("m1", {
        from: sender,
        folder: "Sent",
        physicalFolder: "Sent",
        to: [first],
        cc: [second],
        sentBcc: [third],
      }),
    ],
    host: { mailboxes: async () => [ownMailbox] },
    open: "m1",
    size,
  });
  await screen.findByRole("button", { name: /^You / });
  const hiddenRecipient = screen.getByRole("button", { name: third.name });
  expect(hiddenRecipient.closest("p")?.textContent).toContain(size === "phone" ? "Bcc Sage" : "bcc");
  fireEvent.click(screen.getByRole("button", { name: /Show the exact date/ }));
  expect(screen.getByText("Bcc", { selector: "dt" })).toBeTruthy();
});
