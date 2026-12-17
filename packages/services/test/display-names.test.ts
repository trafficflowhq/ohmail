import { expect, it } from "vitest";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { outboundAddress } from "../src/send-service.js";
import { parseAddressList } from "../src/consent-seed.js";
import { draftRowToDTO } from "../src/dto/materialize.js";

const address = "x@example.com";
const line = `'Anna Beispiel' <${address}>`;

it("learns an unquoted contact from sent mail", () => {
  expect(parseAddressList(line)[0]?.name).toBe("Anna Beispiel");
});

it("sends clean To and Cc names while quoting a comma for transport", async () => {
  const copy = "y@example.com";
  const raw = await new MailComposer({
    to: outboundAddress({ name: "'Anna Beispiel'", address }),
    cc: outboundAddress({ name: "“Muster, Jo”", address: copy }),
    text: "Hello",
  }).compile().build();
  expect(raw.toString()).toContain(`To: Anna Beispiel <${address}>`);
  expect(raw.toString()).toContain(`Cc: "Muster, Jo" <${copy}>`);
});

it("reads a stored draft with a clean copy recipient", () => {
  const draft = {
    workflowDedupKey: null, to: [], cc: [{ name: "‘Jörg Muster’", address }], bcc: [],
    createdAt: new Date(), updatedAt: new Date(),
  } as Parameters<typeof draftRowToDTO>[0];
  expect(draftRowToDTO(draft).cc[0]?.name).toBe("Jörg Muster");
});
