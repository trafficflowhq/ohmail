/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { SubjectContact } from "../../src/reader/contact/SubjectContact.js";
import { TextProvider } from "../../src/text/index.js";
import en from "../../messages/screener.en.json" with { type: "json" };
import de from "../../messages/screener.de.json" with { type: "json" };

const world = vi.hoisted(() => ({
  ctx: { address: "desk@xn--bcher-kva.example", token: null, subject: "Rain", messages: [] },
  plan: { term: "Rain", matched: 1, already: false, mutations: [{}], ruleMutations: [{}] },
  status: "confirmed",
}));
const mocks = vi.hoisted(() => ({ report: vi.fn() }));
type Lines = { options: readonly { value: string }[]; onChange: (value: string) => void };

vi.mock("../../src/frame/index.js", () => ({ useReport: () => mocks.report }));
vi.mock("@ohmail/app-logic/press", () => ({ contactScreening: () => true }));
vi.mock("@ohmail/app-logic/press/subject-rule", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/press/subject-rule")>()),
  subjectRuleContext: () => world.ctx,
  planSubjectRule: () => world.plan,
}));
vi.mock("@ohmail/ui/base", () => ({
  Dialog: ({ children, confirm }: { children?: ReactNode; confirm: { onPress: () => void } }) => (
    <div>
      <button type="button" onClick={confirm.onPress}>
        go
      </button>
      {children}
    </div>
  ),
  Field: () => null,
  RadioLines: ({ options, onChange }: Lines) => (
    <div>
      {options.map((option) => (
        <button key={option.value} type="button" onClick={() => onChange(option.value)}>
          pick {option.value}
        </button>
      ))}
    </div>
  ),
  Switch: () => null,
}));

const mount = (locale: "en" | "de") => {
  render(
    <TextProvider locale={locale} messages={(locale === "de" ? de : en) as never} timeZone="UTC">
      <SubjectContact
        input={
          {
            address: world.ctx.address,
            seedId: "letter one",
            engine: { verbRead: () => ({}), mutate: async () => ({}) },
            press: { fileAndRefresh: async () => ({ status: world.status }) },
          } as never
        }
        context={world.ctx as never}
        places={[{ value: "reads", label: "News" }]}
        onClose={() => {}}
        nobody={false}
      />
    </TextProvider>,
  );
};

const confirmRule = async () => {
  mocks.report.mockClear();
  fireEvent.click(screen.getByText("pick reads"));
  await act(async () => {
    fireEvent.click(screen.getByText("go"));
  });
};
afterEach(cleanup);

it("names the sender when a subject rule is confirmed, in English", async () => {
  mount("en");
  await confirmRule();
  expect(mocks.report).toHaveBeenCalledWith(
    "Mail from desk@bücher.example with “Rain” in the subject now files to News.",
  );
});

it("names the sender when a subject rule is confirmed, in German", async () => {
  mount("de");
  await confirmRule();
  expect(mocks.report).toHaveBeenCalledWith(
    "Mails von desk@bücher.example mit „Rain“ im Betreff kommen jetzt in News.",
  );
});

it("says nothing moved when the answer is rolled back", async () => {
  world.status = "rolled_back";
  mount("en");
  await confirmRule();
  expect(mocks.report).toHaveBeenCalledWith("Nothing moved. Try creating the rule again.");
});
