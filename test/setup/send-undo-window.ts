/**
 * A PRESSED SEND WAITS FIVE SECONDS on the device before it is handed to the mail server (Undo send). The suites
 * that press Send read what it does once it is handed over: what reaches the wire, what the outbox holds, what
 * the thread and Drafts say. They stand without the wait, so each still reads its send within its own rounds. A
 * pressed send is drawn the same way either way (in its thread, never handed to the sidebar): only the wait is
 * taken out.
 *
 * The window itself is read by its own tests, which put it back: `packages/client-engine/test/
 * send-undo-window.test.ts` (the hold on both device stores), `apps/webapp/test/send-undo-window.test.tsx` (the
 * send machine), `apps/webapp/test/send-undo-window.pg.test.ts` (one delivery on real Postgres) and
 * `apps/webapp/test/send-undo-in-the-thread.test.tsx` (the shell, with a window standing).
 */
import { beforeEach } from "vitest";
import {
  setSendsInThreadForTest,
  setUndoSendWindowForTest,
} from "../../packages/app-logic/src/writing/undo-window.js";

beforeEach(() => {
  /* On for every suite, as in the product; the suites that pin the flow before turn it off themselves. */
  setSendsInThreadForTest(null);
  setUndoSendWindowForTest(0);
});
