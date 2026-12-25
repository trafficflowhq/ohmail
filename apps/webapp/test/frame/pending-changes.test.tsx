/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  MemoryMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  OUTBOX_ABANDONED_TYPE,
  OUTBOX_TYPE,
  waterlineIdOf,
} from "@ohmail/client-engine";
import { DEMO_NOW, FixturesAdapter } from "@ohmail/testing/adapter";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import frameDe from "../../../../packages/app/messages/frame.de.json" with { type: "json" };
import writeDe from "../../../../packages/app/messages/write.de.json" with { type: "json" };
import frameEn from "../../../../packages/app/messages/frame.en.json" with { type: "json" };
import writeEn from "../../../../packages/app/messages/write.en.json" with { type: "json" };
import { Frame } from "../../../../packages/app/src/frame/Frame.js";
import { MailGround } from "../../../../packages/app/src/mail/index.js";
import { TextProvider } from "../../../../packages/app/src/text/index.js";
import { WORDS } from "../../../../packages/app/test/reader/support/mail.js";
import { fakeHost } from "../../../../packages/app/test/support/fake-host.js";
import { fakeAddress, fakeWindow } from "../../../../packages/app/test/support/fake-window.js";

const move = { kind: "move", messageId: "giulia", folder: "ohmail/News" } as const;
const flags = { kind: "mark_seen", messageIds: ["petra"], unread: false } as const;
const busy = () => new MutationRejectedError("The server is busy.", { status: 503, retryable: true });
const cardAction = () => screen.queryByRole("button", { name: /^(Show|Review changes)$/i });

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function setup(
  housekeeping = false,
  seed?: (store: MemoryMirrorStore, now: number) => Promise<void>,
  initialRefusal?: MutationRejectedError,
  locale: "en" | "de" = "en",
  room: "desktop" | "phone" = "desktop",
) {
  let now = DEMO_NOW.getTime();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const adapter = new FixturesAdapter();
  const store = new MemoryMirrorStore();
  if (housekeeping) {
    await store.commitLocal(
      [
        {
          type: OUTBOX_TYPE,
          id: "dismiss",
          entity: {
            v: 3,
            id: "dismiss",
            key: "dismiss",
            n: 0,
            at: now,
            mutation: { kind: "folder_op_dismiss", folderId: "folder" },
          },
        },
      ],
      [],
    );
  }
  await seed?.(store, now);
  const mutate = vi.spyOn(adapter, "mutate");
  if (initialRefusal) mutate.mockRejectedValue(initialRefusal);
  if (housekeeping) mutate.mockRejectedValueOnce(busy());
  const engine = new OhmailEngine({ adapter, store, now: () => new Date(now) });
  await engine.start();
  const { host } = fakeHost({
    engine,
    window: fakeWindow(room),
    service: "self",
    scope: "account",
    address: fakeAddress("#/ohbox"),
    above: MailGround,
    places: {
      ohbox: { id: "ohbox", body: "ohbox", rail: null, panes: { kind: "wide", Wide: () => null } },
    },
  });
  render(
    <TextProvider locale={locale} messages={locale === "en" ? { ...WORDS.en, ...frameEn, ...writeEn } : { ...WORDS.de, ...frameDe, ...writeDe }} timeZone="UTC">
      <Frame host={host} />
    </TextProvider>,
  );
  return {
    adapter,
    engine,
    mutate,
    store,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

it("keeps a batch of read flags and housekeeping out of the sidebar card", async () => {
  const { engine, mutate, advance } = await setup(true);
  mutate.mockRejectedValue(busy());
  await act(async () => {
    await engine.mutate({ ...flags, messageIds: [...flags.messageIds] });
    await engine.mutate({ kind: "feed_mark_seen", messageIds: ["giulia"] });
  });
  advance(12 * 60_000);
  await act(async () => engine.syncOnce());
  expect(engine.pendingMutations().some((change) => change.mutation.kind === "mark_seen")).toBe(true);
  expect(cardAction()).toBeNull();
});

it("retries a transient move silently after backoff and clears it under the same key", async () => {
  const { engine, mutate, advance } = await setup();
  mutate.mockRejectedValueOnce(busy());
  await act(async () => {
    await engine.mutate(move);
  });
  await act(async () => engine.syncOnce());
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(engine.pendingMutations()).toHaveLength(1);
  expect(cardAction()).toBeNull();

  advance(60_000);
  await act(async () => engine.syncOnce());
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(mutate.mock.calls[1]?.[1].idempotencyKey).toBe(mutate.mock.calls[0]?.[1].idempotencyKey);
  expect(engine.pendingMutations()).toHaveLength(0);
  expect(engine.abandoned()).toHaveLength(0);
  expect(cardAction()).toBeNull();
});

it("names a permanent move refusal and opens the action for that change", async () => {
  const { engine, mutate } = await setup();
  mutate.mockRejectedValueOnce(
    new MutationRejectedError("You cannot move mail to this folder.", {
      status: 403,
      code: "forbidden",
      retryable: false,
    }),
  );
  await act(async () => engine.mutate(move));
  expect(screen.getByRole("status").textContent).toContain("Try moving the letter again");
  expect(within(screen.getByRole("status")).getAllByRole("button")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("You cannot move mail to this folder.")).toBeTruthy();
  expect(dialog.getByRole("button", { name: frameEn.sync.unsavedDiscard })).toBeTruthy();
  expect(dialog.queryByRole("button", { name: frameEn.sync.unsavedRetry })).toBeNull();
});

it("hides pending explicit changes while the device is offline", async () => {
  const { engine, mutate, advance } = await setup();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  act(() => window.dispatchEvent(new Event("offline")));
  mutate.mockRejectedValue(
    new MutationRejectedError("Connection lost.", { code: "network", retryable: true }),
  );
  await act(async () => engine.mutate(move));
  advance(30 * 60_000);
  await act(async () => engine.syncOnce());
  expect(engine.pendingMutations()).toHaveLength(1);
  expect(cardAction()).toBeNull();
});

it("names a move only after it has been waiting online beyond normal retries", async () => {
  const { engine, mutate, advance } = await setup();
  mutate.mockRejectedValue(busy());
  await act(async () => engine.mutate(move));
  advance(9 * 60_000);
  await act(async () => engine.syncOnce());
  expect(cardAction()).toBeNull();
  advance(2 * 60_000);
  await act(async () => engine.syncOnce());
  expect(screen.getByRole("status").textContent).toContain("A message is still waiting to be moved");
  expect(screen.getByRole("button", { name: "Review changes" })).toBeTruthy();
});

it("retires a queued change when the server says the message is gone", async () => {
  const { engine, mutate } = await setup();
  mutate.mockRejectedValueOnce(busy());
  await act(async () => engine.mutate(move));
  mutate.mockRejectedValueOnce(
    new MutationRejectedError("message not found", {
      status: 404,
      code: "not_found",
      retryable: false,
    }),
  );
  let status: string | undefined;
  await act(async () => {
    status = (await engine.flushPending())[0]?.status;
  });
  expect(engine.pendingMutations()).toHaveLength(0);
  expect(engine.abandoned()).toHaveLength(0);
  expect(cardAction()).toBeNull();
  expect(status).toBe("superseded");
});

it("saves a feed's view position locally even when no request could go through", async () => {
  const { engine, mutate, store } = await setup();
  mutate.mockRejectedValue(busy());
  await act(async () =>
    engine.mutate({
      kind: "feed_mark_seen",
      view: "reads",
      upToId: "f1",
      messageIds: [],
    }),
  );
  expect(mutate).not.toHaveBeenCalled();
  expect(store.get("view_meta", waterlineIdOf("reads"))).toMatchObject({ newestSeenId: "f1" });
  expect(store.entries(OUTBOX_TYPE)).toHaveLength(0);
});

const missingScreener = () =>
  new MutationRejectedError("screener item not found", { status: 404, code: "not_found" });

function seedScreener(type: string, lastError?: MutationRejectedError) {
  return (store: MemoryMirrorStore, at: number) => store.commitLocal(
    ["one", "two", "three", "four"].map((id, n) => ({
      type,
      id,
      entity: {
        v: 3, id, key: id, n, at,
        mutation: { kind: "screener_decide", senderId: id, decision: "yes" },
        ...(lastError ? { lastError: { message: lastError.message, code: lastError.code, status: lastError.status } } : {}),
      },
    })),
    [],
  );
}

it("clears four queued Screener decisions whose items are gone without showing a card", async () => {
  const logged = vi.spyOn(console, "info").mockImplementation(() => {});
  const { engine, store, mutate } = await setup(false, seedScreener(OUTBOX_TYPE), missingScreener());
  expect(mutate).toHaveBeenCalledTimes(4);
  expect(engine.pendingMutations()).toHaveLength(0);
  expect(store.entries(OUTBOX_TYPE)).toHaveLength(0);
  expect(cardAction()).toBeNull();
  expect(store.entries(OUTBOX_ABANDONED_TYPE)).toHaveLength(0);
  const counters = logged.mock.calls.filter(([label]) => label === "ohmail: obsolete_outbox_changes");
  expect(counters).toEqual(Array.from({ length: 4 }, () => ["ohmail: obsolete_outbox_changes", 1]));
});

it("clears old not-found refusal records on startup without ever showing them", async () => {
  const { engine, store, mutate } = await setup(false, seedScreener(OUTBOX_ABANDONED_TYPE, missingScreener()));
  expect(mutate).not.toHaveBeenCalled();
  expect(cardAction()).toBeNull();
  expect(engine.abandoned()).toHaveLength(0);
  expect(store.entries(OUTBOX_ABANDONED_TYPE)).toHaveLength(0);
});

it("groups identical lasting move failures and discards them all in one press", async () => {
  const { engine, store, mutate } = await setup();
  mutate.mockRejectedValue(new MutationRejectedError("You cannot move mail to this folder.", {
    status: 403, code: "forbidden", retryable: false,
  }));
  await act(async () => {
    await engine.mutate(move);
    await engine.mutate({ ...move, messageId: "petra" });
  });
  expect(engine.abandoned()).toHaveLength(2);
  expect(screen.getAllByRole("status")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  const dialog = within(screen.getByRole("dialog"));
  const discard = dialog.getByRole("button", { name: "Discard all" });
  const writes = vi.spyOn(store, "commitLocal");
  expect(dialog.getAllByRole("listitem")).toHaveLength(1);
  expect(dialog.getByText(/2 changes met the same problem/)).toBeTruthy();
  await act(async () => { fireEvent.click(discard); });
  expect(writes).toHaveBeenCalledTimes(1);
  expect(writes.mock.calls[0]?.[1].filter(({ type }) => type === OUTBOX_ABANDONED_TYPE)).toHaveLength(2);
  expect(engine.abandoned()).toHaveLength(0);
  expect(store.entries(OUTBOX_ABANDONED_TYPE)).toHaveLength(0);
  expect(cardAction()).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("opens the refused draft text from the pending changes card after startup", async () => {
  const body = "Keep this paragraph for Friday";
  const { engine } = await setup(false, async (store, at) => {
    await store.putLocal(OUTBOX_TYPE, "writing", {
      v: 3, id: "writing", key: "writing", at, n: 0,
      mutation: { kind: "draft_save", draftId: null, mailboxId: "mailbox", subject: "Plans",
        threadId: "removed", body, to: [], cc: [], bcc: [] },
    });
  }, new MutationRejectedError("Missing thread", { code: "not_found", status: 404 }));
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByDisplayValue(body)).toBeTruthy();
  await act(async () => { fireEvent.click(dialog.getByRole("button", { name: "Discard" })); });
  expect(engine.abandoned()).toEqual([]);
});

for (const locale of ["en", "de"] as const) {
  const words = locale === "en" ? frameEn.sync : frameDe.sync;
  for (const room of ["desktop", "phone"] as const) {
    it(`asks for a Sent check on the ${room} card and in review in ${locale}`, async () => {
      const { mutate } = await setup(false, (store, at) => store.putLocal(OUTBOX_TYPE, "send", {
        v: 3, id: "send", key: "send", at, n: 0, wired: true,
        mutation: { kind: "mail_send", draftId: "draft", mailboxId: "mailbox", subject: "Plans",
          body: "Unconfirmed", to: [], cc: [], bcc: [], inReplyTo: null },
        lastError: { status: 404, code: null, message: "Missing route" },
      }), undefined, locale, room);
      const check = locale === "en" ? /Check Sent/ : /Prüfe.*Gesendet/;
      expect(document.body.textContent).toMatch(check);
      fireEvent.click(screen.getByRole("button", { name: words.unsavedReview }));
      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).toMatch(check);
      expect(dialog.textContent).not.toContain(words.unsavedNoReason);
      expect(within(dialog).queryByRole("button", { name: words.unsavedRetry })).toBeNull();
      expect(mutate).not.toHaveBeenCalled();
    });

    it(`explains missing draft sources in ${locale} on ${room}`, async () => {
      await setup(false, (store, at) => store.commitLocal(["thread", "forwarded message"].map((source, n) => ({
        type: OUTBOX_ABANDONED_TYPE, id: source, entity: {
          v: 3, id: source, key: source, at, n,
          mutation: { kind: "draft_save", draftId: null, mailboxId: "mailbox", subject: "Plans",
            body: n ? "Forward text" : "Reply text", to: [], cc: [], bcc: [],
            ...(n ? { forwardOfMessageId: "gone" } : { threadId: "gone" }) },
          lastError: { status: 404, code: "not_found", message: source + " not found" },
        },
      })), []), undefined, locale, room);
      fireEvent.click(screen.getByRole("button", { name: words.unsavedReview }));
      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).not.toContain("not found");
      expect(dialog.textContent).toMatch(locale === "en" ? /original conversation/ : /ursprüngliche Unterhaltung/);
      expect(dialog.textContent).toMatch(locale === "en" ? /message you wanted to forward/ : /Nachricht, die du weiterleiten/);
      for (const text of ["Forward text", "Reply text"]) expect(within(dialog).getByDisplayValue(text)).toBeTruthy();
    });
  }
}

it("explains a missing Trash folder in German without asking to delete again", async () => {
  const reason = "this mailbox has no Trash folder";
  const { engine, mutate } = await setup(false, undefined, undefined, "de", "phone");
  mutate.mockRejectedValueOnce(
    new MutationRejectedError(reason, { status: 422, code: "no_trash_folder", retryable: false }),
  );
  await act(async () => engine.mutate({ kind: "message_delete", messageId: "giulia" }));
  fireEvent.click(screen.getByRole("button", { name: frameDe.sync.unsavedReview }));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toMatch(/Papierkorb/);
  expect(dialog.textContent).not.toContain(reason);
  expect(dialog.textContent).not.toContain("Lösche die Mail erneut");
  expect(within(dialog).getByRole("button", { name: frameDe.sync.unsavedRetry })).toBeTruthy();
});

for (const locale of ["en", "de"] as const) {
  it(`directs deletion to the provider in the phone notice and review in ${locale}`, async () => {
    const words = locale === "en" ? frameEn.sync : frameDe.sync;
    const { engine, mutate } = await setup(false, undefined, undefined, locale, "phone");
    mutate.mockRejectedValueOnce(
      new MutationRejectedError("Missing folder", { status: 422, code: "no_trash_folder", retryable: false }),
    );
    await act(async () => engine.mutate({ kind: "message_delete", messageId: "giulia" }));
    const guidance = locale === "en" ? /no Trash folder.*provider/ : /keinen Papierkorb.*Anbieter/;
    expect(document.body.textContent).toMatch(guidance);
    fireEvent.click(screen.getByRole("button", { name: words.unsavedReview }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toMatch(guidance);
    expect(within(dialog).getByRole("button", { name: words.unsavedDiscard })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: words.unsavedRetry })).toBeTruthy();
  });
}

const noTrashRefusal = () =>
  new MutationRejectedError("Missing folder", { status: 422, code: "no_trash_folder", retryable: false });

it("a delete refused for want of a Trash names its letter and offers to try again", async () => {
  const { engine, mutate } = await setup();
  mutate.mockRejectedValueOnce(noTrashRefusal());
  await act(async () => engine.mutate({ kind: "message_delete", messageId: "giulia" }));
  fireEvent.click(screen.getByRole("button", { name: frameEn.sync.unsavedReview }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/Re: Glaze order/)).toBeTruthy();
  expect(dialog.getByRole("button", { name: frameEn.sync.unsavedRetry })).toBeTruthy();
  expect(dialog.getByRole("button", { name: frameEn.sync.unsavedDiscard })).toBeTruthy();
});

it("tried again once the mailbox has a Trash, the row goes and the letter is in the Trash", async () => {
  const { adapter, engine, mutate } = await setup();
  mutate.mockRejectedValueOnce(noTrashRefusal());
  await act(async () => engine.mutate({ kind: "message_delete", messageId: "giulia" }));
  fireEvent.click(screen.getByRole("button", { name: frameEn.sync.unsavedReview }));
  const dialog = screen.getByRole("dialog");
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: frameEn.sync.unsavedRetry }));
  });
  expect(engine.abandoned()).toHaveLength(0);
  expect(screen.queryByRole("dialog")).toBeNull();
  const trash = await adapter.listTrash();
  expect(trash.items.map((row) => row.id)).toContain("giulia");
});

it("tried again while there is still none, the row stays and says so", async () => {
  const { engine, mutate } = await setup();
  mutate.mockRejectedValueOnce(noTrashRefusal());
  await act(async () => engine.mutate({ kind: "message_delete", messageId: "giulia" }));
  fireEvent.click(screen.getByRole("button", { name: frameEn.sync.unsavedReview }));
  mutate.mockRejectedValueOnce(noTrashRefusal());
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: frameEn.sync.unsavedRetry }));
  });
  expect(engine.abandoned()).toHaveLength(1);
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getAllByRole("listitem")).toHaveLength(1);
  expect(screen.getByRole("dialog").textContent).toMatch(/no Trash folder/);
  expect(mutate.mock.calls[1]?.[1].idempotencyKey).toBe(mutate.mock.calls[0]?.[1].idempotencyKey);
});

it("two refused deletes stand in two rows, and each is tried again alone", async () => {
  const { engine, mutate } = await setup();
  for (const messageId of ["giulia", "petra"]) {
    mutate.mockRejectedValueOnce(noTrashRefusal());
    await act(async () => engine.mutate({ kind: "message_delete", messageId }));
  }
  fireEvent.click(screen.getByRole("button", { name: frameEn.sync.unsavedReview }));
  const rows = within(screen.getByRole("dialog")).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  const mine = rows.find((row) => /Re: Glaze order/.test(row.textContent ?? ""))!;
  await act(async () => {
    fireEvent.click(within(mine).getByRole("button", { name: frameEn.sync.unsavedRetry }));
  });
  expect(engine.abandoned().map((m) => "messageId" in m.mutation && m.mutation.messageId)).toEqual(["petra"]);
});

it("a refusal the version before wrote down can be tried again as well", async () => {
  const { engine, mutate, store } = await setup();
  mutate.mockRejectedValueOnce(noTrashRefusal());
  await act(async () => engine.mutate({ kind: "message_delete", messageId: "giulia" }));
  const [row] = store.entries(OUTBOX_ABANDONED_TYPE);
  await act(async () => store.commitLocal([
    { type: OUTBOX_ABANDONED_TYPE, id: row!.id, entity: { ...(row!.entity as object), retryRefused: "no_trash_folder" } },
  ], []));
  expect(engine.abandoned().map((m) => m.retryable)).toEqual([true]);
});
