import {
  CLASSIFY_RESULT_SCHEMA, DRAFT_RESULT_SCHEMA, ModelDeclinedError,
  SCREENING_PREFIX, SCREENING_RESULT_SCHEMA, TAXONOMY_PREFIX,
  classifyUserPayload, coerceClassifierResult, coerceDraftResult, coerceScreeningResult,
  draftSystemPrompt, draftUserPayload, type AiCallOptions,
} from "../../mail.js";
import {
  failureOf, fetchWithDeadline, usageMeter, type AiTransport, type ProbeOutcome, type TransportUsage,
} from "./ai-transport.js";
import { isRecord, responseFormat, validateFinalResult, type StrictObjectSchema } from "./chat-response.js";

export const DEFAULT_CUSTOM_LOCAL = { baseUrl: "", classifyModel: "", draftModel: "" } as const;

interface CustomLocalTransportOptions {
  baseUrl: string;
  classifyModel: string;
  draftModel: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  onUsage?: TransportUsage;
}

/** Model IDs are opaque server values and are sent only as JSON strings. */
export function isCustomLocalModelId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128
    && value === value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value);
}

/** Keep the selected origin and any API prefix. A bare origin uses the usual /v1 prefix. */
export function resolveCustomLocalUrls(baseUrl: string): { chatUrl: string; modelsUrl: string } {
  const url = URL.parse(baseUrl);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")
    || url.username || url.password || /[?#]/.test(url.href)) {
    throw new Error("Use an HTTP or HTTPS server URL without credentials, a query or a fragment");
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/, "") || "/v1";
  const base = url.origin + path;
  return { chatUrl: base + "/chat/completions", modelsUrl: base + "/models" };
}

const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_ERROR_BYTES = 16 * 1024;

async function readText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      bytes += chunk.value.byteLength;
      if (bytes > limit) throw new SyntaxError("The model endpoint returned too much data");
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function finalResult(envelope: unknown, schema: StrictObjectSchema, what: string): unknown {
  const choice = isRecord(envelope) && Array.isArray(envelope.choices) ? envelope.choices[0] : null;
  const message = isRecord(choice) && isRecord(choice.message) ? choice.message : null;
  if (message?.refusal) throw new ModelDeclinedError("refusal", null);
  if (isRecord(choice) && choice.finish_reason === "length") throw new ModelDeclinedError("max_tokens", null);
  if (typeof message?.content !== "string") throw new Error(`${what}: response carried no message content`);

  const text = message.content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  let result: unknown;
  try {
    result = JSON.parse(fenced?.[1] ?? text);
  } catch {
    throw new Error(`${what}: the model's response was not valid JSON`);
  }
  validateFinalResult(result, schema, what);
  return result;
}

/** A keyless OpenAI-compatible server. Every attempt goes to the same configured address. */
export function customLocalTransport(opts: CustomLocalTransportOptions): AiTransport {
  const { chatUrl, modelsUrl } = resolveCustomLocalUrls(opts.baseUrl);

  const call = async (
    model: string, maxTokens: number, system: string, payload: unknown,
    name: string, schema: StrictObjectSchema, what: string, options?: AiCallOptions,
  ): Promise<unknown> => {
    const meter = usageMeter(opts.onUsage, model);
    const deadline = AbortSignal.timeout(opts.timeoutMs);
    const turns = (prompt: string) => [
      { role: "system", content: prompt }, { role: "user", content: JSON.stringify(payload) },
    ];
    const format = responseFormat(name, schema);
    const send = async (body: object): Promise<Response> => {
      if (options?.beforeDispatch) await options.beforeDispatch();
      meter.attempt();
      try {
        deadline.throwIfAborted();
        const res = await fetchWithDeadline(opts.fetchImpl, chatUrl, {
          method: "POST", headers: { "content-type": "application/json" },
          credentials: "omit", redirect: "error", signal: deadline, body: JSON.stringify(body),
        }, opts.timeoutMs);
        meter.answered(res);
        return res;
      } catch (err) {
        const failed = failureOf(err) === "timeout" ? "timed out" : "could not be reached";
        throw new Error(`${what}: the model endpoint ${failed}`);
      }
    };

    try {
      let res = await send({
        model, max_tokens: maxTokens, temperature: 0, messages: turns(system), response_format: format,
      });
      if (res.status === 400 || res.status === 422) {
        const refusal = (await readText(res, MAX_ERROR_BYTES).catch(() => "")).toLowerCase();
        if (!/unsupported|not supported|unknown|unrecognized|not permitted|not allowed|invalid|must|instead/.test(refusal)) {
          throw new Error(`${what}: the model refused the request (${res.status})`);
        }
        const schemaRefused = /\b(?:response_format|json_schema)\b/.test(refusal);
        const budgetRefused = /\b(?:max_tokens|max_completion_tokens)\b/.test(refusal);
        const temperatureRefused = /\btemperature\b/.test(refusal);
        if (!schemaRefused && !budgetRefused && !temperatureRefused) {
          throw new Error(`${what}: the model refused the request (${res.status})`);
        }
        const prompt = schemaRefused ? `${system}\nReturn JSON matching this schema: ${JSON.stringify(schema)}` : system;
        res = await send({
          model, messages: turns(prompt),
          ...(budgetRefused ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
          ...(temperatureRefused || budgetRefused ? {} : { temperature: 0 }),
          ...(schemaRefused ? {} : { response_format: format }),
        });
      }
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        throw new Error(`${what}: the model endpoint answered ${res.status}`);
      }
      let envelope: unknown;
      try {
        envelope = JSON.parse(await readText(res, MAX_RESPONSE_BYTES));
      } catch {
        throw new Error(`${what}: the model endpoint returned an unreadable response`);
      }
      const usage = isRecord(envelope) && isRecord(envelope.usage) ? envelope.usage : {};
      meter.read({ input: usage.prompt_tokens, output: usage.completion_tokens });
      return finalResult(envelope, schema, what);
    } finally {
      meter.end();
    }
  };

  return {
    async classify(input, options) {
      return coerceClassifierResult(await call(opts.classifyModel, 512, TAXONOMY_PREFIX,
        classifyUserPayload(input), "routing", CLASSIFY_RESULT_SCHEMA, "classifier", options));
    },
    async screen(input, options) {
      return coerceScreeningResult(await call(opts.classifyModel, 512, SCREENING_PREFIX,
        classifyUserPayload(input), "screening", SCREENING_RESULT_SCHEMA, "screener", options));
    },
    async rewriteScreener(request, options) {
      return call(opts.classifyModel, request.maxTokens, request.system, request.input,
        "screening_note", request.schema, "screener", options);
    },
    async draft(input, options) {
      return coerceDraftResult(await call(opts.draftModel, 2048, draftSystemPrompt(input),
        draftUserPayload(input), "reply_draft", DRAFT_RESULT_SCHEMA, "drafter", options));
    },

    /** A catalogue check enables the configured models without running inference. */
    async probe(): Promise<ProbeOutcome> {
      let data: unknown;
      try {
        const res = await fetchWithDeadline(opts.fetchImpl, modelsUrl, {
          method: "GET", credentials: "omit", redirect: "error",
        }, opts.timeoutMs);
        if (!res.ok) {
          void res.body?.cancel().catch(() => {});
          return { ok: false, reason: "bad_response", detail: null, models: [] };
        }
        data = JSON.parse(await readText(res, MAX_RESPONSE_BYTES));
      } catch (err) {
        const reason = err instanceof SyntaxError ? "bad_response" : failureOf(err);
        return { ok: false, reason, detail: null, models: [] };
      }

      if (!isRecord(data) || !Array.isArray(data.data)) {
        return { ok: false, reason: "bad_response", detail: null, models: [] };
      }
      const listed = new Set(data.data.flatMap((item) =>
        isRecord(item) && isCustomLocalModelId(item.id) ? [item.id] : [],
      ));
      const wanted = [opts.classifyModel, opts.draftModel].filter((id) => listed.has(id));
      const models = [...listed].slice(0, 256);
      for (const id of wanted) if (!models.includes(id)) models.push(id);
      const ok = wanted.length === 2;
      return { ok, reason: ok ? null : "model_absent", detail: null, models };
    },
  };
}
