import { describe, expect, it } from "vitest";
import { newComposeRow } from "../../src/ohbox/live.js";
import { composeLandingMessage } from "../../src/writing/send-landing-message.js";
import { landingFor } from "../../src/writing/send-landing.js";

const pending = composeLandingMessage(
  "selection",
  {
    at: 2000,
    body: "Keep the blue tile.",
    html: "",
    subject: "A kiln note",
    to: [],
    cc: [],
    mailboxId: "atelier",
  },
  "account",
  null,
  1,
);
const press = { pending, header: "<delivery>", filed: false };
const overlay = { ...pending, id: "overlay", messageIdHeader: "<delivery>" };
const filed = { ...overlay, id: "filed", local: false, messageIdHeader: "delivery", threadId: "kiln" };

describe("the selected new-letter conversation", () => {
  it("starts with the pressed words, recipient list, and attachment count", () => {
    expect(landingFor({ ...press, header: null }, [])).toMatchObject({
      id: pending.id,
      storedId: null,
      message: { id: pending.id, snippet: "Keep the blue tile.", to: [], attachmentCount: 1 },
    });
  });

  it("keeps its identity when the provider header arrives before the stored conversation", () => {
    expect(landingFor(press, [overlay])).toEqual({ id: pending.id, message: pending, storedId: overlay.id });
    expect(landingFor(press, [overlay, filed])).toEqual({
      id: pending.id,
      message: filed,
      storedId: filed.id,
    });
  });

  it("leaves other recent deliveries and copies in another mailbox alone", () => {
    const unrelated = { ...filed, messageIdHeader: "different" };
    const elsewhere = { ...filed, mailboxId: "another" };
    expect(landingFor(press, [unrelated, elsewhere])?.storedId).toBeNull();
  });

  it("shows one row in Earlier between the newer and older letters during confirmation", () => {
    const newer = { ...filed, id: "newer", date: new Date(3000).toISOString() };
    const older = { ...filed, id: "older", date: new Date(1000).toISOString() };
    expect(newComposeRow([newer, overlay, older], landingFor(press, [overlay]))).toEqual([
      newer,
      pending,
      older,
    ]);
    const rows = [newer, filed, older];
    expect(newComposeRow(rows, landingFor(press, rows))).toBe(rows);
  });

  it("lets the stored letter leave the Ohbox after filing", () => {
    expect(landingFor({ ...press, filed: true }, [])).toBeNull();
  });
});
