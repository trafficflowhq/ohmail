import { parseMailto } from "@trafficflow/core/mailto";
import { describe, expect, it } from "vitest";
import { composePlan, EMPTY_COMPOSE, parseRecipients } from "../../src/writing/compose.js";
import {
  gatedInvalid,
  joinRecipients,
  pastedRecipients,
  splitRecipients,
} from "../../src/writing/recipient-lines.js";

const fields = (to: string) => ({ ...EMPTY_COMPOSE, to, body: "Here are the sketches." });

describe("quoted recipients", () => {
  const quoted = '"Lume, Tavi" <tavi@post.example>';

  it("keeps the whole quoted name in the tail, chip and envelope", () => {
    expect(splitRecipients('"Lume, ')).toEqual({ chips: [], tail: '"Lume, ' });
    const raw = joinRecipients([quoted], "");
    expect(splitRecipients(raw)).toEqual({ chips: [quoted], tail: "" });
    expect(composePlan(fields(raw), "mailbox").mutation.to).toEqual([
      { name: "Lume, Tavi", address: "tavi@post.example" },
    ]);
  });

  it("withholds a quoted tail only during editing and refuses the whole send", () => {
    const tail = '"Lume, Tavi <tavi@post.example>';
    const raw = "nope, min@post.example; " + tail;
    const plan = composePlan(fields(raw), "mailbox");
    expect(gatedInvalid(raw, true, ["nope", tail])).toEqual(["nope"]);
    expect(gatedInvalid(raw, false, ["nope", tail])).toEqual(["nope", tail]);
    expect(plan.invalid).toEqual(["nope", tail]);
    expect(composePlan(fields("min@post.example; " + tail), "mailbox").mutation.to).toEqual([]);
  });

  it.each(["Tavi <bad,part;here@post.example>", "Tavi <bad, Neri <neri@post.example>"])(
    "refuses a separator inside broken angle brackets as one bad address",
    (broken) => {
      expect(parseRecipients(broken)).toEqual({ addresses: [], invalid: [broken] });
    },
  );
});

it.each([
  "Lume <",
  '"Lume',
  'Lu"me <tavi@lume.example>',
  "Lume <tavi@lume.example",
  "Lu>me <tavi@lume.example>",
])("isolates a malformed recipient before separate addresses", (broken) => {
  const rest = ["neri@lume.example", "Miro <miro@lume.example>"];
  const raw = [broken, ...rest].join(", ");
  expect(pastedRecipients(raw)).toEqual({ chips: [broken, ...rest], tail: "" });
  expect(parseRecipients(raw).invalid).toEqual([broken]);
  expect(composePlan(fields(raw), "mailbox").mutation.to).toEqual([]);
});

it("keeps quoted names in the path and query of a mail link", () => {
  const name = '"Lume, Tavi; North" <tavi@lume.example>';
  const encoded = encodeURIComponent(name);
  const next = "neri@lume.example";
  const draft = parseMailto(`mailto:${encoded},${next}?cc=${encoded}%3B${next}`);
  expect(draft?.to).toEqual([name, next]);
  expect(draft?.cc).toEqual([name, next]);
});

it("does not take the next quoted name as the end of a stray quote", () => {
  const broken = 'Lu"me <tavi@lume.example>';
  const next = '"Miro, Neri" <neri@lume.example>';
  const raw = `${broken}, ${next}`;
  expect(pastedRecipients(raw).chips).toEqual([broken, next]);
  expect(parseRecipients(raw).invalid).toEqual([broken]);
  expect(composePlan(fields(raw), "mailbox").mutation.to).toEqual([]);
});
