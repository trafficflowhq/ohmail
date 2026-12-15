import { expect, it } from "vitest";
import { outboundHeaders } from "../../../core/test/outbound-headers.js";
import { formatRecipientChips } from "../../src/writing/compose-from.js";
import { parseRecipients } from "../../src/writing/compose.js";

it("builds quoted To and encoded Cc headers from reopened recipients", async () => {
  const first = { name: "Lume, Tavi", address: "tavi@lume.example" };
  const second = { name: 'Miro "Mim", Neri', address: "neri@lume.example" };
  const third = { name: "Lumé, Vani", address: "vani@lume.example" };
  const reopen = (...people: (typeof first)[]) =>
    parseRecipients(formatRecipientChips(people)).addresses.map(({ name, address }) =>
      name ? { name, address } : address,
    );
  const headers = await outboundHeaders({
    from: "sela@lume.example",
    to: reopen(first, second),
    cc: reopen(third),
    subject: "Sketches",
    text: "Here are the sketches.",
  });
  expect(headers).toContain(
    String.raw`To: "Lume, Tavi" <${first.address}>, "Miro \"Mim\", Neri" <${second.address}>`,
  );
  const encoded = encodeURIComponent(third.name).replace(/%20/g, "_").replace(/%/g, "=");
  expect(headers).toContain(`Cc: =?UTF-8?Q?${encoded}?= <${third.address}>`);
});
