/**
 * THE MODEL THIS INSTALL USES — the form, on its own, so two surfaces can ask the same
 * question: Settings → Desktop renders it, and so does the first-run flow's provider step —
 * the alternative is a second form over `/local/ai`, and two write paths to one settings file
 * is how the two disagree about which vendor a key belongs to. It takes no `door`, no pane,
 * no navigation; everything it needs comes back from the engine, and everything it says comes
 * from the `aiProvider` catalogue. NOT THIS COMPONENT'S TO DECIDE: whether the model works,
 * which models exist, where message content goes — all three come from the engine; the
 * `<NativeSelect>`s are filled from `probe.models` and nothing else, empty until a test has run.
 */

/* Hosted keys are write-only and their destinations are fixed. A custom keyless endpoint's
 * address is shown with its mail disclosure before the settings are saved. */

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button, Field, FieldStack, NativeSelect } from "@ohmail/ui/base";
import { SettingActs, SettingLine, SettingNote } from "@ohmail/ui/mail";

import { installedModelName } from "@trafficflow/core/model-name";

import { opencodeGoModelTier } from "../../../packages/core/src/ai/transports/ai-opencode-go-models.js";

import { agoStamp } from "../../webapp/app/shell/format.js";
import {
  clearAiProvider,
  LocalAiError,
  readAiStatus,
  saveAiSettings,
  verifyAiProvider,
  type AiProviderKind,
  type LocalAiSettings,
  type LocalAiStatus,
  type LocalAiWrite,
} from "./local-ai.js";

/** Provider choices, including None. */
export type AiChoice = "none" | AiProviderKind;

/** Providers that take a key of your own. */
type KeyedKind = "anthropic" | "openai" | "opencode-go";

const VENDOR: Record<AiProviderKind, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  ollama: "Ollama",
  "opencode-go": "OpenCode Go",
  "custom-local": "Custom Local Endpoint",
};

/**
 * WHERE EACH HOSTED VENDOR IS REACHED, as a literal.
 *
 * Named in the consequence line under each option so the choice states its own cost — a key of
 * yours, billed to you, and this host is what your mail's sender and subject are sent to. Neither
 * is settable anywhere in the product; they are here so the sentence can be checked against the
 * transport, not so the transport can be pointed elsewhere.
 */
const VENDOR_HOST: Record<KeyedKind, string> = {
  anthropic: "api.anthropic.com",
  openai: "api.openai.com",
  "opencode-go": "opencode.ai",
};

type Copy = ReturnType<typeof useTranslations<"aiProvider">>;

function isKeyed(choice: AiChoice): choice is KeyedKind {
  return choice === "anthropic" || choice === "openai" || choice === "opencode-go";
}

/** A Go model's picker label: free and preview tiers stay offered, and say so (goFreePreviewNote). */
function goModelLabel(id: string, t: Copy): string {
  const tier = opencodeGoModelTier(id);
  const tags = [tier.free ? t("goModelFree") : null, tier.preview ? t("goModelPreview") : null]
    .filter((tag): tag is string => tag !== null);
  return tags.length === 0 ? id : `${id} (${tags.join(", ")})`;
}

/** Go's key check passed and listed models, and the two to use are not chosen yet. */
function goAwaitsModels(status: LocalAiStatus): boolean {
  return status.provider === "opencode-go" && status.unavailableReason === "unverified"
    && status.probe?.ok === true && status.probe.models.length > 0;
}

/** An engine that predates the Go block omits it; read that as nothing stored. */
const NO_GO_SETTINGS = { classifyModel: "", draftModel: "", hasKey: false } as const;

const NO_CUSTOM_LOCAL_SETTINGS = { baseUrl: "", classifyModel: "", draftModel: "" } as const;

function settingsForProvider(settings: LocalAiSettings, provider: AiProviderKind) {
  switch (provider) {
    case "anthropic": return settings.anthropic;
    case "openai": return settings.openai;
    case "opencode-go": return settings.opencodeGo ?? NO_GO_SETTINGS;
    case "ollama": return settings.ollama;
    case "custom-local": return settings.customLocal ?? NO_CUSTOM_LOCAL_SETTINGS;
  }
}

/** The host part of the engine's stored Ollama origin, or the raw value when it will not parse. */
export function ollamaHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/**
 * Whether the stored Ollama origin is on this computer — the HYPOTHETICAL question and only that
 * one: what choosing Ollama at the address the engine holds would mean. Where content goes NOW is
 * `contentGoesTo`, which the engine states and `liveConsequence` reads.
 *
 * Kept because an option's line must describe an option that is not in force, when the member is
 * about another provider. It is the engine's own rule (`originIsThisMachine` in
 * `apps/sidecar/src/ai-provider.ts`) over the same origin table, held equal by hand because this
 * renderer takes no workspace dependency. `URL.hostname` spells IPv6 with its brackets.
 */
export function ollamaIsLocal(baseUrl: string): boolean {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === "localhost" || host === "[::1]") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * THE VERDICT BLOCK'S CONTENT, from the engine's status — one derivation, every outcome named.
 *
 * Exported and pure so each outcome is a thing a test can hold rather than JSX to be re-read by
 * eye. A verdict surface is worth having only if the verdicts differ, and there are twelve of
 * them; the arm that is easiest to lose is the one nobody reaches by hand (`key_unreadable`,
 * `internal`), which is exactly why they are pinned one by one.
 */
export function verdictOf(
  status: LocalAiStatus,
  t: Copy,
  now: number,
  /** The provider a write is in flight for, or null. Named so "Asking …" names the right vendor. */
  pending: AiChoice | null,
): { state: "ok" | "bad" | "wait" | "off"; headline: string; detail?: string; hint?: string; when?: string } {
  if (pending !== null) {
    if (pending === "opencode-go") return { state: "wait", headline: t("goVerifyingConfig") };
    const vendor = pending === "none" ? "" : VENDOR[pending];
    return { state: "wait", headline: t("testing", { vendor }) };
  }

  const p = status.provider;
  if (!p) return { state: "off", headline: t("summaryOff") };

  const vendor = VENDOR[p];
  const host = p === "custom-local" ? ollamaHost(status.settings.customLocal?.baseUrl ?? "")
    : p === "ollama" ? ollamaHost(status.settings.ollama.baseUrl) : VENDOR_HOST[p];
  const when = status.probe ? t("checked", { when: agoStamp(status.probe.at, now).rel }) : undefined;
  const stamped = when === undefined ? {} : { when };

  if (p === "opencode-go" && status.available && status.probe?.ok) {
    return {
      state: "ok",
      headline: t("goConfigVerified"),
      detail: t("goInferenceNotTested"),
      ...stamped,
    };
  }

  if (status.available && status.probe) {
    const set = settingsForProvider(status.settings, p);
    return {
      state: "ok",
      headline: t("verdictReady", { classify: set.classifyModel, draft: set.draftModel }),
      ...stamped,
    };
  }

  switch (status.unavailableReason) {
    case "key_absent":
      return p === "opencode-go"
        ? { state: "off", headline: t("verdictNoGoKey"), detail: t("verdictNoGoKeyDetail") }
        : { state: "off", headline: t("verdictNoKey"), detail: t("verdictNoKeyDetail") };
    case "key_unreadable":
      return { state: "bad", headline: t("verdictCredential") };
    case "unverified":
      if (goAwaitsModels(status)) return { state: "off", headline: t("goChooseModels"), ...stamped };
      return p === "opencode-go"
        ? { state: "off", headline: t("verdictGoUntested"), detail: t("verdictGoUntestedDetail") }
        : { state: "off", headline: t("verdictUntested"), detail: t("verdictUntestedDetail") };
    case "unreachable": {
      const reason = status.probe?.reason ?? null;
      const count = status.probe?.models.length ?? 0;
      switch (reason) {
        case "unauthorized":
          return {
            state: "bad",
            headline: t("verdictUnauthorized", { vendor }),
            detail: t("verdictUnauthorizedDetail", { vendor }),
            ...stamped,
          };
        case "timeout":
          return { state: "bad", headline: t("verdictTimeout", { vendor }), ...stamped };
        /**
         * `probe.detail` IS A COMPLETE SENTENCE, NOT A MODEL ID. The engine writes `the model
         * server is running and does not have "llama3.2"` (`ai-ollama.ts:244`,
         * `ai-openai.ts:336`); interpolating that into "the key works, but {model} is not on
         * its list" produced a mangled sentence AND told an Ollama user their key works, when
         * Ollama has no key at all. So the headline is OURS — translated, provider-neutral,
         * true of both — and the engine's sentence rides in the detail beside the pointer
         * that repairs it: the engine's words for what happened, ours for what to do next.
         */
        /**
         * ── AN EMPTY LIST IS A DIFFERENT SITUATION, AND THE SHARED SENTENCE LIED ABOUT IT.
         * Reported from a fresh Ollama install, exactly when the list is empty: "The model
         * you chose cannot be used. the model server is running and does not have 'llama3.2'.
         * Pick one of the 0 models below." Three untruths — nobody CHOSE the shipped default,
         * the engine names one missing model when every model is missing, and the pointer
         * aims at an empty select. So a zero-length list gets its own arm and the engine's
         * sentence is DROPPED: here the engine has no true words for what happened. On Ollama
         * the repair is a command, so the command is the detail; a keyed vendor has no
         */

        /*
         * command, and the honest line is that it listed nothing. `off` rather than `bad`
         * (`verdictNoKey`'s precedent): nothing is broken, a step has not been taken yet.
         */
        case "model_absent":
          if (count === 0) {
            if (p === "opencode-go") {
              return { state: "bad", headline: t("verdictGoNoModels"), ...stamped };
            }
            return p === "ollama"
              ? {
                state: "off",
                headline: t("verdictNoModelsOllama"),
                detail: t("verdictNoModelsOllamaPull"),
                ...stamped,
              }
              : {
                state: "bad",
                /* THE ENGINE'S SENTENCE IS DROPPED ON THIS HALF TOO. It read `status.probe.detail`
                   here until a review round pointed out that the arm was stating a rule its other
                   half broke: that detail names ONE model as the thing that is missing, which
                   under a headline that has just said the vendor listed NOTHING is the same
                   untruth this arm exists to remove, reproduced for a keyed vendor. The headline
                   is the whole of what is true here, and there is no command to add. */
                headline: t("verdictNoModelsListed", { vendor }),
                ...stamped,
              };
          }
          return {
            state: "bad",
            headline: t("verdictModelAbsent"),
            /* TWO BLOCKS, NEVER ONE JOINED STRING. Three review rounds were spent narrowing a
               guess about whether the engine's sentence ends itself, and the guess cannot be
               made: a model identifier may legally end in `.` (`ai-provider.ts:242`), so
               `does not have "foo."` is a stop belonging to a NAME while
               `the server said "no such model."` is a stop belonging to a SENTENCE. The verdict
               renders them as separate lines instead, which needs no separator at all. */
            ...(status.probe?.detail ? { detail: status.probe.detail } : {}),
            hint: p === "custom-local" ? t("customModelChoose") : t("verdictModelAbsentDetail", { count }),
            ...stamped,
          };
        case "bad_response":
          return { state: "bad", headline: t("verdictBadResponse", { vendor }), ...stamped };
        case "request_rejected":
          return p === "opencode-go"
            ? { state: "bad", headline: t("verdictRequestRejected"), ...stamped }
            : { state: "bad", headline: t("verdictBadResponse", { vendor }), ...stamped };
        case "credential":
          return { state: "bad", headline: t("verdictCredential"), ...stamped };
        case "internal":
          return { state: "bad", headline: t("verdictInternal"), ...stamped };
        default:
          return {
            state: "bad",
            headline:
              p === "ollama"
                ? t("verdictUnreachableOllama", { host })
                : t("verdictUnreachable", { host }),
            ...stamped,
          };
      }
    }
    default:
      return { state: "off", headline: t("summaryOff") };
  }
}

/** The one word the summary row carries on the right. */
export function summaryWord(status: LocalAiStatus, t: Copy): string {
  if (!status.provider) return t("summaryOff");
  if (status.provider === "opencode-go" && status.available && status.probe?.ok) return t("summaryGoVerified");
  if (status.available) return t("summaryOn");
  if (status.unavailableReason === "key_absent") return t("summaryKey");
  if (goAwaitsModels(status)) return t("summaryGoChoose");
  if (status.unavailableReason === "unverified") return t("summaryUntested");
  return t("summaryDown");
}

/**
 * WHERE CONTENT GOES NOW, in the engine's own answer — or nothing at all when it did not give one.
 *
 * Reads `contentGoesTo` and nothing else, so the summary row states a destination only where the
 * engine states one. An absent member is the answer for a model server that is not this machine:
 * there is no sentence to put here on the engine's authority, and this returns `null` so the row
 * renders none rather than falling through to a default that would say "nothing is sent anywhere".
 * The option's own line below still names the host, which is this window's claim about an address
 * it holds — a different claim from the engine's, and it does not pretend otherwise.
 */
export function liveConsequence(status: LocalAiStatus, t: Copy): string | null {
  switch (status.contentGoesTo) {
    case "anthropic":
      return t("choiceAnthropicWhy");
    case "openai":
      return t("choiceOpenaiWhy");
    case "opencode-go":
      return t("choiceOpenCodeGoWhy");
    case "another_machine":
      return customLocalConsequence(status.settings.customLocal?.baseUrl ?? "", t);
    case "this_machine":
      if (status.provider === "custom-local") {
        return t("choiceCustomLocalWhy", { host: ollamaHost(status.settings.customLocal?.baseUrl ?? "") });
      }
      return t("choiceOllamaWhy", { host: ollamaHost(status.settings.ollama.baseUrl) });
    case null:
      return t("choiceNoneWhy");
    default:
      return null;
  }
}

/**
 * What choosing OLLAMA would mean, in one line, naming the address the engine is holding.
 *
 * The only option whose line is derived rather than a fixed sentence, because it is the only one
 * whose destination is a stored value; the other three say the same thing whatever the state is.
 * It answers about the option and not about what is in force, so it reads the origin and never
 * `contentGoesTo` — which is about whichever provider is chosen, quite possibly another one.
 */
function ollamaConsequence(status: LocalAiStatus, t: Copy): string {
  const base = status.settings.ollama.baseUrl;
  const host = ollamaHost(base);
  return ollamaIsLocal(base) ? t("choiceOllamaWhy", { host }) : t("choiceOllamaWhyElsewhere", { host });
}

function customLocalConsequence(base: string, t: Copy): string {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return t("customBaseUrlHint");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return t("customBaseUrlHint");
  const host = url.host;
  if (ollamaIsLocal(base)) return t("choiceCustomLocalWhy", { host });
  return url.protocol === "http:"
    ? t("choiceCustomLocalWhyElsewhereHttp", { host })
    : t("choiceCustomLocalWhyElsewhere", { host });
}

/**
 * A MODEL WRITE, SPELLED OUT PER VENDOR rather than composed with a computed key.
 *
 * Three near-identical branches instead of `{ [kind]: models }`, because the shape of the write is
 * the one place a vendor's models can be saved into another vendor's block, and a computed key is
 * exactly the construction that lets the compiler stop caring which. It is also what keeps the
 * anti-exfiltration invariant structural: neither hosted branch has anywhere to put a `baseUrl`,
 * and the Ollama branch omits it, so the engine keeps the origin it holds.
 */
function modelWrite(kind: Exclude<AiProviderKind, "custom-local">, classifyModel: string, draftModel: string): LocalAiWrite {
  const models = { classifyModel, draftModel };
  if (kind === "anthropic") return { provider: kind, anthropic: models };
  if (kind === "openai") return { provider: kind, openai: models };
  if (kind === "opencode-go") return { provider: kind, opencodeGo: models };
  return { provider: kind, ollama: models };
}

/** A key write, for the vendor whose field was on screen when it was typed. Same argument. */
function keyWrite(kind: KeyedKind, apiKey: string): LocalAiWrite {
  if (kind === "anthropic") return { provider: kind, anthropic: { apiKey } };
  if (kind === "openai") return { provider: kind, openai: { apiKey } };
  return { provider: kind, opencodeGo: { apiKey } };
}

export interface AiProviderFormProps {
  /**
   * Published upward on every landing, so a host that cares — the Screener's own suggest control,
   * the first-run flow's next step — learns about a key that was just saved without a relaunch.
   */
  onStatus?: (status: LocalAiStatus | null) => void;
}

export function AiProviderForm({ onStatus }: AiProviderFormProps) {
  const t = useTranslations("aiProvider");
  const [status, setStatus] = useState<LocalAiStatus | null>(null);
  /** Has the first read finished? Distinct from "there is nothing configured", which is a state. */
  const [read, setRead] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState<null | "choice" | "test" | "save" | "clear">(null);
  /** Which provider the in-flight write is about, so the wait line names the right vendor. */
  const [pending, setPending] = useState<AiChoice | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [classify, setClassify] = useState("");
  const [draft, setDraft] = useState("");
  const [saved, setSaved] = useState(false);
  const [editingCustom, setEditingCustom] = useState(false);
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customModel, setCustomModel] = useState("");

  /**
   * THE HOST'S ECHO THROUGH A REF, so the load effect below keeps its once-per-mount `[]`
   * deps. `land` closes over `onStatus`, and with `land` in the deps a host that passes an
   * inline arrow gives a new function every render — a new `land`, a re-run, a `setStatus`,
   * another render: a read loop against the engine for as long as the form is open. The pane
   * that used to hold this form got away with it because its one host passes a `useState`
   * setter, which is stable; the first-run flow has no reason to know that rule.
   * `AwayResponderRow` holds its echo the same way, for the same reason.
   */
  const echo = useRef(onStatus);
  echo.current = onStatus;

  const land = useCallback((next: LocalAiStatus | null) => {
    setStatus(next);
    // Cleared on every landing, success or not: a field still holding a key after a save is a
    // secret sitting in the window's memory for as long as the form is open.
    setApiKey("");
    setEditingCustom(false);
    setCustomBaseUrl(next?.settings.customLocal?.baseUrl ?? "");
    setCustomModel(next?.settings.customLocal?.classifyModel ?? "");
    if (next?.provider) {
      const settings = settingsForProvider(next.settings, next.provider);
      setClassify(settings.classifyModel);
      setDraft(settings.draftModel);
    }
    echo.current?.(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await readAiStatus();
        if (!cancelled) land(next);
      } catch (err) {
        if (!cancelled) setProblem(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setRead(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [land]);

  if (!read) {
    return <SettingLine label={t("summaryLabel")} description={t("offDescription")} value="…" valueStatus />;
  }

  /* NOTHING AT ALL ON A DOOR THAT SERVES NO LOCAL MODEL. `readAiStatus` answers null for a 404,
     which is a state and not a fault: an install pointed at a hosted account has no settings of
     its own to show. Both hosts of this form mount it on the standalone door only, so this is a
     structural guard rather than a rendered state — the same choice `DesktopAutoSuggest` makes,
     and for its reason: a form over a route that does not exist is a control that cannot control. */
  if (!status) {
    return problem ? <SettingNote warn>{problem}</SettingNote> : null;
  }

  const selected: AiChoice = status.provider ?? "none";
  const choice: AiChoice = editingCustom ? "custom-local" : selected;
  const keyed = isKeyed(choice);
  const hasKey = keyed && (choice === "opencode-go"
    ? status.settings.opencodeGo?.hasKey === true
    : status.settings[choice].hasKey);
  /**
   * THE ENDPOINT'S LIST IS THE ENDPOINT'S LIST, WHETHER OR NOT THE VERIFICATION PASSED. This
   * was `probe.ok ? probe.models : []`, which reads as caution and is a dead end: the one
   * failure that carries a NON-EMPTY list is exactly the one the list repairs —
   * `model_absent` means the endpoint answered, listed what it has, and did not have the
   * model in the settings (`ai-ollama.ts:239-246`, `ai-openai.ts` alike). Discarding it hid
   * both selectors at the only moment they were needed: an Ollama install holding
   * `mistral:latest` while the settings asked for `llama3.2` could not be fixed from the
   * pane. Every other failure returns an empty list anyway, so reading it unconditionally
   */

  /*
   * can only ever ADD the list where the endpoint really sent one.
   */
  const models = status.probe?.models ?? [];
  /* WHICH LISTED NAME EACH STORED MODEL IS — the ENGINE's matcher, imported, never a second copy.
     `models.includes(classify)` asked for an EXACT name while the engine matches `llama3.2`
     against `llama3.2:latest`, so a configuration it had just accepted rendered "Choose a model"
     with Save disabled. `null` is genuinely absent, which is what that dead end should mean. */
  const classifyOn = installedModelName(models, classify);
  const draftOn = installedModelName(models, draft);
  const listed = models.length > 0 && choice !== "none" && choice !== "custom-local";
  const stored = choice === "none" ? null : settingsForProvider(status.settings, choice);
  const dirty =
    stored !== null && (classify !== stored.classifyModel || draft !== stored.draftModel);
  const working = busy !== null;

  const run = async (
    what: NonNullable<typeof busy>,
    about: AiChoice,
    fn: () => Promise<LocalAiStatus>,
  ): Promise<void> => {
    if (busy) return;
    setBusy(what);
    setPending(about);
    setProblem(null);
    setSaved(false);
    try {
      land(await fn());
    } catch (err) {
      if (about === "custom-local" && err instanceof LocalAiError && err.code === "invalid_ai_endpoint_url") {
        setProblem(t("customBaseUrlError"));
      } else if (about === "custom-local" && err instanceof LocalAiError && err.code === "invalid_ai_endpoint_model") {
        setProblem(t("customModelError"));
      } else {
        setProblem(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(null);
      setPending(null);
    }
  };

  const providerChoices = {
    none: { label: t("choiceNone"), note: t("choiceNoneWhy") },
    anthropic: { label: t("choiceAnthropic"), note: t("choiceAnthropicWhy") },
    openai: { label: t("choiceOpenai"), note: t("choiceOpenaiWhy") },
    "opencode-go": { label: t("choiceOpenCodeGo"), note: t("choiceOpenCodeGoWhy") },
    ollama: { label: t("choiceOllama"), note: ollamaConsequence(status, t) },
    "custom-local": { label: t("choiceCustomLocal"), note: undefined },
  };
  const customSettings = status.settings.customLocal ?? NO_CUSTOM_LOCAL_SETTINGS;
  const hasCustomEndpoint = Boolean(customSettings.baseUrl);
  const customDirty = choice === "custom-local" && (
    customBaseUrl.trim() !== customSettings.baseUrl
    || customModel.trim() !== customSettings.classifyModel
    || customModel.trim() !== customSettings.draftModel
  );
  const verdict = verdictOf(status, t, Date.now(), pending);
  /* `null` where the engine stated no destination. The row then carries no sentence at all. */
  const destination = status.provider ? liveConsequence(status, t) : t("offDescription");

  return (
    <>
      {/* THE SUMMARY ROW SAYS WHERE CONTENT GOES ONLY WHERE THE ENGINE SAYS IT. With no provider
          it is the resting sentence; with one it is the engine's answer, and where the engine
          gave none there is NO description — `SettingLine` then emits no sentence node and no
          `aria-describedby`, so a screen reader is not promised a description either. */}
      <SettingLine
        label={t("summaryLabel")}
        {...(destination === null ? {} : { description: destination })}
        value={summaryWord(status, t)}
        valueStatus
      />

      <SettingLine
        htmlFor="ai-provider"
        label={t("providerLabel")}
        description={providerChoices[choice].note}
        narrow="under"
      >
        <NativeSelect
          id="ai-provider"
          value={choice}
          disabled={working}
          onChange={(event) => {
            const next = event.currentTarget.value as AiChoice;
            if (next === choice) return;
            if (next === "custom-local") {
              // Show what will be sent and where before a saved endpoint can become active.
              setProblem(null);
              setSaved(false);
              setApiKey("");
              setCustomBaseUrl(status.settings.customLocal?.baseUrl ?? "");
              setCustomModel(status.settings.customLocal?.classifyModel ?? "");
              setEditingCustom(true);
              return;
            }
            setEditingCustom(false);
            if (next !== selected) {
              void run("choice", next, () => saveAiSettings({ provider: next === "none" ? null : next }));
            }
          }}
        >
          {Object.entries(providerChoices).map(([id, { label }]) => (
            <option key={id} value={id}>{label}</option>
          ))}
        </NativeSelect>
      </SettingLine>

      {keyed ? (
        status.canStoreKey ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const typed = apiKey.trim();
              if (!typed && !hasKey) return;
              /* Typed ⇒ seal it and verify what was just sealed. Empty with one stored ⇒ verify
                 the stored one. Both come back as a status about the configuration NOW in force,
                 because the engine discards the previous verification on every write. */
              void run("test", choice, () =>
                typed ? saveAiSettings(keyWrite(choice, typed)) : verifyAiProvider(),
              );
            }}
          >
            <FieldStack>
              <Field
                id="ai-key"
                label={hasKey ? t("keyStoredLabel") : t("keyLabel")}
                hint={t("keyHint", { vendor: VENDOR[choice] })}
                type="password"
                placeholder={hasKey ? t("keyStoredPlaceholder") : t("keyPlaceholder")}
                value={apiKey}
                onChange={setApiKey}
                disabled={working}
              />
              <SettingActs>
                <Button kind="two" type="submit" disabled={working || (!apiKey.trim() && !hasKey)}>
                  {choice === "opencode-go"
                    ? apiKey.trim() ? t("goSaveKey") : t("goVerifyStoredKey")
                    : apiKey.trim() || !hasKey ? t("testKey") : t("testStoredKey")}
                </Button>
              </SettingActs>
            </FieldStack>
          </form>
        ) : (
          <p className="oh-text">
            {choice === "opencode-go" ? t("goKeyCannotStore") : t("keyCannotStore")}
          </p>
        )
      ) : null}

      {choice === "ollama" ? (
        <SettingActs>
          <Button kind="two" disabled={working} onPress={() => void run("test", choice, verifyAiProvider)}>
            {t("testServer")}
          </Button>
        </SettingActs>
      ) : null}

      {choice === "custom-local" ? (
        <form onSubmit={(event) => {
          event.preventDefault();
          const baseUrl = customBaseUrl.trim();
          const model = customModel.trim();
          if (!baseUrl || !model) return;
          void run("save", choice, () => saveAiSettings({
            provider: "custom-local",
            customLocal: { baseUrl, classifyModel: model, draftModel: model },
          }));
        }}>
          <FieldStack>
            <Field
              label={t("customBaseUrlLabel")}
              hint={customLocalConsequence(customBaseUrl, t)}
              type="url"
              value={customBaseUrl}
              onChange={setCustomBaseUrl}
              disabled={working}
            />
            <Field
              label={t("customModelLabel")}
              placeholder={t("customModelPlaceholder")}
              list="ai-custom-models"
              value={customModel}
              onChange={setCustomModel}
              disabled={working}
            />
            <datalist id="ai-custom-models">
              {selected === "custom-local" && customBaseUrl.trim() === status.settings.customLocal?.baseUrl
                ? models.map((model) => <option key={model} value={model} />) : null}
            </datalist>
            <SettingActs>
              <Button kind="two" type="submit" disabled={working || !customBaseUrl.trim() || !customModel.trim()}>
                {t("customSaveAndTest")}
              </Button>
            </SettingActs>
          </FieldStack>
        </form>
      ) : null}

      {/* THE ANSWER TO A PRESS, UNDER THE PRESS THAT ASKED FOR IT. The old pane rendered its
          verdict near the top while the buttons sat at the bottom behind the provider's fields, so
          pressing "Test connection" changed one line above the fold and the control read as dead.
          The live region reports the result without moving focus. */}
      {choice !== "none" && (pending !== null || (!editingCustom && !customDirty)) ? (
        <div id="ai-verdict" role="status" aria-live="polite" aria-busy={verdict.state === "wait" || undefined}>
          <SettingNote warn={verdict.state === "bad"} afterAction={choice === "custom-local"} silent>
            {[verdict.headline, verdict.detail, verdict.hint].filter(Boolean).join(" ")}
          </SettingNote>
        </div>
      ) : null}
      {problem ? <SettingNote warn afterAction={choice === "custom-local"}>{problem}</SettingNote> : null}

      {/* THE MODEL LIST IS THE ENDPOINT'S OWN, and there is no other source for it. Empty until a
          test has run, which is honest — nothing has asked it yet — and a name that is not on the
          list cannot be chosen, so a saved model is always one the endpoint said it has. */}
      {listed ? (
        <>
          <SettingLine htmlFor="ai-classify" label={t("modelClassify")} description={t("modelClassifyHint")} narrow="under">
            <NativeSelect
              id="ai-classify"
              value={classifyOn ?? ""}
              onChange={(e) => {
                setClassify(e.target.value);
                setSaved(false);
              }}
              disabled={working}
            >
              <option value="" disabled>
                {t("modelChoose")}
              </option>
              {models.map((m) => (
                <option key={m} value={m}>
                  {choice === "opencode-go" ? goModelLabel(m, t) : m}
                </option>
              ))}
            </NativeSelect>
          </SettingLine>
          <SettingLine htmlFor="ai-draft" label={t("modelDraft")} description={t("modelDraftHint")} narrow="under">
            <NativeSelect
              id="ai-draft"
              value={draftOn ?? ""}
              onChange={(e) => {
                setDraft(e.target.value);
                setSaved(false);
              }}
              disabled={working}
            >
              <option value="" disabled>
                {t("modelChoose")}
              </option>
              {models.map((m) => (
                <option key={m} value={m}>
                  {choice === "opencode-go" ? goModelLabel(m, t) : m}
                </option>
              ))}
            </NativeSelect>
          </SettingLine>
          <SettingActs>
            <Button
              kind="two"
              disabled={working || !dirty || classifyOn === null || draftOn === null}
              onPress={() =>
                void run("save", choice, async () => {
                  const next = await saveAiSettings(
                    modelWrite(choice, classify, draft),
                  );
                  setSaved(true);
                  return next;
                })
              }
            >
              {t("save")}
            </Button>
            {saved ? (
              <span className="oh-text" role="status">
                {t("saved")}
              </span>
            ) : null}
          </SettingActs>
        </>
      ) : choice !== "none" && choice !== "custom-local" && status.probe === null ? (
        /* "Test first — the list comes from Ollama" is true ONLY while nothing has asked it. After
           a probe that came back with no models it is the fourth dead end in the same block: the
           person has just tested, and is told to test. Once a probe has run the verdict above is
           the answer — it names what happened and what to do — so nothing stands here. */
        <SettingNote>{t("modelsWait", { vendor: VENDOR[choice] })}</SettingNote>
      ) : null}

      {/* OFFERED WHENEVER ANYTHING IS STORED — a provider, or EITHER vendor's key. A key outlives
          the choice that saved it: selecting None clears the provider and keeps the sealed
          envelope, which is deliberate (switching away is not an instruction to forget a
          credential). That makes this row the only path to the deletion, so it names both keys —
          while it named Anthropic's alone, a stored OpenAI key with no provider selected had no
          way to be removed at all. It is also what restores a non-default Ollama origin. */}
      {status.provider || status.settings.anthropic.hasKey || status.settings.openai.hasKey
        || status.settings.opencodeGo?.hasKey || hasCustomEndpoint ? (
        <SettingLine
          label={t("remove")}
          description={hasCustomEndpoint ? t("customForgetWhy") : t("removeWhy")}
        >
          <Button
            kind="quiet"
            disabled={working}
            onPress={() => void run("clear", "none", clearAiProvider)}
          >
            {t("forget")}
          </Button>
        </SettingLine>
      ) : null}

      {/* WRITTEN FOR THIS FORM AND NOT BORROWED FROM THE PANE AROUND IT, because the two are not
          the same claim. Both secrets are typed into this window — the sentence that said the
          mailbox password was not has been narrowed, and this comment with it. What differs is
          where each one GOES: the mailbox password only ever reaches the mail engine on this
          computer, and an API key reaches a third party, which is what the sentence below is
          about. */}
      {choice === "opencode-go" ? <SettingNote>{t("goPrivacyBilling")}</SettingNote> : null}
      {choice === "opencode-go" ? <SettingNote>{t("goFreePreviewNote")}</SettingNote> : null}
      <SettingNote>{t("note")}</SettingNote>
    </>
  );
}
