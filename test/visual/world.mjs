// The same responses cross the web API and the desktop engine bridge.
export const now = Date.UTC(2026, 11, 9, 10);
const stamp = (minutes = 0) => new Date(now + minutes * 60000).toISOString();
const updatedAt = stamp();
const accountId = "studio";
export const address = (id) => [id, "example.test"].join("@");
export const longSender = "Schweizerische Unfallversicherungsgesellschaft";
export const piles = {
  ohbox: "ohbox",
  action: "action",
  news: "reads",
  receipts: "receipts",
  later: "later",
  parked: "parked",
  resurface: "resurface",
};
const folders = {
  news: "News",
  receipts: "Receipts",
  action: "News",
  waiting: "Screener",
  review: "Screener",
  decided: "Screened",
  spam: "Quarantine",
};
const states = { later: "reply_later", parked: "set_aside", resurface: "bubbled_up" };
const mailboxes = ["workshop", "personal", "association"].map((id) => ({
  id,
  accountId,
  address: address(id),
  status: "connected",
  errorCode: null,
  disabledReason: null,
  syncBlockedReason: null,
  syncBlockedSince: null,
  lastSyncAt: stamp(-1),
  organizeConsentedAt: stamp(-180),
  initialImportCompletedAt: stamp(-180),
  createdAt: stamp(-8000),
  // The mailbox a new letter goes from sends without a name, and nobody was asked about it yet.
  ...(id === "association" ? { displayName: null, senderNameOffer: "Mila Sommer" } : {}),
}));

function letter(id, index) {
  const date = stamp(-10 - index);
  const destination = folders[id];
  const mailbox = mailboxes[index % mailboxes.length];
  return {
    id,
    accountId,
    mailboxId: mailbox.id,
    threadId: null,
    messageIdHeader: null,
    subject: `Workshop ${id} · Plans for the autumn exhibition and the opening weekend at the old station`,
    from: {
      name: id === "action" ? longSender : `Alexandra ${id} Winterhalder von Tannenberg`,
      address: address(id),
    },
    to: id === "ohbox" ? [{ name: "Lena Sommer", address: address("lena") }] : [{ name: "Mila", address: mailbox.address }],
    cc: id === "ohbox" ? [
      { name: "Mila", address: mailbox.address },
      { name: "Ben Arnold", address: address("ben") },
      { name: "Nora Beck", address: address("nora") },
    ] : [],
    date,
    updatedAt: date,
    folder: destination ? "ohmail/" + destination : "INBOX",
    snippet: "Could you confirm the new opening hours before Thursday?",
    unread: true,
    hasAttachments: false,
    attachmentCount: 0,
    labels: id === "ohbox" ? ["exhibition"] : [],
    remoteContent: "none",
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: states[id]
      ? {
          messageId: id,
          state: states[id],
          bubbleUpAt: id === "resurface" ? stamp(1440) : null,
          setAt: updatedAt,
          updatedAt,
        }
      : null,
    ...(id === "action"
      ? { needsAction: { reason: "Confirm the opening hours", deadline: stamp(1440) } }
      : {}),
  };
}

function instant(value) {
  return { kind: "instant", value: value.replace(/[-:]/g, "").replace(".000", "") };
}
function calendar(add, preview) {
  const common = { updatedAt, lastSyncedAt: updatedAt, errorCode: null };
  add("calendar_connection", {
    ...common,
    id: "provider",
    provider: "caldav",
    label: "Studio",
    status: "active",
    grantMailboxId: null,
    serverHost: null,
    consentedAt: updatedAt,
    createdAt: updatedAt,
  });
  add("calendar", {
    ...common,
    id: "work",
    connectionId: "provider",
    name: "Workshop",
    color: null,
    access: "owner",
    shown: true,
    timeZone: "UTC",
    window: null,
    defaultAlarms: [],
  });
  for (const [id, minutes] of [
    ["single", 60],
    ["repeating", 180],
  ]) {
    const startsAt = stamp(minutes),
      endsAt = stamp(minutes + 60);
    add("calendar_event", {
      id,
      calendarId: "work",
      uid: id,
      recurrenceId: "",
      thisAndFuture: false,
      sequence: 1,
      status: "confirmed",
      title: `Workshop ${id}`,
      notes: "Bring the drawings",
      place: id === "single" ? null : "Exhibition hall",
      callLink: null,
      start: instant(startsAt),
      end: instant(endsAt),
      duration: null,
      startsAt,
      endsAt,
      occurrenceAt: null,
      repeat: id === "single" ? null : { rules: ["FREQ=WEEKLY;COUNT=8"], excluded: [], added: [] },
      busy: true,
      private: false,
      organizer: null,
      myAnswer: null,
      heldBack: false,
      invitees: [],
      alarms: (id === "single" ? [900] : [900, 60, 15]).map((minutesBefore) => ({
        minutesBefore,
        method: "notice",
      })),
      cut: false,
      writes: preview
        ? [
            {
              id: "change-" + id,
              key: "save-" + id,
              state: id === "single" ? "refused" : "pending",
              reason: id === "single" ? "read_only" : null,
              act: null,
              part: null,
              at: updatedAt,
            },
          ]
        : [],
      updatedAt,
    });
  }
}

export function world(language, empty, preview = false) {
  const creates = [];
  function add(type, entity) {
    creates.push({ type, entity, id: entity.id, op: "create", seq: creates.length + 1, updatedAt });
  }
  const letters = empty ? [] : [...Object.keys(piles), "waiting", "review", "decided", "spam"].map(letter);
  add("settings", {
    id: accountId,
    accountId,
    locale: language,
    calendarEnabledAt: updatedAt,
    needsActionOn: true,
    foldersEnabledAt: updatedAt,
    folderMailboxesOff: {},
    updatedAt,
  });
  calendar(add, preview);
  add("tag", { id: "exhibition", name: "Exhibition", hue: "blue", createdAt: updatedAt, updatedAt });
  add("folder", {
    id: "studio",
    mailboxId: "workshop",
    name: "Studio",
    mailbox: address("workshop"),
    updatedAt,
  });
  for (const m of letters) {
    if (m.folder !== "ohmail/Screener")
      add("rule", {
        id: "file-" + m.id,
        kind: "sender",
        match: m.from.address,
        destination: m.folder,
        priority: 100,
        provenance: "manual",
        enabled: true,
        stats: { hits: 1, lastHitAt: updatedAt, demotions: 0 },
        createdAt: updatedAt,
        updatedAt,
      });
    add("message", m);
    if (m.triage) add("message_state", { id: m.id, ...m.triage });
    if (m.id === "review")
      add("screener_suggestion", {
        id: "check",
        messageId: m.id,
        senderKey: m.from.address,
        decision: "hold",
        destination: m.folder,
        spam: false,
        confidence: 0.5,
        review: true,
        boughtAt: updatedAt,
        updatedAt,
        actRefusedAt: null,
        actRefusal: null,
      });
  }
  if (!empty)
    add("draft", {
      id: "planned",
      mailboxId: "workshop",
      threadId: null,
      inReplyToMessageId: null,
      subject: "Workshop invitation for the spring exhibition",
      body: "The invitation and the plan of the rooms are attached.",
      html: null,
      to: [{ name: longSender, address: address("action") }],
      cc: [],
      bcc: [],
      rationale: null,
      status: "scheduled",
      sendAt: stamp(3 * 24 * 60 + 45),
      sendFiles: 1,
      attachmentNames: ["Plan of the exhibition rooms.pdf"],
      createdAt: updatedAt,
      updatedAt,
    });
  const bodies = letters.map((m) => ({
    messageId: m.id,
    text: m.snippet + " See you in the workshop for " + m.id + ".",
    html: null,
    loadedRemoteContent: false,
    unsubscribe: "no_header",
    unsubscribeUrl: null,
  }));
  const items = letters
    .filter((m) => m.folder === "ohmail/Screener")
    .map((m) => ({
      id: m.id,
      messageId: m.id,
      mailboxId: m.mailboxId,
      threadId: null,
      sender: m.from,
      subject: m.subject,
      snippet: m.snippet,
      receivedAt: m.date,
      aiSuggestion:
        m.id === "review"
          ? {
              decision: "hold",
              destination: m.folder,
              spam: false,
              confidence: 0.5,
              rationale: "",
              id: "check",
            }
          : null,
      updatedAt,
    }));
  const user = {
    userId: "mila",
    accountId,
    email: address("workshop"),
    locale: language,
    verified: true,
    twofaEnrolled: { totp: true, webauthn: true, recoveryCodes: true, recoveryCount: 9 },
  };
  const routes = {
    "/hello": {
      product: "ohmail",
      needsSetup: false,
      flavor: "selfhost",
      features: {
        clientReports: true,
        calendar: true,
        ai: true,
        accountHeader: true,
        sse: false,
        pairing: true,
        remoteImages: true,
      },
    },
    "/account/ai": { aiEnabled: true, aiAnswered: true },
    "/messages": { items: letters, nextCursor: null, total: letters.length },
    "/messages/ohbox/triage": {},
    "/messages/ohbox": letters[0],
    "/local/window/search-phases": {},
    "/calendar/connect": {
      ways: ["caldav"],
      connections: creates.filter((row) => row.type === "calendar_connection").map((row) => row.entity),
    },
    "/health": {
      features: { calendar: true, ai: true },
      ok: true,
      mode: "cloud",
      schemaTier: "mail",
      mailboxId: "workshop",
      signedIn: true,
      online: true,
      sessionExpired: false,
    },
    "/auth/session": { scope: "full", user },
    "/auth/passkeys": {
      items: [
        { id: "key-desk", label: "Desk computer", createdAt: stamp(-2000), lastUsedAt: stamp(-20) },
        { id: "key-phone", label: "", createdAt: stamp(-900), lastUsedAt: null },
      ],
    },
    "/mailboxes": { items: mailboxes },
    "/mailboxes/oauth/microsoft/availability": { available: false },
    "/mail/oauth/google/availability": { available: false },
    "/reports/client": {},
    "/consent/settings": {},
    "/consent": {
      faultReports: false,
      faultReportsAsked: false,
      seedConfirmedAt: stamp(-8000),
      screeningResetAt: null,
      dormancyDays: 60,
      foldersEnabledAt: updatedAt,
      folderMailboxesOff: {},
      screeningBaselineAt: stamp(-180),
      autoSuggestAt: null,
      blockRemoteImagesAt: stamp(-120),
      blockAutoUnsubscribeAt: null,
      locale: language,
      counts: { decidedSenders: 9, activeUndecidedSenders: items.length, dormantUndecidedSenders: 0 },
    },
    "/mirror/freshness": { state: "current", asOf: updatedAt, draining: false },
    "/away-responder": {
      enabled: false,
      audience: "screened_in",
      body: "",
      throttle: "per_day",
      startsAt: null,
      endsAt: null,
      updatedAt: null,
      piles: ["INBOX"],
    },
    "/account/screening": {
      ohboxPolicy: "people_only",
      ohboxBar: null,
      defaultBar: "Keep letters from people",
      enabled: true,
      notice: false,
      text: "",
      lessons: [],
      on: true,
      screened: true,
      aiEnabled: true,
      excluded: [],
      recent: [],
    },
    "/account/access": { metered: false },
    "/local/window/outbox": { rows: [], next: null },
    "/devices": {
      items: [
        ["desk", "desktop-linux", "ohmail for Linux", true, -20],
        ["phone", "mobile-ios", "Travel phone", true, -1800],
        ["reading-room", "web", "", false, -3000],
      ].map(([id, kind, label, named, seen]) => ({
        id,
        kind,
        label,
        named,
        current: id === "desk",
        createdAt: stamp(-2000),
        lastSeenAt: stamp(seen),
      })),
    },
    "/pair": {
      items: [
        { id: "code", grant: "device-pair", status: "live", label: "Kitchen", createdAt: stamp(0), expiresAt: stamp(4) },
      ],
    },
    "/trash/window": {
      mailboxes: mailboxes.map((m) => ({ ...m, window: "ok" })),
      items: [],
      nextCursor: null,
    },
    "/screener/junk/body": { subject: "Workshop spam", text: "The exhibition is open." },
    "/screener/junk": {
      mailboxes: mailboxes.map((m) => ({ ...m, window: "ok" })),
      nextCursor: null,
      items: letters
        .filter((m) => m.id === "spam")
        .map((m) => ({ ...m, uid: 1, uidValidity: "1", origin: "provider", seen: false })),
    },
    "/screener/junk/sweep": {
      mailboxes: mailboxes.map((m) => ({ ...m, hasJunkFolder: true, candidates: 0, pending: false })),
      movable: 0,
      pending: false,
    },
    "/screener/suggest": { dryRun: true, requested: 0, quoted: 0, charged: 0, suggestions: [], skipped: [] },
    "/screener": {
      items,
      suggestable: { senders: [], maxPerRequest: 20 },
      nextCursor: null,
      total: items.length,
      pendingDecisions: [],
    },
    "/screener/auto-filed": { items: [], more: false },
    "/screener/held-releases": { groups: [], total: 0, max: 200 },
    "/screener/unscreened": { groups: [], total: 0, max: 200 },
    "/organizer-requests": { items: [] },
    "/messages/bodies": { items: bodies },
    "/search": {
      items: letters,
      total: letters.length,
      totalExact: true,
      tier: "exact",
      bounded: false,
      ms: 1,
      nextCursor: null,
      facets: null,
      places: [],
    },
    "/drafts": { id: "letter", updatedAt },
    "/local/window/attention": {},
    "/messages/timeline": {
      total: letters.length,
      months: empty ? [] : [{ month: updatedAt.slice(0, 7), count: letters.length, first: letters[0] }],
      undated: 0,
    },
    "/calendar/settings": {
      enabledAt: updatedAt,
      secondZone: null,
      weekNumbers: true,
      dayFromMinute: null,
      dayToMinute: null,
      newEventsCalendarId: "work",
    },
    "/sync": {
      changes: { creates, updates: [], moves: [], deletes: [] },
      cursor: Buffer.from(String(creates.length)).toString("base64url"),
      hasMore: false,
      serverTime: updatedAt,
    },
    "/sync/snapshot": {
      asOfSeq: creates.length,
      changes: creates,
      nextCursor: null,
      window: { days: 90, minRows: 500 },
      calendarWindow: { daysBack: 366, daysAhead: 731, maxRows: 10000 },
    },
  };
  return (path, body) => {
    const name = path.split("?")[0];
    if (name === "/consent/settings" && body) {
      const choice = JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(Uint8Array.from(body)));
      if (typeof choice.faultReports === "boolean") {
        const echo = {faultReports: choice.faultReports, faultReportsAsked: true};
        Object.assign(routes["/consent"], echo);
        return echo;
      }
    }
    if (name.endsWith("/attachments")) return { items: [] };
    if (name.endsWith("/profile-import")) return { state: "none" };
    if (name.startsWith("/messages/") && name.endsWith("/body"))
      return bodies.find((b) => name.includes("/" + b.messageId + "/"));
    return routes[name];
  };
}
