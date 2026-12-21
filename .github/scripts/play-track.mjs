// Production uses a fresh edit after the read-only probe. Google checks write access on update.
const codePattern = /^[1-9]\d*$/;
const validCode = code => typeof code === "string" && codePattern.test(code);
function check(ok, reason) {
  if (!ok) throw new TrackError(reason);
}
export class TrackError extends Error {}

function checkedNotes(notes) {
  check(Array.isArray(notes) && notes.length === 2, "Supply both store languages.");
  return ["en-US", "de-DE"].map(language => {
    const text = notes.find(n => n?.language === language)?.text;
    check(typeof text === "string" && text.trim() && Array.from(text).length <= 500 &&
      !/#[0-9]+|\b[A-Z]{2,}-\d+|\b(?:scratchpad|dispatcher|worktree|lane|changelog\.d)\b|@|https?:/i.test(text),
    "Check store notes for length, language and public wording.");
    return { language, text: text.trim() };
  });
}

async function edit(api, base, work) {
  const { id } = await api("Open edit", "POST", base, "{}", "application/json");
  check(typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id), "Invalid Play edit.");
  const path = base + "/" + id;
  let committed = false;
  try {
    if (await work(path)) {
      await api("Commit release", "POST", path + ":commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW");
      committed = true;
    }
  } finally {
    if (!committed) await api("Discard edit", "DELETE", path);
  }
  return committed;
}

function validateTracks(tracks, code) {
  check(Array.isArray(tracks), "No Play tracks returned.");
  for (const track of tracks) {
    for (const release of track.releases ?? []) {
      check(Array.isArray(release.versionCodes) && release.versionCodes.length &&
        release.versionCodes.every(c => validCode(c) && BigInt(c) <= BigInt(code)),
      "Newer or unverifiable release on Play.");
    }
  }
  const one = name => {
    const matches = tracks.filter(t => t.track === name);
    check(matches.length === 1 && matches[0].releases?.length, "Expected an active " + name + " track.");
    return matches[0].releases;
  };
  const internal = one("internal");
  check(internal.length === 1 && internal[0].status === "completed" &&
    internal[0].versionCodes.length === 1 && internal[0].versionCodes[0] === code,
  "The requested build is not the active internal release.");
  return { internal, production: one("production") };
}

function localized(release, notes) {
  const existing = release.releaseNotes ?? [];
  const others = existing.filter(item => !notes.some(n => n.language === item.language));
  return [...others, ...notes];
}

export async function manageTrack(api, mode, code, input, packageName = "app.ohmail") {
  const base = "/androidpublisher/v3/applications/" + packageName + "/edits";
  check(["probe", "notes", "complete"].includes(mode), "Unknown Play operation.");
  const notes = mode === "probe" ? null : checkedNotes(input);
  if (notes) check(validCode(code), "Invalid version code.");
  if (mode !== "notes") {
    await edit(api, base, async path => {
      const track = await api("Read production", "GET", path + "/tracks/production");
      check(track.track === "production", "Unexpected production track.");
    });
    console.log("Play production read allowed. Probe edit deleted. Write permission unverified.");
  }
  if (!notes) return;

  const committed = await edit(api, base, async path => {
    const { tracks } = await api("Read tracks", "GET", path + "/tracks");
    const { internal, production } = validateTracks(tracks, code);
    const { bundles } = await api("Read bundles", "GET", path + "/bundles");
    check(Array.isArray(bundles) && bundles.every(b => validCode(String(b.versionCode)) &&
      BigInt(b.versionCode) <= BigInt(code)), "Newer or unverifiable bundle on Play.");
    const updates = [];
    const plan = (track, before, after) => {
      if (JSON.stringify(before) !== JSON.stringify(after)) updates.push({ track, releases: after });
    };
    plan("internal", internal, [{ ...internal[0], releaseNotes: localized(internal[0], notes) }]);
    if (mode === "complete") {
      check(production.every(r => ["completed", "inProgress"].includes(r.status) && !r.countryTargeting) &&
        production.filter(r => r.status === "inProgress").length <= 1,
      "Production is halted, targeted or has conflicting releases.");
      const current = production.find(r => r.versionCodes.includes(code));
      if (current?.status === "completed") {
        check(production.length === 1 && current.versionCodes.length === 1, "Conflicting production versions.");
        plan("production", production, [{ ...current, releaseNotes: localized(current, notes) }]);
      } else {
        plan("production", production, [{ versionCodes: [code], status: "completed", releaseNotes: notes }]);
      }
    }
    for (const update of updates) {
      const result = await api("Update " + update.track, "PUT", path + "/tracks/" + update.track,
        JSON.stringify(update), "application/json");
      const [r] = result.releases ?? [];
      check(result.track === update.track && result.releases?.length === 1 && r.status === "completed" &&
        r.versionCodes?.length === 1 && r.versionCodes[0] === code && r.userFraction == null &&
        notes.every(n => r.releaseNotes?.some(x => x.language === n.language && x.text === n.text)),
      "Play returned a different release or notes.");
    }
    return updates.length > 0;
  });
  console.log("Play " + (committed ? "committed" : "already matches") + " Android version " + code +
    (mode === "complete" ? " on internal and production at 100%." : " on internal testing."));
}
