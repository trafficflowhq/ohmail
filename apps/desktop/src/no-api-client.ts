/**
 * The ohmail Cloud API client, absent. This module mirrors `apps/webapp/app/api-client.ts`'s
 * exported TYPE surface — a signature is a shape, not a secret — and every value export is a
 * refusal: paths, headers, token handling and call construction live in the bodies, and no body
 * is here. `vite.config.ts` aliases the real module to this one in BOTH desktop artifacts, so
 * no released binary carries a Cloud client; the desktop suite pins the alias and the exports
 * that must answer instead of refuse. When the real module's surface changes, change this one
 * in the same commit. The desktop tier has no Cloud account and no server — it talks to a local
 * engine over a pipe; reaching for anything here throws rather than quietly opening a socket.
 */

import type { AnswerOf, AwayResponderEdit, AwayResponderSaveReading, FirstReadProjection, MailboxListOptions } from "@ohmail/wire";
import type { ScreenerAcknowledgement } from "@trafficflow/core/screener-acknowledgements";
import type { StorageFacts } from "../../webapp/app/shell/storage-state";
import type {
    ProfileImportAppliedWire, ProfileImportCandidateWire, ProfileImportPendingWire, ProfileImportStatusWire,
} from "@ohmail/app/profile-import";

export type {
    ProfileImportAppliedWire, ProfileImportCandidateWire, ProfileImportCountsWire, ProfileImportPendingWire, ProfileImportStatusWire,
} from "@ohmail/app/profile-import";

const UNAVAILABLE = "the ohmail Cloud API is not part of this build — the desktop tier talks to its own local engine";

const refuse = (): never => {
  throw new Error(UNAVAILABLE);
};

/* One stand-in behind every value export. Calling it, constructing it, or reading any property
 * off it refuses. It is typed `any` so it can be assigned to each export's real declared type;
 * the EXPORTS are typed, which is what consumers check against. */
const absent: any = new Proxy(function () { refuse(); } as any, {
  get: (_t, key) => (key === "then" ? undefined : absent),
  apply: () => refuse(),
  construct: () => refuse(),
});

/* The two exports that ANSWER rather than refuse. Everything else here is a way to reach a
 * server; these two exist to report whether there is one, and the shared client asks before it
 * acts — it skips its Cloud path whenever the answer is no. Refusing the question instead of
 * answering it turns that guard into a crash on first render, so these say what is true of this
 * build: there is no Cloud behind it. */
const noCloudBase = null;
const noCloudConfigured = () => false;

export const API_BASE: string | null = noCloudBase;

export const apiConfigured: () => boolean = noCloudConfigured;
export const pictureSession = (): object | null => null;
export const requestPicture: (path: string, init?: RequestInit) => Promise<Response> = refuse;

/**
 * Facts about a response this build never receives — declared so the shared shell's types
 * resolve, exactly as `status`/`code`/`details` are. Spelled out rather than imported: the
 * whole purpose of this module is that `apps/webapp/app/api-client.ts` is not in the desktop
 * bundle. `test/no-api-client-census.test.ts` compares the two files' export names, so this
 * interface has to be here the moment the real one has it.
 */
export interface ApiWire {
  coded: boolean;
  retryable?: boolean;
  retryAfterMs?: number;
}

export class ApiError extends Error {
  declare readonly status: number;
  declare readonly code: string;
  declare readonly details?: unknown | undefined;
  declare readonly wire: ApiWire;
  constructor(..._args: any[]) {
    super();
    refuse();
  }
}

export const OFFLINE_CODE = "network_unreachable";

/**
 * The browser's word for a refusal it makes of itself once the session is confirmed over. This
 * tier has no Cloud session to lose, so nothing here ever answers with it — the constant is
 * carried because the census requires the two modules to export the same names.
 */
export const SESSION_ENDED_REFUSAL_CODE = "session_ended";

/** The browser's code for a renewal it could not check; nothing here answers with it either. */
export const SESSION_UNCHECKED = "session_unchecked";

interface RequestOptions {
    method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    body?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal;
}

export const csrfToken: () => string | null = absent;

export const api: <T>(path: string, opts?: RequestOptions) => Promise<T> = absent;

/**
 * ── THE OWNER BOUNDARY, AND THE THREE OF THESE THAT ARE NOT REFUSALS ────────────────────────
 * Everything else refuses, because calling it on a build with no server is a wiring bug worth
 * failing loudly. These three answer "is this window still speaking for the account it was
 * bound to?" — a browser cookie jar shared between tabs is the problem they exist for, and
 * there is no such jar here: the desktop holds its mail through a local process and keys its
 * engine to the mounted mailbox, so no two windows can disagree about whose session this is.
 * The honest answer is "yes, always", not "you should not have asked" — a thrown refusal would
 * take a working window down, since these are reached by shared code in the desktop bundle.
 */
export const bindApiOwner: (accountId: string | null) => void = () => {};

export const pendApiOwner: (owner: string | null) => void = () => {};

export const blockApiOwner: () => void = () => {};

export const boundApiOwner: () => string | null = () => null;
export const boundApiFamily: (_owner: string) => string | null = () => null;

/** Mirrors the hosted client's shape so the shared shell's types resolve. Always `public` here. */
export const apiOwnerBinding: () => { kind: "public" } = () => ({ kind: "public" });

export const apiOwnerHolds: (path: string, opts?: { ceremony?: boolean }) => boolean = () => true;

/**
 * The hosted gate's three refusal states, for the shared shell's types. This door always
 * `holds` — it has no cookie jar to lose a marker from — so the verdict is a constant and the
 * code list is empty: a surface classifying a refusal here would be classifying nothing.
 */
export type OwnerVerdict = "holds" | "absent" | "signed-out" | "mismatch";

export const apiOwnerVerdict: (path: string, opts?: { ceremony?: boolean; signingOutOf?: string }) => OwnerVerdict =
  () => "holds";

export const ownerRefusalCodes: () => readonly string[] = () => [];

/**
 * WITHDRAW THE CONFIRMATION — a no-op, for the same reason the four above are.
 *
 * The hosted client calls this when a response could not name the account it was for. This door
 * has no cookie jar, no session and no account to be wrong about: its mail arrives from a process
 * on the same machine over a channel that is not `fetch`, and there is no confirmation to
 * withdraw.
 */
export const reResolveApiOwner: () => void = () => {};

/**
 * Forget the held account-access verdict. A no-op here: the Cloud client holds that answer for the
 * session and this door reads no account limits at all, so there is nothing to forget. Exported
 * because the shared shell's module graph names it and the desktop bundle aliases this file over
 * the real client.
 */
export const forgetAccess: () => void = () => {};

/**
 * The account answer's storage block. Always `null` here, for `forgetAccess`'s reason: this door
 * reads no account limits, so there are no storage facts to narrow (the desktop reads its own
 * through the engine, `DesktopSubscription.tsx`).
 */
export const accessStorage: (a: AccountAccess | null | undefined) => StorageFacts | null = () => null;

/** The hosted account's AI credit balance is unavailable through the local client. */
export const accessAiCredits: (a: AccountAccess | null | undefined) => { remaining: number; total?: number } | null =
  () => null;

/**
 * The account-header negotiation, for the shared shell's types. Always `null` here — "nobody has
 * asked" — which is the honest value: this door has no `/hello` to ask and no answers to check,
 * so the About pane's disclosure row is correctly absent rather than wrongly present.
 */
export const setAccountHeaderCapability: (advertised: boolean | null) => void = () => {};

export const accountHeaderCapability: () => boolean | null = () => null;

/**
 * The hosted client's cookie-writer census, for the test that derives it from the server's route
 * table. Empty here: this door writes no browser cookies at all, so there is nothing to lock and
 * nothing to compare — see the note above these five.
 */
export const cookieWritingPaths: () => readonly string[] = () => [];

/**
 * The routes on which a response header naming another account is a SIGN-IN rather than a leak.
 * Empty here for `cookieWritingPaths`' reason: no session is established through this door, so no
 * response through it can name an account the credential resolved to.
 */
export const credentialRoutes: () => readonly string[] = () => [];

export interface SessionUser {
    userId: string;
    accountId: string;
    email: string;
    displayName: string;
    twofaEnrolled: {
        webauthn: boolean;
        totp: boolean;
        recoveryCodes: boolean;
        recoveryCount?: number;
        recoveryGeneration?: string;
    };
    emailVerified: boolean;
}

export interface EnrollmentSession {
    status: "enrollment";
    user: SessionUser;
    next: "enroll_2fa";
    enrollmentToken: string;
    expiresIn: number;
    familyId?: string;
}

export interface EnrollmentExpectation {
    expectedOwner: string;
    expectedFamily: string;
    mayProceed(): boolean;
}

export const captureEnrollment: (owner: string, family: string | undefined) => EnrollmentExpectation = absent;

export interface RegistrationPending {
    status: "ok";
}

export interface TwofaChallenge {
    status: "twofa_required";
    accountId?: string;
    loginToken: string;
    methods: Array<"webauthn" | "totp" | "recovery_code">;
}

export type LoginResult = EnrollmentSession | TwofaChallenge;

export interface PasskeyRow {
    id: string;
    label: string;
    createdAt: string;
    lastUsedAt: string | null;
}

export interface AuthenticatedSession {
    status: "authenticated";
    user: SessionUser;
    familyId?: string;
}

export interface MailboxDTO {
    id: string;
    provider: string;
    address: string;
    displayName: string | null;
    /** The person's own name, where this mailbox sends none and nobody was ever asked: a new letter may offer it once. */
    senderNameOffer?: string;
    /** When a person last decided this mailbox's sender name, none included. Absent: nobody did, or an older server. */
    senderNameDecidedAt?: string;
    status: string;
    lastSyncAt: string | null;
    inboxCheckedAt?: string | null;
    authKind?: "password" | "oauth";
    /** Its servers reached without encryption, as the last proof found them. Absent: none, or an older server. */
    plaintextServers?: readonly ("imap" | "smtp")[];
    organizerRole?: "organizer" | "reader";
    organizedBy?: { kind: string | null; name: string | null; since: string | null } | null;
    organizerState?: "held" | "stopped" | null;
    organizerChecked?: boolean;
    /** Is this address the account's own — the server's one set (not erased, not removed). Absent reads as yes. */
    addressIsOwn?: boolean;
    /** Messages this mailbox set aside — the desktop's and phone's own sentence. Absent: an older server. */
    setAside?: number;
    organizeConsentedAt?: string | null;
    organizerEventAt?: string | null;
    organizerEventSeenAt?: string | null;
    organizerReleasedAt?: string | null;
    organizerParkedAt?: string | null;
    /** The gap offer's count (mail 0151); the desktop reads it through `mailbox-facts-wire.ts`. */
    gapLetters?: number | null;
    /** Its stranger count (mail 0158), the same way. */
    gapStrangers?: number | null;
    organizerAcceptsRequests?: boolean;
    errorCode?: "auth" | "connect" | "tls" | "timeout" | "storage" | "sync" | "unknown" | null;
    errorDetail?: string | null;
    errorLocalServer?: boolean;
    storeRefusals?: { count: number; retrying: number; exact: boolean };
    failedAt?: string | null;
    retryCount?: number;
    syncBlockedReason?: string | null;
    syncBlockedSince?: string | null;
    pendingMoves?: number;
    filing?: {
        due: number;
        deferred: number;
        oldestPendingAt: string | null;
        nextAttemptAt: string | null;
        attempts: number;
        lastRefusalClass: string | null;
        stuck?: number;
        stuckSince?: string | null;
        stuckRefusalClass?: string | null;
        asOf: string;
        lastCycleAt: string | null;
    };
    fetching?: { behind: boolean; since: string | null } | null;
    disabledReason?: string | null;
    createdAt?: string;
    initialImportCompletedAt?: string | null;
    firstImportProgressUntil?: string;
    inboundQuietSince?: string | null;
    inboundQuietDismissedAt?: string | null;
    smtpMaxSizeBytes?: number | null;
    providerConfirms?: boolean;
    junkFolder?: string | null;
    sentFolder?: string | null;
    sendingUnsettledReason?: string | null;
    messageCount?: number;
    erasure?: {
        remaining: number;
    };
    serverMessageCount?: number;
    firstSyncStopFolder?: string | null;
}

export interface SubscriptionStatus {
    storageUsedBytes?: number;
    entitlements: {
        mailboxLimit: number;
        canAddMailbox: boolean;
        aiEnabled: boolean;
        syncEnabled: boolean;
        storageBytesLimit?: number;
        reason: string;
    };
}

export const auth: {
    register: (b: {
        email: string;
        password: string;
        displayName: string;
        inviteCode?: string;
        locale?: "de" | "en";
    }) => Promise<EnrollmentSession | RegistrationPending>;
    verifyEmail: (b: {
        token: string;
        password: string;
    }) => Promise<EnrollmentSession | {
        status: "verified";
    }>;
    resendVerification: (locale?: "de" | "en") => Promise<{
        ok: true;
    }>;
    login: (b: {
        email: string;
        password: string;
    }) => Promise<LoginResult>;
    session: (opts?: {
        signal?: AbortSignal;
        ceremony?: boolean;
        expectedOwner?: string | null;
        noRefresh?: true;
    }) => Promise<{
        user: SessionUser;
        scope: "full" | "enrollment";
        reuseSweeps?: ReuseSweep[];
        familyId?: string;
    }>;
    acknowledgeReuseSweeps: (ids: readonly string[]) => Promise<void>;
    logout: (opts?: {
        mayProceed?: () => boolean;
        expectedFamily?: string;
        expectedAccount?: string;
    }) => Promise<void>;
    clearLogoutCookies: (expectedFamily: string) => Promise<void>;
    armLogoutOnLeave: (expectedFamily?: string, mayProceed?: () => boolean, expectedAccount?: string) => void;
    webauthnRegisterOptions: () => Promise<{
        options: PublicKeyCredentialCreationOptionsJSON;
    }>;
    webauthnRegisterVerify: (b: {
        credential: unknown;
        label: string;
    }) => Promise<{
        credentialId: string;
        twofaEnrolled: SessionUser["twofaEnrolled"];
        session?: AuthenticatedSession;
    }>;
    totpEnroll: () => Promise<{
        secret: string;
        otpauthUrl: string;
    }>;
    totpActivate: (b: {
        code: string;
    }) => Promise<{
        twofaEnrolled: SessionUser["twofaEnrolled"];
        session?: AuthenticatedSession;
    }>;
    recoveryCodes: (expectedOwner?: string | null) => Promise<{
        codes: string[];
        generation?: string;
    }>;
    totpRemove: () => Promise<void>;
    passkeys: () => Promise<{ items: PasskeyRow[] }>;
    passkeyRename: (id: string, label: string) => Promise<void>;
    passkeyRemove: (id: string) => Promise<void>;
    webauthnAssertOptions: (b: {
        loginToken: string;
    }) => Promise<{
        options: PublicKeyCredentialRequestOptionsJSON;
    }>;
    webauthnAssertVerify: (b: {
        loginToken: string;
        credential: unknown;
    }) => Promise<AuthenticatedSession>;
    totpVerify: (b: {
        loginToken: string;
        code: string;
    }) => Promise<AuthenticatedSession>;
    desktopLink: (b?: {
        challenge?: string;
    }) => Promise<{
        code: string;
        expiresIn: number;
    }>;
    recoveryVerify: (b: {
        loginToken: string;
        code: string;
    }) => Promise<AuthenticatedSession & {
        remainingCodes: number;
    }>;
} = absent;

export interface CreateMailboxBody {
    provider: string;
    address: string;
    displayName?: string | null;
    imap: {
        host: string;
        port?: number;
        secure?: boolean;
        user: string;
        pass: string;
        allowInsecure?: boolean;
    };
    smtp?: {
        host: string;
        port?: number;
        secure?: boolean;
        user?: string;
        pass?: string;
        allowInsecure?: boolean;
    };
}

export interface UpdateMailboxBody {
    displayName?: string | null;
    status?: "connected" | "disabled";
    imap?: {
        host?: string;
        port?: number;
        secure?: boolean;
        user?: string;
        pass: string;
        allowInsecure?: boolean;
    };
    smtp?: {
        host?: string;
        port?: number;
        secure?: boolean;
        user?: string;
        pass: string;
        allowInsecure?: boolean;
    };
}

export const mailboxes: {
    list: (opts?: MailboxListOptions) => Promise<{
        items: (MailboxDTO & FirstReadProjection)[];
    }>;
    resync: (id: string) => Promise<{
        status: string;
    }>;
    create: (b: CreateMailboxBody) => Promise<MailboxDTO>;
    update: (id: string, b: UpdateMailboxBody) => Promise<MailboxDTO>;
    organizer: (id: string) => Promise<OrganizerPeek>;
    takeover: (id: string) => Promise<MailboxTakeover>;
    release: (id: string) => Promise<MailboxRelease>;
    dismissOrganizerNotice: (id: string) => Promise<MailboxDTO>;
    answerGapLetters: (id: string, answer: {
        file: boolean;
        count: number;
        strangers: number;
    }) => Promise<{
        outcome: string;
        mailbox: MailboxDTO;
    }>;
    oauthStart: (b?: {
        mailboxId?: string;
        returnTo?: string;
    }) => Promise<{
        authorizeUrl: string;
        state: string;
    }>;
    oauthAvailability: () => Promise<{
        available: boolean;
    }>;
    microsoftAdminApproval: (expectedOwner?: string) => Promise<{ adminApprovalUrl?: string }>;
    oauthComplete: (b: {
        state: string;
        code: string;
    }) => Promise<{
        mailbox: MailboxDTO;
        created: boolean;
        returnTo: string | null;
    }>;
} = absent;

export interface OrganizerHolder {
    kind: "local" | "cloud" | "unknown";
    displayName: string | null;
    heartbeatAt: string;
    active: boolean;
}

export interface OrganizerPeek {
    state: "none" | "held" | "stopped";
    holders: OrganizerHolder[];
    unreadable: number;
}

/** `GET /screener/waiting/count` — the shape only; the desktop's first run reads it through its own host. */
export interface WaitingCountWire {
  senders: number;
}

/** `GET /screener/unscreened/count` — the shape only; the desktop's first run reads it through its own host. */
export interface OrganizeDecisionCountWire {
  letters: number;
  senders: number;
  total: number;
  complete: boolean;
  max: number;
  mirrored: boolean;
}

export type MailboxTakeover = {
    outcome: "authorized";
    previousReason: string;
} | {
    outcome: "already_organizing";
} | {
    outcome: "disconnected";
};

export type MailboxRelease = {
    outcome: "requested";
} | {
    outcome: "not_organizing";
} | {
    outcome: "disconnected";
};

export const profileImport: {
    candidate: (mailboxId: string) => Promise<ProfileImportCandidateWire>;
    apply: (mailboxId: string, fingerprint: string, signatureReplaces?: string) => Promise<ProfileImportAppliedWire | ProfileImportPendingWire>;
    status: (mailboxId: string, fingerprint: string) => Promise<ProfileImportStatusWire>;
    decline: (mailboxId: string, subject: {
        fingerprint?: string;
        v?: number;
    }) => Promise<{
        dismissed: boolean;
    }>;
} = absent;

export interface MailboxErasure {
    erasing: boolean;
    mailboxId: string;
    messages: number;
    drafts: number;
    draftsUnanchored: number;
    retained: string;
}

export interface ErasureResult {
    erased: boolean;
    accepted?: true;
    usersErased?: number;
    tables?: Record<string, number>;
    retained: string;
    subscription: "none" | "cancelled" | "cancel_failed";
}

export const aiSettings: {
    get: () => Promise<{
        aiEnabled: boolean;
    }>;
    set: (aiEnabled: boolean) => Promise<{
        aiEnabled: boolean;
    }>;
} = absent;

/** `travelled-change.tsx`'s wire shape, restated: this stub imports nothing from the client. */
type ChangeWire = {
    state: "asked" | "applied" | "refused";
    holder: string | null;
    refusal: "unreadable" | "other" | null;
};

export interface ScreeningPreferenceWire {
    ohboxPolicy: "people_only" | "people_and_replied" | null;
    ohboxBar: string | null;
    defaultBar: string;
    impersonationFiling?: boolean;
    pending?: true;
    change?: ChangeWire;
}

export const screeningSettings: {
    get: () => Promise<ScreeningPreferenceWire>;
    set: (body: {
        ohboxPolicy?: ScreeningPreferenceWire["ohboxPolicy"];
        ohboxBar?: string | null;
        impersonationFiling?: boolean;
    }) => Promise<ScreeningPreferenceWire>;
} = absent;

export interface AutoFiledItemWire {
    messageId: string;
    from: string | null;
    subject: string | null;
    to: string;
    filedAt: string;
    why?: "impersonation" | null;
    brand?: string | null;
}

export interface AutoFiledWire {
    items: AutoFiledItemWire[];
    more: boolean;
}

export const screenerAutoFiled: {
    get: () => Promise<AutoFiledWire>;
    undo: (messageIds: readonly string[]) => Promise<{ putBack: string[]; requested: string[] }>;
} = absent;

export interface ScreeningWindowWire {
    baselineAt: string | null;
    dormancyDays: number;
    scope: "window" | "all_time";
    source: "own" | "organizer" | "unread" | "unstated";
    holder: { kind: string | null; name: string | null; since: string | null } | null;
    asOf: string | null;
}

export interface ConsentStateWire {
    faultReports?: boolean;
    faultReportsAsked?: boolean;
    screenerAcknowledgements?: number;
    seedConfirmedAt: string | null;
    screeningResetAt: string | null;
    dormancyDays: number;
    screeningBaselineAt?: string | null;
    autoSuggestAt?: string | null;
    autoActAt?: string | null;
    blockRemoteImagesAt?: string | null;
    blockAutoUnsubscribeAt?: string | null;
    locale?: string | null;
    resurfaceTime?: string | null;
    draftReplies?: boolean;
    counts?: {
        decidedSenders: number;
        activeUndecidedSenders: number;
        dormantUndecidedSenders: number;
    };
    dormancyChange?: ChangeWire;
    signatureChanges?: Record<string, ChangeWire>;
    screeningByMailbox?: Record<string, ScreeningWindowWire>;
}

export interface SeedCandidateWire {
    address: string;
    name: string | null;
    messages: number;
    lastWrittenAt: string | null;
    alreadyDecided: boolean;
}

export interface SeedReviewWire {
    candidates: SeedCandidateWire[];
    excluded: Array<{
        address: string;
        reason: "robot-recipient" | "machine-sent" | "own-address";
    }>;
    scannedMessages: number;
    truncated: boolean;
    readAt?: string;
}

/**
 * WEB PUSH — the browser's subscription plumbing, absent; its absence once BROKE the build.
 * `notification-settings.ts` is shared shell code and imports this name unconditionally, and
 * the alias is the BUNDLER's, not the compiler's — a missing export here is an unresolved
 * import that fails the desktop bundle on every platform while `tsc` resolves the real module
 * and stays green. A typed refusal rather than an answering stub: the desktop tier has no
 * Cloud account and no push service, and `notification-settings.ts` asks `apiConfigured()`
 * before it acts, so nothing here is reached on this build; reaching it anyway throws.
 */
export interface DeviceDTO {
    id: string;
    kind:
        | "web" | "macos"
        | "desktop-linux" | "desktop-macos" | "desktop-windows"
        | "mobile-android" | "mobile-ios"
        | (string & {});
    label: string;
    createdAt: string;
    lastSeenAt: string;
    ip: string;
    current: boolean;
    named?: boolean;
    pushToken: string | null;
}

export interface PairingTokenDTO {
    id: string;
    grant: "invite" | "device-pair";
    label: string;
    createdAt: string;
    expiresAt: string;
    consumedAt: string | null;
    revokedAt: string | null;
    status: "live" | "consumed" | "revoked" | "expired";
}

/**
 * SESSIONS AND PAIRING — the two remaining Cloud surfaces, absent, added BEFORE anything
 * imports them. `push` above was added reactively, after a shared-shell import had already
 * broken the desktop bundle on every platform; these two are the same shape waiting to happen,
 * and the failure mode — an unresolved import at bundle time — is invisible to any typecheck
 * because the alias is the bundler's. `test/no-api-client-census.test.ts` compares the two
 * export sets directly, so the next addition to the real client is a red test, not a release.
 */
export const devices: {
    list: () => Promise<{ items: DeviceDTO[] }>;
    revoke: (id: string) => Promise<void>;
    revokeWebSessions: () => Promise<{ revoked: number }>;
} = absent;

export const pair: {
    mint: (b: { label?: string }) => Promise<{
        id: string; token: string; grant: "invite"; label: string; expiresAt: string;
    }>;
    mintDevice: (b: { label?: string }) => Promise<{
        id: string; token: string; grant: "device-pair"; label: string; expiresAt: string;
    }>;
    list: () => Promise<{ items: PairingTokenDTO[] }>;
    revoke: (id: string) => Promise<void>;
    redeemInvite: (b: { token: string; email: string }) => Promise<{
        grant: "invite"; invite: { code: string; email: string; expiresAt: string };
    }>;
} = absent;

export const push: {
    vapidKey: () => Promise<{
        publicKey: string | null;
    }>;
    subscribe: (endpoint: string, p256dh: string, auth: string) => Promise<{
        id: string;
    }>;
    unsubscribe: (id: string, opts?: { signingOutOf?: string }) => Promise<void>;
} = absent;

export const consent: {
    state: () => Promise<ConsentStateWire>;
    acknowledgeScreener: (acknowledgement: ScreenerAcknowledgement, expectedOwner?: string) => Promise<{
        screenerAcknowledgements: number;
    }>;
    setFaultReports: (enabled: boolean, expectedOwner?: string) => Promise<{ faultReports: boolean; faultReportsAsked: boolean }>;
    setDraftReplies: (draftReplies: boolean, expectedOwner?: string) => Promise<{ draftReplies: boolean }>;
    setAutoSuggest: (enabled: boolean) => Promise<{
        autoSuggestAt: string | null;
        autoActAt?: string | null;
    }>;
    setAutoAct: (enabled: boolean) => Promise<{
        autoActAt: string | null;
    }>;
    setDormancyDays: (days: number | null | undefined, scope?: "window" | "all_time") => Promise<{
        dormancyDays?: number;
        screeningScope?: "window" | "all_time";
    }>;
    setBlockRemoteImages: (blocked: boolean) => Promise<{
        blockRemoteImagesAt: string | null;
    }>;
    setBlockTrackingPixels: (blocked: boolean) => Promise<{
        loadTrackingPixelsAt: string | null;
    }>;
    setBlockAutoUnsubscribe: (blocked: boolean) => Promise<{
        blockAutoUnsubscribeAt: string | null;
    }>;
    setLocale: (locale: string | null) => Promise<string | null>;
    setResurfaceTime: (resurfaceTime: string | null) => Promise<string | null>;
    seedReview: () => Promise<SeedReviewWire>;
    confirmSeed: (addresses: string[], opts?: {
        idempotencyKey?: string;
    }) => Promise<{
        rulesCreated: number;
        contactsCreated: number;
        declined: number;
        skipped: number;
    }>;
    resetPreview: () => Promise<{
        unmoved: Array<{
            folder: string;
            messages: number;
            observed: number;
        }>;
    }>;
    reset: () => Promise<{
        rulesDeleted: number;
        contactsDeleted: number;
        screenerSuggestionsDeleted: number;
        learningSignalsDeleted: number;
        unmoved: Array<{
            folder: string;
            messages: number;
            observed: number;
        }>;
    }>;
} = absent;

type AwayRead = AnswerOf<"GET /away-responder">;

export interface AwayResponderWire {
    enabled: AwayRead["enabled"];
    body: AwayRead["body"];
    startsAt: AwayRead["startsAt"];
    endsAt: AwayRead["endsAt"];
    audience: AwayRead["audience"];
    throttle: AwayRead["throttle"];
    piles: AwayRead["piles"];
    updatedAt: AwayRead["updatedAt"];
    change?: NonNullable<AwayRead["change"]>;
}
export type AwayResponderSaveWire = AwayResponderSaveReading;

export interface AwayTransport {
    state: () => Promise<AwayResponderWire>;
    save: (next: Omit<AwayResponderWire, "updatedAt">) => Promise<AwayResponderSaveWire>;
}

export const away: {
    state: () => Promise<AwayRead>;
    save: (next: AwayResponderEdit) => Promise<AnswerOf<"PUT /away-responder">>;
} = absent;

export type AccountAccess = {
    metered: false;
} | {
    metered: true;
    canAddMailbox: boolean;
    mailboxes: number | null;
};

export const account: {
    erase: () => Promise<ErasureResult>;
    access: () => Promise<AccountAccess>;
    manageLink: (opts?: {
        lang?: "de" | "en";
        plan?: "solo" | "plus" | "pro";
        interval?: "month" | "year";
    }) => Promise<{
        url: string;
    } | null>;
} = absent;

export const privacy: {
    loadRemote: (messageId: string) => Promise<{
        remoteContent: string;
    }>;
} = absent;

export interface ScreenerWireItem {
    id: string;
    messageId: string;
    sender: {
        name: string | null;
        address: string;
    };
    subject: string;
    snippet: string;
    receivedAt: string;
    aiSuggestion: {
        decision: "yes" | "no" | "hold";
        confidence: number;
        rationale: string;
        failed?: true;
        /** Which fact ohmail checked decided this; the brand and the count it interpolates. */
        reasonCode?: string;
        reasonBrand?: string;
        reasonCount?: number;
    } | null;
}

export interface ScreenerWirePage {
    items: ScreenerWireItem[];
    nextCursor: string | null;
    suggestable: {
        senders: string[];
        maxPerRequest: number;
    };
}

export type ScreenerSkipReason =
  | "not_held" | "out_of_credits" | "over_quote" | "spend_unavailable" | "model_unavailable" | "model_declined" | "attempts_exhausted";

export interface ScreenerSuggestWire {
    dryRun: boolean;
    requested: number;
    quoted: number;
    quotedCredits?: number;
    quoteGrant?: import("@ohmail/wire").ScreenerQuoteGrant;
    charged: number;
    stopped?: "out_of_credits" | "over_quote" | "spend_unavailable";
    deferred?: true;
    remainingCredits?: number;
    suggestions: Array<{
        sender: string;
        messageId: string;
        decision: "yes" | "no" | "hold";
        destination?: string;
        spam?: boolean;
        confidence: number;
        rationale: string;
        /** Which fact ohmail checked decided this; the brand and the count it interpolates. */
        reasonCode?: string;
        reasonBrand?: string;
        reasonCount?: number;
    }>;
    skipped: Array<{
        sender: string;
        reason: ScreenerSkipReason;
    }>;
}

export const screener: {
    list: (opts?: {
        limit?: number;
        cursor?: string;
    }) => Promise<ScreenerWirePage>;
    suggest: (senders: string[], opts?: {
        dryRun?: boolean;
        idempotencyKey?: string;
        maxCredits?: number;
        quoteGrant?: string;
        automatic?: boolean;
    }) => Promise<ScreenerSuggestWire>;
    junkList: (opts?: {
        cursor?: string;
    }) => Promise<JunkPageWire>;
    junkBody: (mailboxId: string, uid: number, uidValidity: string) => Promise<{
        subject: string;
        text: string;
    }>;
    junkRescue: (mailboxId: string, uid: number, uidValidity: string, opts?: {
        allow?: { sender: string; pressedMsAgo?: number };
    }) => Promise<JunkRescueWire>;
    junkSearch: (q: string, cursor?: string) => Promise<JunkSearchWire>;
    junkSweepPreview: () => Promise<JunkSweepWire>;
    junkSweepRequest: (confirmation: string) => Promise<JunkSweepWire>;
} = absent;

export interface JunkRescueWire {
    status: "queued";
    rescueId: string;
    allowed?: { disabledRuleIds: string[]; createdRuleId: string | null };
}

export interface JunkSearchWire {
    nextCursor?: string | null;
    mailboxes: JunkMailboxWire[];
    items: JunkItemWire[];
    truncated: boolean;
}

export interface JunkSweepMailboxWire {
    id: string;
    address: string;
    candidates: number;
    hasJunkFolder: boolean;
    pending: boolean;
}

export interface JunkSweepWire {
    mailboxes: JunkSweepMailboxWire[];
    movable: number;
    pending: boolean;
    confirmationRequired?: boolean;
    confirmation?: string;
    held?: {
        ids: string[];
        truncated: boolean;
    };
}

export interface JunkItemWire {
    mailboxId: string;
    uid: number;
    uidValidity: string;
    subject: string;
    place?: string;
    from: {
        name: string | null;
        address: string;
    };
    date: string | null;
    messageIdHeader: string | null;
    seen: boolean;
    origin: "verdict" | "provider";
    rescue?: "queued" | "refused";
    rescueId?: string;
}

export interface JunkMailboxWire {
    id: string;
    address: string;
    window: "ok" | "no_junk_folder" | "unreachable" | "pending";
    reset?: boolean;
}

export interface JunkPageWire {
    mailboxes: JunkMailboxWire[];
    items: JunkItemWire[];
    nextCursor: string | null;
}

/**
 * The live Trash window's shapes and its two reads. `vite.config.ts` aliases the real module to
 * this one, so a name missing here is an unresolved import and the desktop bundle fails to build
 * on every platform — `test/no-api-client-census.test.ts` compares the two files' export names.
 * The desktop reaches its own local engine and has no Cloud door for these routes, so the value
 * export refuses like every other one here.
 */
export const trashWindow: {
    list: (opts?: { cursor?: string }) => Promise<TrashWindowPageWire>;
    body: (mailboxId: string, uid: number, uidValidity: string) => Promise<{
        subject: string;
        text: string;
    }>;
} = absent;

export interface TrashWindowItemWire {
    mailboxId: string;
    uid: number;
    uidValidity: string;
    subject: string;
    from: { name: string | null; address: string };
    date: string | null;
    messageIdHeader: string | null;
    seen: boolean;
    origin: "ohmail" | "provider";
}

export interface TrashWindowMailboxWire {
    id: string;
    address: string;
    window: "ok" | "no_trash_folder" | "unreachable";
    reset?: boolean;
}

export interface TrashWindowPageWire {
    mailboxes: TrashWindowMailboxWire[];
    items: TrashWindowItemWire[];
    nextCursor: string | null;
}

export interface PublicKeyCredentialCreationOptionsJSON {
    challenge: string;
    rp: {
        id?: string;
        name: string;
    };
    user: {
        id: string;
        name: string;
        displayName: string;
    };
    pubKeyCredParams: Array<{
        type: "public-key";
        alg: number;
    }>;
    timeout?: number;
    excludeCredentials?: Array<{
        id: string;
        type: "public-key";
        transports?: string[];
    }>;
    authenticatorSelection?: Record<string, unknown>;
    attestation?: string;
}

export interface PublicKeyCredentialRequestOptionsJSON {
    challenge: string;
    timeout?: number;
    rpId?: string;
    allowCredentials?: Array<{
        id: string;
        type: "public-key";
        transports?: string[];
    }>;
    userVerification?: string;
}

export const webauthnAvailable: () => boolean = absent;

export const createPasskey: (options: PublicKeyCredentialCreationOptionsJSON) => Promise<unknown> = absent;

export const assertPasskey: (options: PublicKeyCredentialRequestOptionsJSON) => Promise<unknown> = absent;

/**
 * THE ACCESS REFUSAL'S SURFACE — two protocol constants, the facts type, and a subscription.
 *
 * The constants carry their real VALUES: they are what the server answers, not a way to reach it,
 * and a consumer comparing against a refusing stand-in would silently never match. The
 * subscription ANSWERS rather than refuses, on this file's own rule for `apiConfigured`: the
 * shell subscribes in an effect at mount, so a refusal here is a crash on first render. Nothing
 * in this build can raise one — there is no Cloud client to meet a 402 — so the sink is never
 * called and the unsubscribe is a no-op.
 */
export const ACCESS_REFUSED_STATUS = 402;
export const ACCESS_REFUSED_CODE = "subscription_required";

/**
 * The confirmation page's shape, mirrored so shared `shell/` code resolves the name. The desktop
 * serves no Cloud authorization ceremony at all — there is nothing here to fill this in.
 */
export interface AuthorizeRequestDTO {
    clientId: string;
    redirectUri: string;
    scope: string;
    address: string;
    expiresIn: number;
}

export interface DesktopApprovalDTO {
    scope?: "calendar";
    proofReturn?: string;
    stepUpRequired?: boolean;
    totpProof?: string;
    legacyApproval?: boolean;
    browserCodeAvailable?: boolean;
    bindingRequired?: boolean;
    confirmedElsewhere?: boolean;
    browserCodePending?: boolean;
    browserCode?: string;
    codeRequired?: boolean;
    label: string;
    platform: string;
    requestedAt: string;
    ipClass: string;
    network?: "same" | "different" | "unknown";
    expiresIn: number;
    approved: boolean;
}

/**
 * Where an account stands with the service, mirrored so shared `shell/` code resolves the name.
 * A standalone install has no hosted account, so nothing here ever holds one.
 */
export interface AccountLifecycle {
    state: "trialing" | "grace" | "past_due" | "active" | "closed" | "erased";
    closedReason: null | "trial_ended" | "canceled" | "unpaid" | "suspended";
    graceUntil?: string | null;
    trialEndsAt?: string | null;
    closedAt?: string | null;
    erasureAt?: string | null;
    erasedAt?: string | null;
    formerlyPaid?: boolean;
}

/**
 * ANSWERS rather than refuses, on this file's own rule: it is a pure narrowing with no door
 * behind it, and a surface that calls it on this build is asking about a lifecycle that cannot
 * exist. `undefined` is the same word the real client uses for "nothing said", so a caller
 * reaching this takes the branch it would take against an older server.
 */
export function lifecycleOf(_value: unknown): AccountLifecycle | undefined {
    return undefined;
}

export interface AccessRefusedFacts {
    reason: "payment_required" | "suspended";
    manageUrl?: string;
    lifecycle?: AccountLifecycle;
    exportPath?: string;
}

export function onAccessRefused(_sink: (facts: AccessRefusedFacts) => void): () => void {
    return () => {};
}

/**
 * THE ACCESS FEED, answered on this file's own rule: a standalone install has no hosted account,
 * so there is never an answer to hold. The shared strip subscribes at first render, and a refusal
 * there would be a crash; no answer is the branch it takes before any account has been read.
 */
export interface AccessFeed {
    owner: string | null;
    answer: AccountAccess;
    caughtUp: { since: string } | null;
    at: number;
}

export function accessFeedFor(_owner: string | null): AccessFeed | null {
    return null;
}

export function onAccessFeed(_listener: () => void): () => void {
    return () => {};
}

export function putAwayCatchUp(_owner: string | null): void {}

/**
 * THE REUSE FEED, answered on the access feed's rule: no hosted account here, so no sweep to tell.
 * The desktop window reads its account's sweeps over the bridge instead (`DesktopSubscription.tsx`).
 */
export interface ReuseSweep {
    id: string;
    at: string;
    client: string | null;
}

export function factorsFor(_owner: string | null): undefined {
    return undefined;
}

export function reuseFeedFor(_owner: string | null): readonly ReuseSweep[] | null {
    return null;
}

export function onReuseFeed(_listener: () => void): () => void {
    return () => {};
}

export const messageOf: (err: unknown) => string = absent;

export const codeOf: (err: unknown) => string = absent;

export {};
