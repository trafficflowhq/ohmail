/**
 * THE SIGN-IN: what a person types to connect a calendar. Every value lives in an uncontrolled field, is read by ref
 * at the press, handed once to the port and cleared at once, on the press and when the step goes. It is never kept
 * in React's state, the stage's words, a stored key, a report, a notice or the console. Only the server and the user
 * name come back after a refusal, so a retry asks for the password alone: into the fields when the port refuses, and
 * from the stage's memory when Try again follows a refusal found while reading. The password and a subscription's
 * address never come back.
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Blank, Button, Dot, Page, Sentence } from "@ohmail/ui/base";
import {
  type CalendarSetupPort,
  type ConnectAnswer,
  type TypedConnectAsk,
  type SteppedWay,
} from "@ohmail/app-logic/calendar/setup";
import { useText } from "../text/index.js";
import { useSavedAppleSignIn } from "./SavedAppleSignIn.js";
import { setupFaultKeyOf } from "./setup-fault.js";

/** The blanks each way asks for, in the order the sentence says them. */
const BLANKS = {
  icloud: ["user", "password"],
  caldav: ["server", "user", "password"],
  ics: ["address"],
} as const satisfies Record<SteppedWay, readonly string[]>;
type BlankName = (typeof BLANKS)[SteppedWay][number];

/** The blanks that may come back after a refusal; a password and a subscription's address never do. */
const KEPT = ["server", "user"] as const satisfies readonly BlankName[];

/** What a sign-in that was taken leaves for its retry, held in memory while the setup stands and nowhere else. */
export interface KeptSignIn {
  readonly way: SteppedWay;
  readonly connectionId: string;
  readonly server?: string;
  readonly user?: string;
}

/** iCloud's user is an Apple Account's address; another server's user is whatever that server calls one. */
function kindOf(
  way: SteppedWay,
  name: BlankName,
): { type: "text" | "email" | "password"; mode: "email" | "url" | "text" } {
  if (name === "password") return { type: "password", mode: "text" };
  if (name === "user")
    return way === "icloud" ? { type: "email", mode: "email" } : { type: "text", mode: "text" };
  return { type: "text", mode: "url" };
}

/** The ask from what the fields hold; null where a field is empty. Only a password keeps its spaces. */
function askOf(
  way: SteppedWay,
  connectionId: string,
  read: (name: BlankName) => string,
): TypedConnectAsk | null {
  const v = (name: BlankName) => (name === "password" ? read(name) : read(name).trim());
  if (BLANKS[way].some((name) => v(name) === "")) return null;
  if (way === "icloud") return { way, connectionId, user: v("user"), password: v("password") };
  if (way === "caldav")
    return { way, connectionId, server: v("server"), user: v("user"), password: v("password") };
  return { way, connectionId, address: v("address") };
}

type Said = { readonly key: string } | null;

/** The server and user name an ask carries: what may come back after a refusal. */
const keptOf = (ask: TypedConnectAsk) => ({
  server: "server" in ask ? ask.server : undefined,
  user: "user" in ask ? ask.user : undefined,
});

/** Nothing was sent: what was typed stays, but for a password, and the first empty blank takes the focus. */
function holdTyped(blanks: readonly (HTMLInputElement | null | undefined)[]): void {
  const empty = blanks.find((el) => el && (el.type === "password" ? el.value : el.value.trim()) === "");
  for (const el of blanks) if (el && el.type === "password") el.value = "";
  empty?.focus();
}

/** The sentence's parts. What follows a blank without a space keeps its line: no line begins with a comma. */
function partsOf(
  way: SteppedWay,
  server: string | null | undefined,
  blank: (name: BlankName) => ReactNode,
): Record<string, (after: ReactNode) => ReactNode> {
  return Object.fromEntries(
    BLANKS[way].map((name: BlankName) => [
      name,
      (after: ReactNode) => (
        <span key={name} className="oh-nowrap">
          {name === "server" && server ? server : blank(name)}
          {after}
        </span>
      ),
    ]),
  );
}

export interface SignInStepProps {
  readonly way: SteppedWay;
  /** The connection a new sign-in is for; null: a new connection. */
  readonly again: string | null;
  readonly server?: string | null;
  readonly port: CalendarSetupPort;
  readonly back: ReactNode;
  readonly trail: ReactNode;
  /** The ask was taken: the reading of this connection follows. */
  readonly taken: (connectionId: string) => void;
  /** The server and user name of the last sign-in taken, put back for a retry of that connection. */
  readonly kept?: RefObject<KeptSignIn | null>;
}

export function SignInStep({ way, again, server, port, back, trail, taken, kept }: SignInStepProps) {
  const t = useText("calsetup");
  const fields = useRef<Partial<Record<BlankName, HTMLInputElement | null>>>({});
  /* Every field this step drew. A field's ref is let go and taken again whenever the step draws again, so emptying
     follows the step's own life, never the ref's: a field is emptied at the press and when the step goes. */
  const drawn = useRef(new Set<HTMLInputElement>());
  const asking = useRef(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said>(null);
  const door = again === null ? port.connect : port.signInAgain;
  const clear = () => {
    for (const el of drawn.current) el.value = "";
  };
  const saved = useSavedAppleSignIn(port, way === "icloud" && again === null, taken, busy, () => {
    clear();
    setSaid(null);
  });
  const putBack = (from: Partial<Record<BlankName, string>>) => {
    for (const name of KEPT) {
      const el = fields.current[name];
      const value = from[name];
      if (el && value) el.value = value;
    }
  };
  const last = kept?.current ?? null;
  const keptHere = last && last.way === way && (again === null || again === last.connectionId) ? last : null;
  useEffect(() => {
    const all = drawn.current;
    return () => {
      for (const el of all) el.value = "";
      all.clear();
    };
  }, []);

  const send = async (ask: TypedConnectAsk, connect: () => Promise<ConnectAnswer>) => {
    if (asking.current) return;
    const { connectionId } = ask;
    const named = keptOf(ask);
    clear();
    asking.current = true;
    setBusy(true);
    setSaid(null);
    let answer: ConnectAnswer | null = null;
    try {
      answer = await connect();
    } catch {
      answer = null;
    }
    asking.current = false;
    setBusy(false);
    if (answer?.kind === "taken" && kept) kept.current = { way, connectionId, ...named };
    else putBack(named);
    if (answer === null) setSaid({ key: "signin.notSent" });
    else if (answer.kind === "refused") setSaid({ key: setupFaultKeyOf(answer.fault, way) });
    else if (answer.kind === "step_up") setSaid({ key: "signin.factorExpired" });
    else taken(connectionId);
  };

  const press = () => {
    if (asking.current || saved.busy || door === "none") return;
    const connectionId = again ?? crypto.randomUUID();
    const ask = askOf(way, connectionId, (name) =>
      name === "server" && server ? server : (fields.current[name]?.value ?? ""),
    );
    saved.dismiss();
    if (ask === null) {
      holdTyped(BLANKS[way].map((name) => fields.current[name]));
      setSaid({ key: "signin.empty" });
      return;
    }
    void send(ask, () => door(ask));
  };

  const blank = (name: BlankName) => (
    <Blank
      key={name}
      label={t(`blank.${way}.${name}`)}
      placeholder={t(`blank.${way}.${name}Hint`)}
      type={kindOf(way, name).type}
      inputMode={kindOf(way, name).mode}
      autoComplete={name === "password" ? "new-password" : "off"}
      size={name === "password" ? 10 : 16}
      onEnter={() => void press()}
      ref={(el) => {
        fields.current[name] = el;
        if (el === null) return;
        // A field's first draw takes what an earlier sign-in kept; what is typed afterwards is the person's.
        if (!drawn.current.has(el) && keptHere && name !== "password" && name !== "address")
          el.value = keptHere[name] ?? "";
        drawn.current.add(el);
        el.setAttribute("autocapitalize", "off");
      }}
    />
  );
  return (
    <Page
      back={back}
      trail={trail}
      refusal={said ? [t(said.key)] : saved.refusal ? [saved.refusal] : undefined}
      material={saved.material}
      acts={
        door === "none" ? null : (
          <Button kind="ink" size="l" disabled={busy || saved.busy} onPress={() => void press()} keyHint="↵">
            {busy ? t("signin.asking") : t("signin.connect")}
          </Button>
        )
      }
    >
      <Sentence size="xl" level={1}>
        {t.rich(`signin.${way}`, partsOf(way, server, blank))}
        <Dot kind="hot" product="cal" />
      </Sentence>
    </Page>
  );
}
