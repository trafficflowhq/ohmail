export const RETIRED_LIST_SWITCH = "ohmail.switch.savedList";

export function discardRetiredListSwitch(page: Pick<Window, "localStorage">): void {
  try {
    if (page.localStorage.getItem(RETIRED_LIST_SWITCH) !== null)
      page.localStorage.removeItem(RETIRED_LIST_SWITCH);
  } catch {
    // Local storage may be disabled.
  }
}

type Host = "web" | "phone";
const defaults = {
  bodiesAfterList: { web: false, phone: false },
};

const overrideKeys = {
  bodiesAfterList: "ohmail.switch.bodiesAfterList",
};

export function startEnabled(
  page: Pick<Window, "localStorage">,
  name: keyof typeof defaults,
  host: Host,
  veto?: readonly string[],
): boolean {
  if (Array.isArray(veto) && veto.includes(name)) return false;
  try {
    const value = page.localStorage?.getItem(overrideKeys[name]);
    if (value === "on" || value === "off") return value === "on";
  } catch {
    // A browser may disable local storage.
  }
  return defaults[name][host];
}

// A handshake can also start in a settings pane. Use the active shell's binding
// at both ends of the request, and stop publishing when that shell leaves.
let currentScope: (() => string | null) | undefined;

export function mountStartScope(read: () => string | null): () => void {
  currentScope = read;
  return () => {
    if (currentScope === read) currentScope = undefined;
  };
}

export function startScope(): string | null {
  return currentScope?.() ?? null;
}

export const START_VETO_PREFIX = "ohmail.startVeto.";
const vetoKey = (scope: string) => START_VETO_PREFIX + scope;
const listeners = new Set<(scope: string, names: string[]) => void>();

export function lastStartVeto(page: Pick<Window, "localStorage">, scope: string): string[] {
  try {
    const names: unknown = JSON.parse(page.localStorage.getItem(vetoKey(scope)) ?? "[]");
    if (Array.isArray(names) && names.every((name) => typeof name === "string")) return names;
  } catch {
    // A missing or unreadable trial decision must not enable a trial.
  }
  return Object.keys(defaults);
}

export function rememberStartVeto(page: Pick<Window, "localStorage">, scope: string, names: unknown): void {
  if (names !== undefined && (!Array.isArray(names) || !names.every((name) => typeof name === "string")))
    return;
  const veto = Array.isArray(names) ? names : [];
  try {
    if (veto.length) {
      const value = JSON.stringify(veto);
      if (page.localStorage.getItem(vetoKey(scope)) !== value)
        page.localStorage.setItem(vetoKey(scope), value);
    } else if (page.localStorage.getItem(vetoKey(scope)) !== null)
      page.localStorage.removeItem(vetoKey(scope));
  } catch {
    // Apply the answer in this document even when the browser cannot keep it.
  }
  for (const listen of listeners) listen(scope, veto);
}

export function onStartVeto(
  page: Window,
  scope: string | typeof startScope,
  apply: (names: string[], account: string) => void,
) {
  const current = typeof scope === "string" ? () => scope : scope;
  const listen = (account: string, names: string[]) => {
    if (account === current()) apply(names, account);
  };
  const storage = (event: StorageEvent) => {
    const account = current();
    if (account && event.key === vetoKey(account)) apply(lastStartVeto(page, account), account);
  };
  listeners.add(listen);
  page.addEventListener("storage", storage);
  return () => {
    listeners.delete(listen);
    page.removeEventListener("storage", storage);
  };
}
