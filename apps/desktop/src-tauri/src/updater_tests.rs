//! The updater's biting tests — the deliverable, not the feature.
//!
//! An updater fetches and runs new code, so the two failures that matter are a
//! TAMPERED payload being installed and a DOWNGRADE being installed. Both are
//! proven here by watching the refusal happen, not by trusting that a library
//! would refuse: a guard nobody has seen go red is not evidence.
//!
//! `tampered_payload_is_refused` reproduces exactly what `tauri-plugin-updater`
//! does at download time — unwrap tauri's base64 envelope, hand the inner
//! minisign bytes to `minisign-verify`, verify against the SAME public key that
//! ships in `tauri.conf.json` — over a committed fixture signed with the SAME
//! private key now held in `~/.ohmail/secrets.env`. It exercises the signature
//! layer and the real key material; it does not drive the plugin's HTTP path.
//!
//! `downgrade_is_refused` drives `should_offer`, the version gate the install
//! path actually calls, table-driven across the boundary cases.
//!
//! A downgrade guard is only as good as the version it is handed, and `latest.json`
//! is unsigned — so the group under `signed_release` proves where that version comes
//! from. `versioned_signature_carries_the_version_and_still_verifies_the_payload`
//! signs the same fixture bytes under the name the release pipeline now uses;
//! `forged_version_claim_is_refused` edits the version claim inside the signature and
//! watches verification refuse, which is the property the guard rests on;
//! `a_payload_with_no_signed_version_is_not_offered` pins what happens to every
//! artifact signed before 0.13.3.

//! The flow's own tests are below the two above: the update UI is one menu item and one dialog,
//! and both of them read a pure value (`Flow`), so what a person is shown — and, more importantly,
//! what they are NOT shown twice — is something these drive directly.

use super::{
    classify, device_pair, error_class, install_kind, log_check, log_offer, log_verdict, menu_text,
    mount_entry_at, parse_mount_line, path_is_system, refusal_is_unverifiable, report,
    running_image, should_install, should_offer, signed_release, AppImage, Check, CheckResult,
    Facts, Flow, ImageEnv, InstallKind, MountEntry, Os, Press, Signal, Stage, Verdict, WROTE,
};
use base64::Engine as _;
use std::fs;
use std::path::PathBuf;

const BASE64: base64::engine::general_purpose::GeneralPurpose = base64::engine::general_purpose::STANDARD;

fn manifest_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn fixtures_dir() -> PathBuf {
    manifest_dir().join("../test/fixtures/updater")
}

/// The public key exactly as the client trusts it: read from the shipped
/// `tauri.conf.json` so the test breaks if the committed key is ever changed
/// without re-signing the fixture. Same targeted scan as `build.rs`.
fn shipped_pubkey() -> String {
    let conf = fs::read_to_string(manifest_dir().join("tauri.conf.json")).unwrap();
    let needle = "\"pubkey\"";
    let start = conf.find(needle).unwrap() + needle.len();
    let rest = &conf[start..];
    let colon = rest.find(':').unwrap();
    let after = &rest[colon + 1..];
    let open = after.find('"').unwrap();
    let value = &after[open + 1..];
    let close = value.find('"').unwrap();
    value[..close].to_string()
}

/// tauri wraps both the public key and the signature as base64 over the whole
/// minisign file text; unwrap that and parse the minisign content.
fn minisign_public_key() -> minisign_verify::PublicKey {
    let text = String::from_utf8(BASE64.decode(shipped_pubkey().trim()).unwrap()).unwrap();
    minisign_verify::PublicKey::decode(&text).unwrap()
}

fn minisign_signature(sig_b64: &str) -> minisign_verify::Signature {
    let text = String::from_utf8(BASE64.decode(sig_b64.trim()).unwrap()).unwrap();
    minisign_verify::Signature::decode(&text).unwrap()
}

#[test]
fn valid_payload_is_accepted() {
    // The positive control. If this cannot pass, the negative result below
    // proves nothing — it might be refusing everything.
    let pk = minisign_public_key();
    let payload = fs::read(fixtures_dir().join("payload.bin")).unwrap();
    let sig_b64 = fs::read_to_string(fixtures_dir().join("payload.bin.sig")).unwrap();
    let sig = minisign_signature(&sig_b64);

    assert!(
        pk.verify(&payload, &sig, true).is_ok(),
        "the committed signature must verify against the shipped public key — \
         if it does not, the pubkey in tauri.conf.json and the fixture signature disagree"
    );
}

#[test]
fn tampered_payload_is_refused() {
    // Sign an archive, corrupt one byte, watch the verification refuse. This is
    // the RCE surface: a payload that does not match its signature must never be
    // accepted for install.
    let pk = minisign_public_key();
    let payload = fs::read(fixtures_dir().join("payload.bin")).unwrap();
    let sig_b64 = fs::read_to_string(fixtures_dir().join("payload.bin.sig")).unwrap();
    let sig = minisign_signature(&sig_b64);

    // One byte, flipped — the smallest possible tamper.
    let mut tampered = payload.clone();
    tampered[0] ^= 0x01;
    assert_ne!(tampered, payload, "the tamper must actually change the bytes");

    assert!(
        pk.verify(&tampered, &sig, true).is_err(),
        "a one-byte-tampered payload MUST be refused — the updater would otherwise \
         install whatever a MITM or a compromised feed served"
    );
}

#[test]
fn downgrade_is_refused() {
    // The version gate `run` applies before it will fetch, let alone install, anything.
    // Table-driven across the boundary cases; bare semver, no `-preview` left to
    // make the ordering subtle.
    let cases: &[(&str, &str, bool)] = &[
        // installed, candidate, may we offer it?
        ("0.5.0", "0.5.0", false), // the same release — never an update
        ("0.5.0", "0.5.1", true),  // patch newer
        ("0.5.0", "0.6.0", true),  // minor newer
        ("0.5.0", "1.0.0", true),  // major newer
        ("0.6.0", "0.5.0", false), // a downgrade — refused
        ("0.5.1", "0.5.0", false), // a patch downgrade — refused
        ("1.0.0", "0.9.9", false), // a major downgrade — refused
    ];
    for &(installed, candidate, expected) in cases {
        let got = should_offer(
            &semver::Version::parse(installed).unwrap(),
            &semver::Version::parse(candidate).unwrap(),
        );
        assert_eq!(
            got, expected,
            "should_offer(installed={installed}, candidate={candidate}) expected {expected}"
        );
    }
}

// ─── THE FEED'S VERSION CLAIM IS NOT THE ONE THE GUARD USES ──────────────────────────
//
// `downgrade_is_refused` above proves the COMPARISON. These prove the thing that makes
// the comparison worth anything: that the version fed into it comes from signed material,
// so a feed writer holding no key cannot choose it.

/// The committed fixture signed the way `release-feeds.yml` signs — `<version>@<asset>`.
fn versioned_sig_b64() -> String {
    fs::read_to_string(fixtures_dir().join("payload-versioned.bin.sig")).unwrap()
}

#[test]
fn versioned_signature_carries_the_version_and_still_verifies_the_payload() {
    // The positive control, and it is doing two jobs at once. The fixture was signed with
    // the REAL release key over the SAME payload bytes as `payload.bin.sig`, under the
    // name `0.13.3@ohmail-linux-x86_64.AppImage`. So this asserts both halves of the
    // pipeline change: putting a version in the signed name does not disturb the payload
    // signature, and the version comes back out.
    let pk = minisign_public_key();
    let payload = fs::read(fixtures_dir().join("payload.bin")).unwrap();
    let sig_b64 = versioned_sig_b64();
    let sig = minisign_signature(&sig_b64);
    assert!(
        pk.verify(&payload, &sig, true).is_ok(),
        "a versioned signing name must not change what the signature says about the bytes"
    );

    let signed = signed_release(&sig_b64).expect("the signed name must yield a version");
    assert_eq!(signed.version, semver::Version::parse("0.13.3").unwrap());
    assert_eq!(signed.asset, "ohmail-linux-x86_64.AppImage");
}

#[test]
fn forged_version_claim_is_refused() {
    // THE LOAD-BEARING ONE. `signed_release` does not verify anything and runs before
    // `download`, so the reason a forged version claim cannot reach an install is that
    // minisign's global signature covers the trusted comment. Watch that refusal.
    //
    // Editing the trusted comment is exactly what an attacker who wanted to keep a
    // genuine old payload while claiming a new version would have to do.
    let pk = minisign_public_key();
    let payload = fs::read(fixtures_dir().join("payload.bin")).unwrap();

    let text = String::from_utf8(BASE64.decode(versioned_sig_b64().trim()).unwrap()).unwrap();
    assert!(
        text.contains("file:0.13.3@"),
        "the fixture must carry the version being forged away, or this proves nothing"
    );
    let forged = text.replace("file:0.13.3@", "file:99.0.0@");
    let forged_b64 = BASE64.encode(forged.as_bytes());

    // The forgery does what the attacker wanted: the guard now reads 99.0.0. So the guard
    // alone would let it through, which is precisely why the next assertion is the one
    // that matters.
    let signed = signed_release(&forged_b64).expect("the forged name still parses");
    assert_eq!(
        signed.version,
        semver::Version::parse("99.0.0").unwrap(),
        "the edit must actually change what the guard reads"
    );

    let sig = minisign_signature(&forged_b64);
    assert!(
        pk.verify(&payload, &sig, true).is_err(),
        "a trusted comment edited to claim a different version MUST fail verification — \
         the version is signed metadata or the downgrade guard is decoration"
    );

    // WHICH comment, precisely. minisign covers the TRUSTED comment in its global
    // signature and leaves the untrusted one out, so editing the untrusted line changes
    // nothing and must still verify. Without this the assertion above would also pass if
    // verification simply broke on any edit anywhere, which would prove nothing about
    // where a release may put a fact an attacker cannot move.
    let relabelled = text.replace(
        "untrusted comment: signature from tauri secret key",
        "untrusted comment: anything at all",
    );
    assert_ne!(relabelled, text, "the untrusted comment must actually have changed");
    let sig = minisign_signature(&BASE64.encode(relabelled.as_bytes()));
    assert!(
        pk.verify(&payload, &sig, true).is_ok(),
        "the UNTRUSTED comment is not covered by the signature — if editing it breaks \
         verification, this test is not measuring what it claims to"
    );
}

#[test]
fn a_forged_untrusted_comment_cannot_move_the_version() {
    // THE ONE THAT CAUGHT A REAL HOLE IN THIS GUARD. A minisign signature file has four
    // lines and only lines 1-3 are signed; line 0, the UNTRUSTED comment, is covered by
    // nothing and anyone may rewrite it. `signed_release` originally scanned for the first
    // line beginning `trusted comment: `, so writing that prefix into LINE 0 made it read
    // an attacker's version — while the signature still verified, because
    // `Signature::decode` reads the real comment at line 2 positionally and never looks at
    // line 0.
    //
    // The fixture is a genuine signature over `payload.bin` with line 0 replaced. It MUST
    // still verify: a fixture that failed verification would prove nothing, because the
    // whole danger is that this passes every signature check there is.
    let pk = minisign_public_key();
    let payload = fs::read(fixtures_dir().join("payload.bin")).unwrap();
    let forged_b64 = fs::read_to_string(fixtures_dir().join("payload-forged-untrusted.bin.sig")).unwrap();

    let text = String::from_utf8(BASE64.decode(forged_b64.trim()).unwrap()).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert!(
        lines[0].starts_with("trusted comment: ") && lines[0].contains("99.0.0@"),
        "line 0 must carry the forged claim, or this test is not measuring the hole"
    );
    assert!(
        lines[2].starts_with("trusted comment: ") && lines[2].contains("0.13.3@"),
        "line 2 must still carry the real, signed claim"
    );

    assert!(
        pk.verify(&payload, &minisign_signature(&forged_b64), true).is_ok(),
        "the forged fixture MUST still verify — the untrusted comment is not signed, which \
         is exactly why reading it is unsafe and why `download` cannot catch this"
    );

    // And the version read is the SIGNED one, from line 2.
    let signed = signed_release(&forged_b64).expect("line 2 still yields a version");
    assert_eq!(
        signed.version,
        semver::Version::parse("0.13.3").unwrap(),
        "the version must come from the signed line, never from the rewritable one"
    );

    // Which makes the whole thing a refusal: the feed advertises what it forged into line 0,
    // and the signed line disagrees.
    assert_eq!(
        should_install("0.9.0", "99.0.0", &forged_b64, ASSET),
        None,
        "a signature whose untrusted comment claims 99.0.0 must install nothing"
    );
}

#[test]
fn a_payload_with_no_signed_version_is_not_offered() {
    // Every release up to and including 0.13.2 was signed under its bare asset name, so
    // there is no version in the trusted comment. `None` is the honest answer, and `run`
    // treats `None` as nothing-to-offer: bytes this client cannot establish a version for
    // are not installed. `payload.bin.sig` IS such a signature — `file:payload.bin`.
    let legacy = fs::read_to_string(fixtures_dir().join("payload.bin.sig")).unwrap();
    let text = String::from_utf8(BASE64.decode(legacy.trim()).unwrap()).unwrap();
    assert!(
        text.contains("file:payload.bin"),
        "this fixture is standing in for a pre-0.13.3 signature; it must be unversioned"
    );
    assert!(
        signed_release(&legacy).is_none(),
        "an artifact signed without a version must not yield one"
    );
}

#[test]
fn only_a_well_formed_signed_name_yields_a_version() {
    // The parser's whole surface, and every case that must NOT produce a version — a
    // guard that returns a version for malformed input would hand `should_offer` a number
    // an attacker chose.
    let sig = |trusted: &str| {
        let text = format!(
            "untrusted comment: signature from tauri secret key\n\
             RURV2NTwoaEoMQ==\n\
             trusted comment: {trusted}\n\
             zKhvIlGHWG3x67M80tyVDQ==\n"
        );
        BASE64.encode(text.as_bytes())
    };

    let cases: &[(&str, Option<(&str, &str)>)] = &[
        // The shape the pipeline emits.
        (
            "timestamp:1788240000\tfile:0.13.3@ohmail-linux-x86_64.AppImage",
            Some(("0.13.3", "ohmail-linux-x86_64.AppImage")),
        ),
        // Field order is not relied on: `file:` is found, not indexed.
        (
            "file:1.2.3@ohmail.app.tar.gz\ttimestamp:1788240000",
            Some(("1.2.3", "ohmail.app.tar.gz")),
        ),
        // An asset name containing an `@` cannot move where the version is read from —
        // `split_once`, so the FIRST `@` is the separator and the rest is the asset.
        (
            "timestamp:1\tfile:2.0.0@odd@name.AppImage",
            Some(("2.0.0", "odd@name.AppImage")),
        ),
        // Unversioned: every release through 0.13.2.
        ("timestamp:1\tfile:ohmail-linux-x86_64.AppImage", None),
        // A version that is not semver.
        ("timestamp:1\tfile:latest@ohmail-linux-x86_64.AppImage", None),
        // Almost-semver, which is the interesting near-miss: two components, not three.
        ("timestamp:1\tfile:0.13@ohmail-linux-x86_64.AppImage", None),
        // A version with nothing after the separator names no artifact.
        ("timestamp:1\tfile:0.13.3@", None),
        // No `file:` field at all.
        ("timestamp:1788240000", None),
        // The separator without a version in front of it.
        ("timestamp:1\tfile:@ohmail-linux-x86_64.AppImage", None),
    ];

    for &(trusted, expected) in cases {
        let got = signed_release(&sig(trusted));
        match expected {
            Some((version, asset)) => {
                let got = got.unwrap_or_else(|| panic!("expected a version from {trusted:?}"));
                assert_eq!(got.version, semver::Version::parse(version).unwrap(), "{trusted:?}");
                assert_eq!(got.asset, asset, "{trusted:?}");
            }
            None => assert!(got.is_none(), "{trusted:?} must not yield a version, got {got:?}"),
        }
    }

    // And the envelope itself: anything that is not base64 of minisign text is refused
    // rather than panicking. `run` calls this on a string a feed supplied. The last two are
    // truncated files — a positional read must run out of lines rather than index past them.
    for junk in [
        "",
        "not base64!!",
        "aGVsbG8=",                                          // "hello" — one line
        "dW50cnVzdGVkIGNvbW1lbnQ6IHgK",                      // just the untrusted comment
        "dW50cnVzdGVkIGNvbW1lbnQ6IHgKUlVSVjJOVHdvYUVvTVE9PQo=", // two lines, no comment
    ] {
        assert!(signed_release(junk).is_none(), "{junk:?} must not yield a version");
    }

    // LINE 0 IS NEVER READ, at the parser level. `a_forged_untrusted_comment_cannot_move_the
    // _version` proves it on a real signature that still verifies; this proves the parser
    // ignores the line even when line 2 offers nothing, so the answer is None rather than
    // the forged claim.
    let forged_line_0 = BASE64.encode(
        "trusted comment: timestamp:1\tfile:99.0.0@ohmail-linux-x86_64.AppImage\n\
         RURV2NTwoaEoMQ==\n\
         trusted comment: timestamp:1\tfile:ohmail-linux-x86_64.AppImage\n\
         zKhvIlGHWG3x67M80tyVDQ==\n"
            .as_bytes(),
    );
    assert!(
        signed_release(&forged_line_0).is_none(),
        "a trusted-comment prefix in line 0 must be ignored — line 2 is the signed one, and \
         here it carries no version"
    );
}

/// A signature envelope whose trusted comment names `version` — the same shape the
/// release pipeline produces, minus a valid key, because `should_install` reads the name
/// and `download` is what checks the key.
/// The asset both `signed_as` and the committed fixtures are signed for.
const ASSET: &str = "ohmail-linux-x86_64.AppImage";

fn signed_as(version: &str) -> String {
    let text = format!(
        "untrusted comment: signature from tauri secret key\n\
         RURV2NTwoaEoMQ==\n\
         trusted comment: timestamp:1788240000\tfile:{version}@ohmail-linux-x86_64.AppImage\n\
         zKhvIlGHWG3x67M80tyVDQ==\n"
    );
    BASE64.encode(text.as_bytes())
}

#[test]
fn the_advertised_version_must_equal_the_signed_one() {
    // `should_install` IS the decision `run` makes — driven here, not restated. `advertised`
    // is the feed's claim, which an actor who can write the feed chooses freely; `signed` is
    // what the key vouches for.
    let cases: &[(&str, &str, &str, Option<&str>)] = &[
        // installed, advertised, signed, the version installed (None = offer nothing)
        ("0.13.3", "0.13.4", "0.13.4", Some("0.13.4")), // an honest update
        ("0.13.3", "0.13.3", "0.13.3", None),           // the release already installed
        ("0.13.3", "0.13.4", "0.13.2", None),           // an old payload sold as a new one
        ("0.13.3", "0.13.2", "0.13.4", None),           // inconsistent the other way
        ("0.13.3", "1.0.0", "1.0.0", Some("1.0.0")),    // a major, consistently claimed
        ("1.0.0", "1.0.0", "1.0.0", None),              // a reinstall
    ];
    for &(installed, advertised, signed, expected) in cases {
        let got = should_install(installed, advertised, &signed_as(signed), ASSET);
        let expected = expected.map(|v| semver::Version::parse(v).unwrap());
        assert_eq!(
            got, expected,
            "installed={installed} advertised={advertised} signed={signed}"
        );
    }

    // Unparseable versions refuse rather than fall through to an install.
    assert_eq!(should_install("0.13.3", "not-a-version", &signed_as("0.13.4"), ASSET), None);
    assert_eq!(should_install("not-a-version", "0.13.4", &signed_as("0.13.4"), ASSET), None);
    // And a payload with no signed version at all — every release through 0.13.2.
    assert_eq!(should_install("0.13.3", "0.13.4", &BASE64.encode(
        "untrusted comment: x\nRURV2NTwoaEoMQ==\ntrusted comment: timestamp:1\tfile:ohmail-linux-x86_64.AppImage\nzKhvIlGHWG3x67M80tyVDQ==\n"
    ), ASSET), None);
}

#[test]
fn a_payload_for_another_platform_is_refused() {
    // THE OTHER UNSIGNED MAPPING. Which platform key points at which url is exactly as
    // unsigned as the version was, so a feed writer holding no key can point `linux-x86_64`
    // at the genuine, genuinely-signed `linux-aarch64` AppImage of the same release. Every
    // version check above passes: advertised equals signed, and it is newer.
    let arm = format!(
        "untrusted comment: signature from tauri secret key\n\
         RURV2NTwoaEoMQ==\n\
         trusted comment: timestamp:1788240000\tfile:0.13.4@ohmail-linux-aarch64.AppImage\n\
         zKhvIlGHWG3x67M80tyVDQ==\n"
    );
    let arm_b64 = BASE64.encode(arm.as_bytes());

    // The version half is entirely happy with it, which is the point of asserting it here.
    let signed = signed_release(&arm_b64).unwrap();
    assert_eq!(signed.version, semver::Version::parse("0.13.4").unwrap());
    assert_eq!(signed.asset, "ohmail-linux-aarch64.AppImage");

    // An x86_64 build must refuse it. Installing it moves the running binary aside and
    // writes an ELF the machine cannot execute, with no backup left afterwards.
    assert_eq!(
        should_install("0.13.3", "0.13.4", &arm_b64, "ohmail-linux-x86_64.AppImage"),
        None,
        "an aarch64 payload must not install on an x86_64 build — the restart would fail on \
         an incompatible executable and the install would be unrecoverable"
    );
    // And the mirror image, so the refusal is about disagreement rather than about arm64.
    assert_eq!(
        should_install("0.13.3", "0.13.4", &arm_b64, "ohmail-linux-aarch64.AppImage"),
        Some(semver::Version::parse("0.13.4").unwrap()),
        "the same payload MUST install on the build it is for, or this is refusing everything"
    );
}

#[test]
fn every_refusal_keeps_the_installed_version_running() {
    // THE INVARIANT `should_install` IS FOR, driven rather than described. Its docblock used to
    // say all its refusals report "up to date", which `run` has not done since
    // `refusal_is_unverifiable` existed — a comment describing a behaviour the code did not have.
    // What is true of all four is this: `None` is the only way an install is stopped here and
    // nothing downstream resumes one, so every refusal leaves the installed version running.
    // Both halves come off ONE table — what gets installed, and what the person is told — so a
    // change to either can no longer pass because the other was the half being read.
    let cases: &[(&str, &str, &str, &str, Option<&str>, bool, &str)] = &[
        // installed, advertised, signed version, signed asset, offered?, unverifiable?, what
        ("0.13.3", "0.13.4", "0.13.4", ASSET, Some("0.13.4"), false, "the ordinary offer — the positive control"),
        ("0.13.3", "0.13.3", "0.13.3", ASSET, None, false, "a reinstall of the same release"),
        ("0.13.3", "0.13.2", "0.13.2", ASSET, None, false, "a downgrade the feed is honest about"),
        ("0.13.3", "not-a-version", "0.13.4", ASSET, None, true, "a feed advertising nonsense"),
        ("0.13.3", "0.13.4", "0.13.2", ASSET, None, true, "an old payload sold as a new one"),
        (
            "0.13.3", "0.13.4", "0.13.4", "ohmail-linux-aarch64.AppImage", None, true,
            "another platform's genuinely-signed payload",
        ),
    ];
    for &(installed, advertised, signed, asset, offered, unverifiable, what) in cases {
        let sig = BASE64.encode(
            format!(
                "untrusted comment: signature from tauri secret key\n\
                 RURV2NTwoaEoMQ==\n\
                 trusted comment: timestamp:1788240000\tfile:{signed}@{asset}\n\
                 zKhvIlGHWG3x67M80tyVDQ==\n"
            )
            .as_bytes(),
        );
        assert_eq!(
            should_install(installed, advertised, &sig, ASSET),
            offered.map(|v| semver::Version::parse(v).unwrap()),
            "installed={installed} advertised={advertised} signed={signed}@{asset} — {what}"
        );
        assert_eq!(
            refusal_is_unverifiable(advertised, &sig, ASSET),
            unverifiable,
            "installed={installed} advertised={advertised} signed={signed}@{asset} — the sentence for: {what}"
        );
    }

    // The refusal with nothing signed to read at all. It stops the install like the rest, and it
    // is the one that must never read as "up to date": a release signed without its version stops
    // every client at once, and that report is what makes nobody look.
    let unversioned = BASE64.encode(
        "untrusted comment: x\nRURV2NTwoaEoMQ==\ntrusted comment: timestamp:1\tfile:ohmail-linux-x86_64.AppImage\nzKhvIlGHWG3x67M80tyVDQ==\n"
            .as_bytes(),
    );
    assert_eq!(should_install("0.13.3", "0.13.4", &unversioned, ASSET), None);
    assert!(refusal_is_unverifiable("0.13.4", &unversioned, ASSET));
}

#[test]
fn a_refusal_about_identity_is_not_reported_as_up_to_date() {
    // `should_install` refuses for four reasons and only ONE of them means there is nothing
    // newer. Telling somebody they are up to date when an update exists and this client has
    // declined it is a false sentence — and it is the exact report that would hide a release
    // signed without its version, which stops every client at once.
    let cases: &[(&str, &str, &str, bool, &str)] = &[
        // advertised, signed version, signed asset, unverifiable?, what it is
        ("0.13.2", "0.13.2", ASSET, false, "older than installed — genuinely up to date"),
        ("0.13.3", "0.13.3", ASSET, false, "the same release — genuinely up to date"),
        ("0.13.4", "0.13.2", ASSET, true, "an old payload sold as a new one"),
        ("99.0.0", "0.9.0", ASSET, true, "the downgrade advertised high"),
        (
            "0.13.4", "0.13.4", "ohmail-linux-aarch64.AppImage", true,
            "the right version, another platform's payload",
        ),
    ];
    for &(advertised, signed, asset, expected, what) in cases {
        let sig = BASE64.encode(
            format!(
                "untrusted comment: signature from tauri secret key\n\
                 RURV2NTwoaEoMQ==\n\
                 trusted comment: timestamp:1788240000\tfile:{signed}@{asset}\n\
                 zKhvIlGHWG3x67M80tyVDQ==\n"
            )
            .as_bytes(),
        );
        assert_eq!(
            refusal_is_unverifiable(advertised, &sig, ASSET),
            expected,
            "advertised={advertised} signed={signed}@{asset} — {what}"
        );
    }

    // No signed version at all, and an unparseable advertised version: both are "cannot
    // establish what this is", never "up to date".
    let unversioned = BASE64.encode(
        "untrusted comment: x\nRURV2NTwoaEoMQ==\ntrusted comment: timestamp:1\tfile:ohmail-linux-x86_64.AppImage\nzKhvIlGHWG3x67M80tyVDQ==\n"
            .as_bytes(),
    );
    assert!(refusal_is_unverifiable("0.13.4", &unversioned, ASSET));
    assert!(refusal_is_unverifiable("not-a-version", &signed_as("0.13.4"), ASSET));
    assert!(refusal_is_unverifiable("0.13.4", "not base64!!", ASSET));
}

#[test]
fn the_expected_asset_names_match_the_release() {
    // `EXPECTED_ASSET` is restated per target, and a restated value drifts. If a release
    // renames an artifact and this constant is not updated, every client on that platform
    // refuses every update and reports "up to date" — the silent direction. So the names are
    // held against the two files that decide them, in a language this process does not link.
    //
    // Read as text on purpose: `verify-feeds.mjs` is the offline gate's own list and
    // `release-feeds.yml` is what the release actually attaches. Both must contain each name.
    //
    // The root is found by walking UP rather than by counting `..` segments. A fixed
    // `../../../` is correct only at the depth this crate happens to sit at, and this crate
    // gets copied — every Rust check in this repository is run from a standalone copy of it
    // at some other depth, where a fixed path silently reads nothing and the test dies on an
    // unwrap that says nothing about why. Not found anywhere is a PANIC, never a skip: a test
    // that quietly passes when it cannot find its inputs is worse than no test.
    let root = {
        let mut dir = manifest_dir();
        loop {
            if dir.join("scripts/verify-feeds.mjs").is_file() {
                break dir;
            }
            assert!(
                dir.pop(),
                "no ancestor of {} contains scripts/verify-feeds.mjs — this test cannot \
                 establish what the release publishes, so it must not pass",
                manifest_dir().display()
            );
        }
    };
    let verifier = fs::read_to_string(root.join("scripts/verify-feeds.mjs")).unwrap();

    // THE WORKFLOW SITS AT TWO DIFFERENT PATHS IN THE TWO TREES THIS CRATE COMPILES IN.
    //
    // In the workspace it is published FROM, the release workflows are templates under
    // `public/ohmail/github/…`; in the published tree they are `.github/workflows/…`, where
    // GitHub actually runs them. This crate is built in BOTH — and the second one is the one
    // that matters, because that is where the release is built.
    //
    // Found the expensive way rather than by reading: hard-coding the template path passed
    // locally and failed every platform job of the first release build, at `cargo test`, after
    // the mirror had already been published. `verify-feeds.mjs` had solved this before me and
    // says so in its own words — "one script serves both trees; a verifier that runs in only one
    // of them is one that gets skipped in the other". Same shape, same remedy.
    //
    // Both are tried and a MISSING FILE IN BOTH IS A PANIC, never a skip: a check that quietly
    // passes where it cannot find its inputs is the failure this whole test exists to prevent.
    let workflow = ["public/ohmail/github/workflows/release-feeds.yml", ".github/workflows/release-feeds.yml"]
        .iter()
        .find_map(|rel| fs::read_to_string(root.join(rel)).ok())
        .unwrap_or_else(|| {
            panic!(
                "release-feeds.yml is at neither known path under {} — this test cannot \
                 establish what the release publishes, so it must not pass",
                root.display()
            )
        });

    // Every name any build of this file could be compiled with — not just this target's, so
    // the check does not go quiet on the platforms it is not running on.
    for asset in [
        "ohmail-windows-setup.exe",
        "ohmail.app.tar.gz",
        "ohmail-linux-x86_64.AppImage",
        "ohmail-linux-aarch64.AppImage",
    ] {
        assert!(
            verifier.contains(asset),
            "scripts/verify-feeds.mjs does not name {asset:?} — the client would refuse a \
             payload the release publishes, or accept one it does not"
        );
        assert!(
            workflow.contains(asset),
            "release-feeds.yml does not name {asset:?} — this constant names an artifact no \
             release attaches"
        );
    }

    // And THIS build's constant is one of them.
    assert!(
        [
            "ohmail-windows-setup.exe",
            "ohmail.app.tar.gz",
            "ohmail-linux-x86_64.AppImage",
            "ohmail-linux-aarch64.AppImage",
        ]
        .contains(&super::EXPECTED_ASSET),
        "EXPECTED_ASSET is {:?}, which is not one of the published names",
        super::EXPECTED_ASSET
    );
}

#[test]
fn the_attack_this_guard_exists_for() {
    // Stated once, on its own, because it is the reason the module changed.
    //
    // An actor who can write `latest.json` and holds NO signing key publishes a manifest
    // claiming 99.0.0 and points it at the genuine, genuinely-signed artifact of an old
    // release. Every byte verifies. The old build's vulnerabilities are public.
    let installed = "0.13.9";
    let advertised = "99.0.0";
    let genuine_old_payload = signed_as("0.9.0");

    assert_eq!(
        should_install(installed, advertised, &genuine_old_payload, ASSET),
        None,
        "a feed advertising 99.0.0 over an old release's genuine artifact MUST install nothing"
    );

    // And the shape of the mistake, so the refusal above cannot be read as an accident of
    // the ordering: the advertised version alone WOULD have been accepted.
    assert!(
        should_offer(
            &semver::Version::parse(installed).unwrap(),
            &semver::Version::parse(advertised).unwrap(),
        ),
        "99.0.0 is newer than the installed version — comparing the FEED's claim is what \
         made this an install, and comparing the signed one is what makes it a refusal"
    );
}

/// Drive the flow to the point where the one dialog is owed.
fn ready() -> Flow {
    let mut flow = Flow::default();
    flow.apply(Signal::CheckStarted);
    flow.apply(Signal::Offered("0.9.2".into()));
    flow.apply(Signal::Downloaded);
    flow
}

#[test]
fn one_press_takes_it_from_available_to_ready() {
    // The happy path, stage by stage, and what the menu item says at each — because the item IS
    // the affordance: the webview is granted nothing, so there is no banner to fall back on.
    let mut flow = Flow::default();
    assert_eq!(flow.stage(), &Stage::Idle);
    assert_eq!(flow.press(), Press::Check);
    assert_eq!(flow.menu_label(), "Check for Updates…");
    assert!(flow.menu_enabled());

    flow.apply(Signal::CheckStarted);
    assert_eq!(flow.stage(), &Stage::Checking);
    // Disabled while a check runs: a second press must not start a second check, and an item that
    // looks live and does nothing is worse than one that is visibly busy.
    assert_eq!(flow.press(), Press::Nothing);
    assert!(!flow.menu_enabled());
    assert!(!flow.may_start_check());

    flow.apply(Signal::Offered("0.9.2".into()));
    assert_eq!(flow.stage(), &Stage::Downloading("0.9.2".into()));
    assert!(!flow.menu_enabled());
    assert_eq!(flow.menu_label(), "Downloading ohmail 0.9.2…");
    // NOTHING IS ASKED YET, and nothing is installed. The payload is being fetched and verified;
    // the consent gates the install, which is the next stage.
    assert!(!flow.should_prompt());

    flow.apply(Signal::Downloaded);
    assert_eq!(flow.stage(), &Stage::Ready("0.9.2".into()));
    assert_eq!(flow.menu_label(), "Restart to Install 0.9.2");
    assert!(flow.menu_enabled());
    // THE ONE DIALOG IS OWED HERE and nowhere else. `prompt_ready` shows it exactly when this is
    // true, so this assertion is the dialog appearing.
    assert!(flow.should_prompt());
    // And the press that answers it installs, rather than starting another check.
    assert_eq!(flow.press(), Press::Restart);
}

#[test]
fn the_dialog_is_asked_once_and_later_is_remembered_for_the_run() {
    // The whole point of the rewrite: the app used to ask before the download AND again before the
    // restart. It now asks once, and "Later" spends the question rather than the payload.
    let mut flow = ready();
    assert!(flow.should_prompt(), "the first offer must be made");

    flow.apply(Signal::Deferred);
    assert!(
        !flow.should_prompt(),
        "'Later' must not be asked again — a second dialog for the same payload is the stacking \
         this flow exists to remove"
    );
    // The payload is still ready and the item still says so: "Later" is not "no".
    assert_eq!(flow.stage(), &Stage::Ready("0.9.2".into()));
    assert_eq!(flow.menu_label(), "Restart to Install 0.9.2");
    assert_eq!(
        flow.press(),
        Press::Restart,
        "after 'Later' the menu item must still be the way to install it — otherwise the answer \
         is a dead end until the app is relaunched"
    );

    // And nothing re-opens the question. A stray signal from work that finished late must not put
    // a second dialog on screen.
    for signal in [Signal::Downloaded, Signal::CheckStarted, Signal::Offered("0.9.2".into())] {
        flow.apply(signal);
        assert!(!flow.should_prompt(), "the question must stay spent for this run");
    }
}

#[test]
fn the_ready_payload_is_asked_in_ohmails_window_where_the_window_can_ask() {
    // The engine build's window carries the ask (`src/update-cadence.ts`): a native dialog has no
    // parent on Linux and opens on whatever workspace is in front. The preview's window cannot ask.
    assert_eq!(super::asks_natively(), !cfg!(feature = "local-engine"));
}

#[test]
fn a_check_cannot_start_while_one_is_running_or_while_a_payload_waits() {
    // `check` refuses on `may_start_check`, so this is the guard against a second feed request and
    // against replacing a verified download with an identical one.
    let mut flow = Flow::default();
    assert!(flow.may_start_check(), "idle must be checkable");

    flow.apply(Signal::CheckStarted);
    assert!(!flow.may_start_check());
    flow.apply(Signal::Offered("0.9.2".into()));
    assert!(!flow.may_start_check(), "a download in flight is not a moment to re-check");
    flow.apply(Signal::Downloaded);
    assert!(
        !flow.may_start_check(),
        "a payload is already verified and waiting — re-checking would fetch it again"
    );
}

#[test]
fn a_failure_leaves_a_way_to_try_again() {
    // No dead ends. Whatever failed, the flow returns to a stage whose press is another check —
    // which is the same thing the error dialog's "Try again" button calls.
    for at in [Signal::CheckStarted, Signal::Offered("0.9.2".into())] {
        let mut flow = Flow::default();
        flow.apply(Signal::CheckStarted);
        if at != Signal::CheckStarted {
            flow.apply(at);
        }
        flow.apply(Signal::Failed);
        assert_eq!(flow.stage(), &Stage::Failed);
        assert_eq!(flow.press(), Press::Check, "a failure must be retryable from the bar");
        assert!(flow.may_start_check());
        assert!(flow.menu_enabled());
        assert_eq!(flow.menu_label(), "Check for Updates…");
        // A failure has nothing to prompt about.
        assert!(!flow.should_prompt());

        // And the retry genuinely runs: the same item, pressed again, starts a fresh check.
        flow.apply(Signal::CheckStarted);
        assert_eq!(flow.stage(), &Stage::Checking);
    }
}

#[test]
fn an_install_that_fails_does_not_leave_the_bar_promising_a_restart() {
    // `install_and_restart` signals `Failed` when the install refuses. The item must stop offering
    // a restart it can no longer perform, and must offer the only thing left instead.
    let mut flow = ready();
    flow.apply(Signal::Failed);
    assert_eq!(flow.stage(), &Stage::Failed);
    assert_eq!(flow.press(), Press::Check);
    assert_eq!(flow.menu_label(), "Check for Updates…");
}

#[test]
fn a_check_that_finds_nothing_says_nothing_and_leaves_the_bar_alone() {
    let mut flow = Flow::default();
    flow.apply(Signal::CheckStarted);
    flow.apply(Signal::NothingOffered);
    assert_eq!(flow.stage(), &Stage::Idle);
    assert_eq!(flow.menu_label(), "Check for Updates…");
    assert!(!flow.should_prompt(), "there is nothing to prompt about");
    assert!(flow.may_start_check());
}

#[test]
fn late_work_cannot_drag_the_flow_backwards() {
    // Signals arrive from spawned tasks. One that finishes after the flow has moved on must be
    // ignored rather than able to reopen a stage — a `Downloaded` landing on an idle flow would
    // otherwise put "Restart to Install" on the bar with nothing behind it.
    let mut flow = Flow::default();
    for signal in [
        Signal::Downloaded,
        Signal::Offered("0.9.2".into()),
        Signal::Deferred,
        Signal::NothingOffered,
        Signal::Failed,
    ] {
        flow.apply(signal);
        assert_eq!(flow.stage(), &Stage::Idle, "an idle flow must stay idle");
        assert_eq!(flow.press(), Press::Check);
    }
}


/* ── SETTINGS → UPDATES, THE VALUE IT DRAWS ──────────────────────────────────────────────────
 *
 * `report` is the whole of what the pane is told, and it is pure so that every state a person
 * can meet is driven here rather than reached by having a release available at the right moment.
 * The pane has to be able to say five different true things, and two of them collapse into one
 * `Stage` — which is the reason `CheckResult` exists at all. */

/// A report's field, or `""` when it is absent — reads at the call site like the JSON does.
fn field(value: &serde_json::Value, name: &str) -> String {
    match value.get(name) {
        None | Some(serde_json::Value::Null) => String::new(),
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    }
}

#[test]
fn the_pane_is_told_the_installed_version_whatever_the_flow_is_doing() {
    // The one fact that is true before any check and stays true through every stage. A pane that
    // could not name the build it is running in would be an About pane with nothing in it.
    let mut flow = Flow::default();
    for signal in [Signal::CheckStarted, Signal::Offered("9.9.9".into()), Signal::Downloaded] {
        let seen = report(&flow, None, "0.13.4", InstallKind::AppImage);
        assert_eq!(field(&seen, "version"), "0.13.4");
        flow.apply(signal);
    }
    assert_eq!(field(&report(&flow, None, "0.13.4", InstallKind::AppImage), "version"), "0.13.4");
}

#[test]
fn a_client_that_has_never_checked_says_so_rather_than_saying_up_to_date() {
    // The state a fresh window is in for the second or two before the launch check answers.
    // "Up to date" there would be a claim about a feed nobody has asked yet.
    let seen = report(&Flow::default(), None, "0.13.4", InstallKind::AppImage);
    assert_eq!(field(&seen, "state"), "idle");
    assert_eq!(field(&seen, "lastResult"), "never");
    assert_eq!(seen["lastCheckedAt"], serde_json::Value::Null);
    assert_eq!(seen["canCheck"], true);
    assert_eq!(seen["canInstall"], false);
}

/// THE DISTINCTION THE MENU ITEM CANNOT MAKE, and the reason this value exists beside `Stage`.
///
/// A refusal about a payload's identity and an up-to-date client are BOTH `Stage::Idle` — the
/// flow's own `NothingOffered`, because from its side nothing is being installed either way.
/// They are not the same fact, and the one the app is quiet about is the one that is our own
/// fault: a release signed without its version stops every client, and "up to date" is precisely
/// the report that makes nobody look.
#[test]
fn a_refusal_and_an_up_to_date_client_are_the_same_stage_and_not_the_same_report() {
    let mut flow = Flow::default();
    flow.apply(Signal::CheckStarted);
    flow.apply(Signal::NothingOffered);
    assert_eq!(flow.stage(), &Stage::Idle);

    let fine = report(&flow, Some(Check { at_unix_ms: 1_000, result: CheckResult::UpToDate }), "0.13.4", InstallKind::AppImage);
    let refused = report(&flow, Some(Check { at_unix_ms: 1_000, result: CheckResult::Refused }), "0.13.4", InstallKind::AppImage);

    assert_eq!(field(&fine, "state"), field(&refused, "state"), "one stage");
    assert_ne!(field(&fine, "lastResult"), field(&refused, "lastResult"), "two facts");
    assert_eq!(field(&fine, "lastResult"), "upToDate");
    assert_eq!(field(&refused, "lastResult"), "refused");
}

#[test]
fn every_stage_the_flow_can_reach_has_its_own_report() {
    // Walked in the order a person meets them, so the version being offered is carried into the
    // two stages that have one — a "ready" report that could not name the version would leave the
    // pane offering a restart into something unnamed.
    let mut flow = Flow::default();
    let seen = report(&flow, None, "0.13.4", InstallKind::AppImage);
    assert_eq!(field(&seen, "state"), "idle");

    flow.apply(Signal::CheckStarted);
    let seen = report(&flow, None, "0.13.4", InstallKind::AppImage);
    assert_eq!(field(&seen, "state"), "checking");
    assert_eq!(seen["canCheck"], false, "a check is already running");
    assert_eq!(seen["canInstall"], false);

    flow.apply(Signal::Offered("0.13.5".into()));
    let seen = report(&flow, Some(Check { at_unix_ms: 7, result: CheckResult::Offered }), "0.13.4", InstallKind::AppImage);
    assert_eq!(field(&seen, "state"), "downloading");
    assert_eq!(field(&seen, "offered"), "0.13.5");
    assert_eq!(seen["canCheck"], false);
    assert_eq!(seen["canInstall"], false, "nothing is installable mid-download");

    flow.apply(Signal::Downloaded);
    let seen = report(&flow, Some(Check { at_unix_ms: 7, result: CheckResult::Offered }), "0.13.4", InstallKind::AppImage);
    assert_eq!(field(&seen, "state"), "ready");
    assert_eq!(field(&seen, "offered"), "0.13.5");
    assert_eq!(seen["canInstall"], true, "this is the press that installs");
    assert_eq!(seen["canCheck"], false, "re-checking would replace a verified download");

    let mut failed = Flow::default();
    failed.apply(Signal::CheckStarted);
    failed.apply(Signal::Failed);
    let seen = report(&failed, Some(Check { at_unix_ms: 9, result: CheckResult::Failed }), "0.13.4", InstallKind::AppImage);
    assert_eq!(field(&seen, "state"), "failed");
    assert_eq!(field(&seen, "lastResult"), "failed");
    assert_eq!(seen["canCheck"], true, "the remedy for a failure is to try again");
}

/// The pane and the bar answer to ONE policy. `canCheck`/`canInstall` are `Flow::press` under
/// different names, so a settings button cannot offer a press the menu item has disabled — which
/// is the shape of bug two surfaces over one flow produce.
#[test]
fn the_pane_offers_exactly_what_the_menu_item_offers() {
    let mut flow = Flow::default();
    for signal in [
        Signal::CheckStarted,
        Signal::Offered("0.13.5".into()),
        Signal::Downloaded,
        Signal::Deferred,
    ] {
        let seen = report(&flow, None, "0.13.4", InstallKind::AppImage);
        assert_eq!(seen["canCheck"], serde_json::json!(flow.press() == Press::Check));
        assert_eq!(seen["canInstall"], serde_json::json!(flow.press() == Press::Restart));
        assert_eq!(
            seen["canCheck"] == serde_json::json!(false) && seen["canInstall"] == serde_json::json!(false),
            flow.press() == Press::Nothing,
        );
        flow.apply(signal);
    }
}

/// The wire names are the window's vocabulary. A rename in Rust that did not reach `update.ts`
/// would leave the pane switching on a string nothing sends — which renders as the fallback
/// sentence, not as an error.
#[test]
fn the_result_names_are_the_ones_the_window_switches_on() {
    assert_eq!(CheckResult::UpToDate.as_str(), "upToDate");
    assert_eq!(CheckResult::Refused.as_str(), "refused");
    assert_eq!(CheckResult::Failed.as_str(), "failed");
    assert_eq!(CheckResult::Offered.as_str(), "offered");

    // Four distinct names, and none of them the one that means "no check has finished yet".
    let names = [CheckResult::UpToDate, CheckResult::Refused, CheckResult::Failed, CheckResult::Offered]
        .map(CheckResult::as_str);
    let mut sorted = names.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    assert_eq!(sorted.len(), names.len());
    assert!(!names.contains(&"never"));
}

/// The timestamp is carried through unchanged. It is the pane's only input for "checked 4
/// minutes ago", and a report that rounded or re-based it would make that sentence drift.
#[test]
fn the_last_check_is_reported_at_the_instant_it_happened() {
    for at in [0_u64, 1, 1_767_225_600_000, u64::MAX] {
        let seen = report(&Flow::default(), Some(Check { at_unix_ms: at, result: CheckResult::UpToDate }), "0.13.4", InstallKind::AppImage);
        assert_eq!(seen["lastCheckedAt"], serde_json::json!(at));
    }
}

// ═══ HOW THIS COPY WAS INSTALLED ══════════════════════════════════════════════════════════════
//
// A `.deb`, an `.rpm` and a Flatpak cannot be replaced by the payload this project publishes, and
// they used to be offered one anyway: the feed carries no package of either kind, so the plugin
// fell back to the AppImage for the architecture, fetched ~130 MB and reported that it could not
// install it. The decision is now made from what the machine says, before anything is fetched.
//
// `classify` is pure and `Facts` is its whole input, so every install this project ships — and
// two that it does not, a distribution's own build and an AppImage somebody extracted — is a row
// in one table rather than a claim in a comment.

/// The facts of a packaged install, as the shipped binaries actually read.
fn facts(os: Os) -> Facts {
    Facts {
        bundled_as: None,
        appimage: AppImage::None,
        flatpak_info: false,
        system_path: false,
        store_build: false,
        preview_build: false,
        os,
    }
}

/// A PREVIEW IS AN APPIMAGE IN EVERY WAY THE MACHINE CAN SEE, and the release feed would replace
/// it with the released app. So the compiled fact wins before anything on disk is read, and the
/// control is the same machine with the flag off, which is the AppImage that does update itself.
#[test]
fn a_preview_build_never_asks_the_release_feed_whatever_the_machine_says() {
    let machine = Facts {
        bundled_as: Some(InstallKind::AppImage),
        appimage: AppImage::Running,
        ..facts(Os::Linux)
    };
    assert_eq!(classify(machine), InstallKind::AppImage);
    assert_eq!(classify(Facts { preview_build: true, ..machine }), InstallKind::Preview);
    assert_eq!(
        classify(Facts { preview_build: true, flatpak_info: true, system_path: true, ..machine }),
        InstallKind::Preview,
    );
    for os in [Os::Windows, Os::Mac] {
        assert_eq!(classify(Facts { preview_build: true, ..facts(os) }), InstallKind::Preview);
    }
    assert!(!InstallKind::Preview.self_applies());
    assert_eq!(InstallKind::Preview.as_str(), "preview");
    assert_eq!(
        InstallKind::Preview.menu_sentence(),
        Some("Updates Come with the Next Night's Build"),
    );
}

/// THE STORE BUILD IS THE ONE KIND NOTHING ON DISK CAN SAY, so it is driven here with the machine
/// facts of the copy it is otherwise identical to — a bundled macOS app — and the control is the
/// same row with the flag off. Without the control the case would pass for a table that answered
/// `MacAppStore` for every Mac, which is the wrong app on the download page's copy.
#[test]
fn the_store_build_never_replaces_its_own_files_and_the_download_page_copy_still_does() {
    let machine = Facts { bundled_as: Some(InstallKind::MacBundle), ..facts(Os::Mac) };
    assert_eq!(classify(Facts { store_build: true, ..machine }), InstallKind::MacAppStore);
    assert_eq!(classify(machine), InstallKind::MacBundle);
    assert!(!InstallKind::MacAppStore.self_applies());
    assert!(InstallKind::MacBundle.self_applies());
    assert_eq!(InstallKind::MacAppStore.as_str(), "macAppStore");
    assert_eq!(
        InstallKind::MacAppStore.menu_sentence(),
        Some("Updates Come from the App Store"),
    );
    // A Flatpak marker cannot talk a store build out of being one: rule 0 is ahead of rule 1.
    assert_eq!(
        classify(Facts { store_build: true, flatpak_info: true, ..facts(Os::Linux) }),
        InstallKind::MacAppStore,
    );
}

#[test]
fn every_install_this_app_ships_is_named_from_what_the_machine_says() {
    // The three that can replace themselves.
    assert_eq!(
        classify(Facts {
            bundled_as: Some(InstallKind::AppImage),
            appimage: AppImage::Running,
            ..facts(Os::Linux)
        }),
        InstallKind::AppImage,
    );
    assert_eq!(
        classify(Facts { bundled_as: Some(InstallKind::WindowsSetup), ..facts(Os::Windows) }),
        InstallKind::WindowsSetup,
    );
    assert_eq!(
        classify(Facts { bundled_as: Some(InstallKind::MacBundle), ..facts(Os::Mac) }),
        InstallKind::MacBundle,
    );

    // The two packages, at the path they install to.
    assert_eq!(
        classify(Facts {
            bundled_as: Some(InstallKind::Deb),
            system_path: true,
            ..facts(Os::Linux)
        }),
        InstallKind::Deb,
    );
    assert_eq!(
        classify(Facts {
            bundled_as: Some(InstallKind::Rpm),
            system_path: true,
            ..facts(Os::Linux)
        }),
        InstallKind::Rpm,
    );

    // THE INHERITED VARIABLE. `$APPIMAGE` is set for every child of a process that is itself
    // inside an AppImage — a terminal, an editor — so a packaged install can see it without
    // being one. The bundler's own record decides, and a `.deb` is not talked into replacing a
    // file it does not own.
    assert_eq!(
        classify(Facts {
            bundled_as: Some(InstallKind::Deb),
            appimage: AppImage::Inherited,
            system_path: true,
            ..facts(Os::Linux)
        }),
        InstallKind::Deb,
    );

    // The sandbox marker wins outright, including over a mark left by a bundler.
    assert_eq!(
        classify(Facts { flatpak_info: true, ..facts(Os::Linux) }),
        InstallKind::Flatpak,
    );
    assert_eq!(
        classify(Facts {
            bundled_as: Some(InstallKind::Deb),
            flatpak_info: true,
            system_path: true,
            ..facts(Os::Linux)
        }),
        InstallKind::Flatpak,
    );

    // A distribution's own build of this source: under a system prefix, with no mark, because
    // this project's bundler never touched it.
    assert_eq!(
        classify(Facts { system_path: true, ..facts(Os::Linux) }),
        InstallKind::LinuxPackage,
    );

    // AN EXTRACTED APPIMAGE. It carries the AppImage mark and is not the image it came from, so
    // there is no file for the plugin to rewrite — it would write the new release over the
    // running binary inside the extracted tree. Named for what it is instead, and named the same
    // way whether the copy inherited `$APPIMAGE` from the parent that extracted it or not:
    // the inherited variable is the finding this pair closes.
    assert_eq!(
        classify(Facts { bundled_as: Some(InstallKind::AppImage), ..facts(Os::Linux) }),
        InstallKind::Unpackaged,
    );
    assert_eq!(
        classify(Facts {
            bundled_as: Some(InstallKind::AppImage),
            appimage: AppImage::Inherited,
            ..facts(Os::Linux)
        }),
        InstallKind::Unpackaged,
    );
    // …and a build from source, which is the same fact from the other direction.
    assert_eq!(classify(facts(Os::Linux)), InstallKind::Unpackaged);
    assert_eq!(
        classify(Facts { appimage: AppImage::Inherited, ..facts(Os::Linux) }),
        InstallKind::Unpackaged,
    );

    // Windows and macOS with no mark at all — a build nobody packaged. Their behaviour is
    // unchanged by this gate, which is deliberate: the only Linux install that replaces itself is
    // the AppImage, and on the other two platforms the ordinary install is the packaged one.
    assert_eq!(classify(facts(Os::Windows)), InstallKind::WindowsSetup);
    assert_eq!(classify(facts(Os::Mac)), InstallKind::MacBundle);
}

/// Every kind, once, and the pairing that is the actual gate: the three installs with an
/// installer are exactly the three that say nothing extra in the bar.
#[test]
fn only_the_three_installs_with_an_installer_can_self_apply() {
    let all = [
        InstallKind::AppImage,
        InstallKind::Deb,
        InstallKind::Rpm,
        InstallKind::LinuxPackage,
        InstallKind::Flatpak,
        InstallKind::WindowsSetup,
        InstallKind::MacBundle,
        InstallKind::Unpackaged,
    ];
    let can: Vec<&str> = all.iter().filter(|k| k.self_applies()).map(|k| k.as_str()).collect();
    assert_eq!(can, ["appimage", "windowsSetup", "macBundle"]);

    for kind in all {
        assert_eq!(
            kind.self_applies(),
            kind.menu_sentence().is_none(),
            "{}: a kind that cannot install must have a sentence, and one that can must not",
            kind.as_str(),
        );
    }

    // Eight distinct wire names. `src/update.ts` switches on these strings and
    // `desktop-shell.test.ts` holds the two spellings together.
    let mut names: Vec<&str> = all.iter().map(|k| k.as_str()).collect();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), all.len());
}

/// A MOUNTED APPIMAGE IS NOT A SYSTEM INSTALL, which is why the prefix is compared by path
/// component: the AppImage runtime mounts its payload and runs `/tmp/.mount_xxxxxx/usr/bin/ohmail`,
/// a path that CONTAINS `/usr/bin` and does not start with it.
#[test]
fn a_mounted_appimage_is_not_read_as_a_system_install() {
    use std::path::Path;
    for packaged in ["/usr/bin/ohmail", "/usr/local/bin/ohmail", "/opt/ohmail/ohmail"] {
        assert!(path_is_system(Path::new(packaged)), "{packaged} is a system prefix");
    }
    for elsewhere in [
        "/tmp/.mount_ohmail123/usr/bin/ohmail",
        "/home/someone/Applications/ohmail.AppImage",
        "/home/someone/src/ohmail/target/release/ohmail",
        "/usrlocal/bin/ohmail",
        "/app/bin/ohmail",
    ] {
        assert!(!path_is_system(Path::new(elsewhere)), "{elsewhere} is not a system prefix");
    }
}

// ── $APPIMAGE IS AN ENVIRONMENT, NOT A FACT ─────────────────────────────────────────────────
//
// The runtime exports `$APPIMAGE` to the process it launches and every child inherits it, so an
// extracted copy — and anything else started from an AppImage's environment — used to read as an
// installable AppImage, download a release and offer "Restart to Install" against a file it does
// not own. `running_image` answers the question the variable only looks like it answers: is the
// RUNNING executable the image that variable names?

/// A REAL `/proc/self/mountinfo`, read from an ohmail AppImage while it was running (Linux,
/// 2026-09-12). Four of its lines are kept: the disk the image file itself sits on, an entry with
/// no optional field before the `-`, another vendor's AppImage mounted at the same time, and this
/// process's own image.
const MOUNTINFO: &str = "\
34 2 252:0 / / rw,relatime shared:1 - ext4 /dev/mapper/cryptroot rw,errors=remount-ro,stripe=256
801 32 0:28 /snapd/ns /run/snapd/ns rw,nosuid,nodev,noexec,relatime - tmpfs tmpfs rw,size=12942680k,mode=755,inode64
101 34 0:57 / /tmp/.mount_orca.A8r41zQ ro,nosuid,nodev,relatime shared:144 - fuse.orca.AppImage orca.AppImage ro,user_id=1000,group_id=1000
1742 34 0:187 / /tmp/.mount_ohmailDmIlmP ro,nosuid,nodev,relatime shared:1315 - fuse.ohmail-linux-x86_64.AppImage ohmail-linux-x86_64.AppImage ro,user_id=1000,group_id=1000
";

/// The device numbers measured beside that capture: a file inside the AppImage's mount stats as
/// 187, which is the `0:187` the line above carries; a file on the disk stats as 64512 = `252:0`.
const MOUNT_DEVICE: u64 = 187;
const DISK_DEVICE: u64 = 64512;

/// The captured table with the mount moved, so a case at another path still reads the SHAPE the
/// kernel writes rather than one invented here.
fn mounted_at(point: &str) -> String {
    MOUNTINFO.replace("/tmp/.mount_ohmailDmIlmP", point)
}

/// The environment of a real, mounted AppImage, as the runtime actually sets it — the values that
/// go with `MOUNTINFO`, with the image file given a readable home.
fn mounted<'a>() -> ImageEnv<'a> {
    use std::path::Path;
    ImageEnv {
        appimage: Some(Path::new("/home/someone/Applications/ohmail-linux-x86_64.AppImage")),
        extract_and_run: false,
        appdir: Some(Path::new("/tmp/.mount_ohmailDmIlmP")),
        exe: Some(Path::new("/tmp/.mount_ohmailDmIlmP/usr/bin/ohmail")),
        image_is_a_file: true,
        mountinfo: Some(MOUNTINFO),
        exe_device: Some(MOUNT_DEVICE),
    }
}

#[test]
fn only_the_running_image_is_an_appimage() {
    use std::path::Path;

    // A REAL APPIMAGE: the variable names a file, and the executable is served by the runtime's
    // own mount of it. This is the positive control every refusal below is measured against.
    assert_eq!(running_image(mounted()), AppImage::Running);
    assert_eq!(
        classify(Facts { appimage: running_image(mounted()), ..facts(Os::Linux) }),
        InstallKind::AppImage,
    );

    // THE FIRST FINDING. The variable is set and the executable is somewhere else entirely — a
    // copy extracted from the image, or any binary started from an AppImage's environment.
    let elsewhere = ImageEnv {
        exe: Some(Path::new("/home/someone/squashfs-root/usr/bin/ohmail")),
        exe_device: Some(DISK_DEVICE),
        appdir: None,
        ..mounted()
    };
    assert_eq!(running_image(elsewhere), AppImage::Inherited);
    assert_eq!(
        classify(Facts { appimage: running_image(elsewhere), ..facts(Os::Linux) }),
        InstallKind::Unpackaged,
    );

    // …and the same copy with `$APPDIR` set to the extraction directory, which is what an
    // extracted `AppRun` does: the exe IS under `$APPDIR`, so that variable can only confirm the
    // runtime's own mount and can never establish one.
    let extracted_apprun = ImageEnv {
        appdir: Some(Path::new("/home/someone/squashfs-root")),
        exe: Some(Path::new("/home/someone/squashfs-root/usr/bin/ohmail")),
        exe_device: Some(DISK_DEVICE),
        ..mounted()
    };
    assert_eq!(running_image(extracted_apprun), AppImage::Inherited);

    // `APPIMAGE_EXTRACT_AND_RUN`: the runtime unpacked the image and ran the copy. Driven over an
    // environment that is otherwise a perfect mount, so this refusal is watched on its own.
    assert_eq!(
        running_image(ImageEnv { extract_and_run: true, ..mounted() }),
        AppImage::Inherited,
    );

    // A variable pointing at nothing, or at a directory: there is no file to replace. Same
    // shape — the mount is perfect and only this half is false.
    assert_eq!(
        running_image(ImageEnv { image_is_a_file: false, ..mounted() }),
        AppImage::Inherited,
    );

    // `$APPDIR` disagreeing with the exe — two runtimes' variables mixed in one environment.
    assert_eq!(
        running_image(ImageEnv { appdir: Some(Path::new("/tmp/.mount_other9")), ..mounted() }),
        AppImage::Inherited,
    );

    // An executable that could not be read at all is not proof of an image.
    assert_eq!(running_image(ImageEnv { exe: None, ..mounted() }), AppImage::Inherited);

    // NO VARIABLE: not an AppImage question at all, and the other kinds decide — a build from
    // source is `Unpackaged`, a distribution's own build under a system prefix is its package.
    let absent = ImageEnv { appimage: None, ..mounted() };
    assert_eq!(running_image(absent), AppImage::None);
    assert_eq!(
        classify(Facts { appimage: running_image(absent), ..facts(Os::Linux) }),
        InstallKind::Unpackaged,
    );
    assert_eq!(
        classify(Facts { appimage: running_image(absent), system_path: true, ..facts(Os::Linux) }),
        InstallKind::LinuxPackage,
    );
}

/// THE SECOND FINDING: A DIRECTORY IS NOT A MOUNT.
///
/// The name `.mount_…` is something anybody can create, so an extracted tree parked under one —
/// with `$APPIMAGE` naming any regular file and no `$APPDIR` to disagree — was read as the running
/// image and offered an update it cannot apply. The mount table is what tells them apart.
#[test]
fn a_directory_somebody_named_after_the_mount_is_not_the_mount() {
    use std::path::Path;
    let forged = ImageEnv {
        appdir: None,
        exe: Some(Path::new("/home/someone/.mount_ohmail/usr/bin/ohmail")),
        exe_device: Some(DISK_DEVICE),
        ..mounted()
    };
    assert_eq!(running_image(forged), AppImage::Inherited);
    assert_eq!(
        classify(Facts { appimage: running_image(forged), ..facts(Os::Linux) }),
        InstallKind::Unpackaged,
    );

    // The positive control for the same shape: put a real mount at that directory and it is the
    // running image again — the name was never the thing being refused.
    let table = mounted_at("/home/someone/.mount_ohmail");
    assert_eq!(
        running_image(ImageEnv {
            appdir: None,
            exe: Some(Path::new("/home/someone/.mount_ohmail/usr/bin/ohmail")),
            mountinfo: Some(table.as_str()),
            ..mounted()
        }),
        AppImage::Running,
    );
}

/// A MOUNT THAT IS NOT THIS IMAGE'S IS NOT THIS IMAGE. Each row changes ONE field of the captured
/// line, so every refusal is watched on its own with everything else still real.
#[test]
fn a_mount_that_does_not_name_this_image_is_not_this_image() {
    let real = "- fuse.ohmail-linux-x86_64.AppImage ohmail-linux-x86_64.AppImage ro";
    for (swapped, why) in [
        ("- fuse.orca.AppImage orca.AppImage ro", "another vendor's AppImage"),
        ("- ext4 /dev/sdb1 ro", "an ordinary filesystem mounted there"),
        ("- fuse.squashfuse ohmail-linux-x86_64.AppImage ro", "squashfuse run by hand"),
        ("- fuse.ohmail-linux-x86_64.AppImage orca.AppImage ro", "a subtype and a source that disagree"),
    ] {
        let table = MOUNTINFO.replace(real, swapped);
        assert_ne!(table, MOUNTINFO, "{why}: the substitution did not land");
        assert_eq!(
            running_image(ImageEnv { mountinfo: Some(table.as_str()), ..mounted() }),
            AppImage::Inherited,
            "{why} is not this image's mount",
        );
    }

    // The source is admitted in either spelling, because libfuse picks it: the runtime writes the
    // bare name, and a full path names the same file.
    let absolute = MOUNTINFO.replace(
        " ohmail-linux-x86_64.AppImage ro,user_id",
        " /home/someone/Applications/ohmail-linux-x86_64.AppImage ro,user_id",
    );
    assert_eq!(
        running_image(ImageEnv { mountinfo: Some(absolute.as_str()), ..mounted() }),
        AppImage::Running,
    );
}

/// THE EXECUTABLE MUST BE SERVED BY THAT MOUNT, which is the kernel's answer and not a path's.
/// A copy sitting on the disk under a mount point reads the disk's device, not the mount's.
#[test]
fn an_executable_the_mount_does_not_serve_is_not_the_image() {
    assert_eq!(
        running_image(ImageEnv { exe_device: Some(DISK_DEVICE), ..mounted() }),
        AppImage::Inherited,
    );
    assert_eq!(running_image(ImageEnv { exe_device: None, ..mounted() }), AppImage::Inherited);
}

/// FAIL CLOSED. Without the mount table there is nothing to tell a mount from a directory, so the
/// answer is the one this file already gives a distribution's build: no update offered.
#[test]
fn a_mount_table_that_could_not_be_read_is_not_a_running_image() {
    assert_eq!(running_image(ImageEnv { mountinfo: None, ..mounted() }), AppImage::Inherited);
    assert_eq!(running_image(ImageEnv { mountinfo: Some(""), ..mounted() }), AppImage::Inherited);
    assert_eq!(
        classify(Facts {
            appimage: running_image(ImageEnv { mountinfo: None, ..mounted() }),
            ..facts(Os::Linux)
        }),
        InstallKind::Unpackaged,
    );
}

/// THE TABLE IS READ THE WAY THE KERNEL WRITES IT — over the captured lines, not invented ones.
#[test]
fn the_mount_table_is_read_the_way_the_kernel_writes_it() {
    use std::path::Path;

    let entry = mount_entry_at(MOUNTINFO, Path::new("/tmp/.mount_ohmailDmIlmP")).unwrap();
    assert_eq!(
        entry,
        MountEntry {
            major: 0,
            minor: 187,
            mount_point: "/tmp/.mount_ohmailDmIlmP".into(),
            fs_type: "fuse.ohmail-linux-x86_64.AppImage".into(),
            source: "ohmail-linux-x86_64.AppImage".into(),
        },
    );

    // An entry with NO optional field before the `-`, which is the shape that breaks a parser
    // counting fields from the left.
    let bare = mount_entry_at(MOUNTINFO, Path::new("/run/snapd/ns")).unwrap();
    assert_eq!((bare.fs_type.as_str(), bare.source.as_str()), ("tmpfs", "tmpfs"));
    assert_eq!((bare.major, bare.minor), (0, 28));

    // Nothing mounted there, and a line that is not one.
    assert_eq!(mount_entry_at(MOUNTINFO, Path::new("/tmp/.mount_nothing")), None);
    assert_eq!(parse_mount_line("1742 34 0:187 / /tmp/x rw"), None);
    assert_eq!(parse_mount_line(""), None);

    // A LATER mount over the same directory is the one a path resolves through, so it is the one
    // read. Both orders, because reading the FIRST match instead of the last passes one of them.
    let shadow = "9001 34 0:200 / /tmp/.mount_ohmailDmIlmP ro,relatime - ext4 /dev/sdb1 ro\n";
    let image_line = MOUNTINFO.lines().last().unwrap();
    let over = format!("{MOUNTINFO}{shadow}");
    let under = MOUNTINFO.replace(image_line, &format!("{shadow}{image_line}"));
    assert_eq!(mount_entry_at(&over, Path::new("/tmp/.mount_ohmailDmIlmP")).unwrap().fs_type, "ext4");
    assert_eq!(
        mount_entry_at(&under, Path::new("/tmp/.mount_ohmailDmIlmP")).unwrap().fs_type,
        "fuse.ohmail-linux-x86_64.AppImage",
    );
    assert_eq!(
        running_image(ImageEnv { mountinfo: Some(over.as_str()), ..mounted() }),
        AppImage::Inherited,
    );
    assert_eq!(
        running_image(ImageEnv { mountinfo: Some(under.as_str()), ..mounted() }),
        AppImage::Running,
    );

    // The kernel escapes a space as `\040` in the mount point, the type and the source alike.
    let spaced = "40 34 0:99 / /tmp/.mount_oh\\040mail ro - fuse.oh\\040mail.AppImage oh\\040mail.AppImage ro";
    let escaped = parse_mount_line(spaced).unwrap();
    assert_eq!(escaped.mount_point, "/tmp/.mount_oh mail");
    assert_eq!(escaped.fs_type, "fuse.oh mail.AppImage");
    assert_eq!(escaped.source, "oh mail.AppImage");
    assert_eq!(
        running_image(ImageEnv {
            appimage: Some(Path::new("/home/someone/oh mail.AppImage")),
            appdir: None,
            exe: Some(Path::new("/tmp/.mount_oh mail/usr/bin/ohmail")),
            exe_device: Some(99),
            mountinfo: Some(spaced),
            ..mounted()
        }),
        AppImage::Running,
    );

    // `st_dev` split the way mountinfo prints it, pinned on both numbers this capture measured —
    // and on a minor of 300, which is where the encoding stops being "the low byte" and a split
    // that only masked 0xff would agree with the simple one on every row above.
    assert_eq!(device_pair(MOUNT_DEVICE), (0, 187));
    assert_eq!(device_pair(DISK_DEVICE), (252, 0));
    assert_eq!(device_pair(1_048_620), (0, 300));
    let wide = MOUNTINFO.replace(" 0:187 / /tmp/.mount_ohmailDmIlmP", " 0:300 / /tmp/.mount_ohmailDmIlmP");
    assert_ne!(wide, MOUNTINFO);
    assert_eq!(
        running_image(ImageEnv {
            exe_device: Some(1_048_620),
            mountinfo: Some(wide.as_str()),
            ..mounted()
        }),
        AppImage::Running,
    );
    assert_eq!(
        running_image(ImageEnv {
            exe_device: Some(300),
            mountinfo: Some(wide.as_str()),
            ..mounted()
        }),
        AppImage::Inherited,
    );
}

/// THE MOUNT IS THE RUNTIME'S OWN, at every depth, and an extraction directory is not one however
/// it is spelled. This is the half of the decision `$APPDIR` cannot make.
#[test]
fn the_runtime_mount_is_told_from_an_extraction_directory() {
    use std::path::Path;
    for (point, exe) in [
        ("/tmp/.mount_ohmail42", "/tmp/.mount_ohmail42/usr/bin/ohmail"),
        ("/tmp/.mount_ohmailXXXXXX", "/tmp/.mount_ohmailXXXXXX/AppRun"),
        ("/run/user/1000/.mount_abc123", "/run/user/1000/.mount_abc123/usr/lib/ohmail/ohmail"),
    ] {
        let table = mounted_at(point);
        assert_eq!(
            running_image(ImageEnv {
                appdir: None,
                exe: Some(Path::new(exe)),
                mountinfo: Some(table.as_str()),
                ..mounted()
            }),
            AppImage::Running,
            "{exe} is served by the runtime's own mount",
        );
    }
    for outside in [
        "/home/someone/squashfs-root/usr/bin/ohmail",
        "/tmp/appimage_extracted_9f3/usr/bin/ohmail",
        "/opt/ohmail/ohmail",
        "/home/someone/mount_ohmail/usr/bin/ohmail",
    ] {
        assert_eq!(
            running_image(ImageEnv {
                appdir: None,
                exe: Some(Path::new(outside)),
                exe_device: Some(DISK_DEVICE),
                ..mounted()
            }),
            AppImage::Inherited,
            "{outside} is not served by a runtime mount",
        );
    }
}

/// AN INSTALL THAT CANNOT UPDATE ITSELF SAYS SO IN EVERY STAGE — and the item is disabled, so the
/// press cannot land from the bar at all.
///
/// The stages are driven anyway, because "it never leaves `Idle`" is a consequence of the gate
/// rather than a thing the bar may rely on: a future path that moved the flow must not be able to
/// put "Restart to Install" on a copy that cannot install.
#[test]
fn an_install_that_cannot_update_itself_says_so_in_every_stage() {
    let stages: Vec<Flow> = vec![
        Flow::default(),
        {
            let mut f = Flow::default();
            f.apply(Signal::CheckStarted);
            f
        },
        ready(),
    ];
    for kind in [
        InstallKind::Deb,
        InstallKind::Rpm,
        InstallKind::LinuxPackage,
        InstallKind::Flatpak,
        InstallKind::Unpackaged,
    ] {
        let sentence = kind.menu_sentence().expect("this kind cannot install");
        for flow in &stages {
            let (label, enabled) = menu_text(kind, flow, false);
            assert_eq!(label, sentence, "{}: the bar said something else", kind.as_str());
            assert!(!enabled, "{}: the item was pressable", kind.as_str());
        }
        // The sentence points somewhere rather than only refusing, and never claims currency.
        assert!(
            sentence.contains("Package Manager")
                || sentence.contains("Software Centre")
                || sentence.contains("Does Not Update Itself"),
            "{sentence}",
        );
        assert!(!sentence.to_lowercase().contains("up to date"), "{sentence}");
    }

    // THE POSITIVE CONTROL. An AppImage is untouched by any of this: the flow's own label, the
    // flow's own enablement, in every stage.
    for flow in &stages {
        assert_eq!(
            menu_text(InstallKind::AppImage, flow, false),
            (flow.menu_label(), flow.menu_enabled()),
        );
    }
}

/// THE PANE AND THE STRIP ARE NOT OFFERED A PRESS THE INSTALL CANNOT TAKE.
///
/// `canCheck` and `canInstall` are what the window's button and the shared strip read, so the kind
/// is folded into them here rather than re-derived there — a second policy in the window is how
/// one of the two ends up offering an install the shell would refuse.
#[test]
fn the_window_is_not_offered_a_press_the_install_cannot_take() {
    for kind in [
        InstallKind::Deb,
        InstallKind::Rpm,
        InstallKind::LinuxPackage,
        InstallKind::Flatpak,
        InstallKind::Unpackaged,
    ] {
        for flow in [Flow::default(), ready()] {
            let seen = report(&flow, None, "0.13.4", kind);
            assert_eq!(seen["installKind"], serde_json::json!(kind.as_str()));
            assert_eq!(seen["canCheck"], serde_json::json!(false), "{}", kind.as_str());
            assert_eq!(seen["canInstall"], serde_json::json!(false), "{}", kind.as_str());
            // The version is still reported: the pane names the build it is running whatever else
            // it can say.
            assert_eq!(seen["version"], serde_json::json!("0.13.4"));
        }
    }

    // The positive control, and the one the rest of this file's report tests already rest on: an
    // AppImage is offered both presses in the stages that have them.
    let idle = report(&Flow::default(), None, "0.13.4", InstallKind::AppImage);
    assert_eq!(idle["canCheck"], serde_json::json!(true));
    assert_eq!(idle["installKind"], serde_json::json!("appimage"));
    let waiting = report(&ready(), None, "0.13.4", InstallKind::AppImage);
    assert_eq!(waiting["canInstall"], serde_json::json!(true));
}

/// The impure half, once: the reader answers one kind for this process and remembers it.
///
/// WHAT THIS CANNOT ASSERT is which kind — a test binary is an unpackaged build, and a developer
/// running the suite from a terminal that is itself inside an AppImage would inherit `$APPIMAGE`
/// and be classified as one. The per-kind decision is the table above; this covers the read (the
/// bundler's record, `current_exe`, the sandbox marker) and the cache.
#[test]
fn the_reader_answers_one_stable_kind_for_this_process() {
    let first = install_kind();
    assert_eq!(first, install_kind());
    assert!(!first.as_str().is_empty());
    assert_eq!(first.self_applies(), first.menu_sentence().is_none());
}

/* ── WHAT THE UPDATER WRITES DOWN ─────────────────────────────────────────────────────────────
 *
 * `updater.rs` logged nothing at all, so identifying the feed an install reached meant reading
 * the one compiled endpoint out of the binary and watching the process's sockets. Three lines
 * close that, and the cases below read back what the SHIPPING code composed — `emit` keeps every
 * line it wrote — so the field names under test are the ones a person greps for.
 *
 * What they cannot drive is `run`, which holds an `AppHandle`. The four call sites in it, and the
 * two on the install, are held by `desktop-shell.test.ts` reading this crate's source. */

/// The lines `write` emitted on this case's own thread; the buffer is per thread, so it starts empty.
fn captured(write: impl FnOnce()) -> Vec<String> {
    WROTE.with(|w| w.borrow_mut().clear());
    write();
    WROTE.with(|w| std::mem::take(&mut *w.borrow_mut()))
}

/// UPDATER-TEST-LOG-CAPTURE-TAKES-A-NEIGHBOURS-LINE: the install-flow cases write `updater_hook` from
/// their stub's install, outside `captured()`, and a line written on another thread while a window
/// is open read as that case's own (120 of 121 once at K102 and at K103). The window is this case's.
#[test]
fn a_line_another_thread_writes_inside_the_window_is_not_this_cases() {
    let (done, wrote) = std::sync::mpsc::channel();
    let lines = captured(|| {
        log_check("https://example.invalid/own.json", "0.16.2");
        std::thread::spawn(move || {
            log_verdict(Verdict::Installed, None);
            done.send(()).unwrap();
        });
        wrote.recv().unwrap();
    });
    assert_eq!(lines.len(), 1, "a neighbour's line read as this case's: {lines:?}");
    assert!(lines[0].contains("own.json"), "{}", lines[0]);
}

fn as_json(line: &str) -> serde_json::Value {
    serde_json::from_str(line).unwrap_or_else(|err| panic!("not one JSON object: {line} ({err})"))
}

#[test]
fn a_check_names_the_feed_it_asked_and_the_version_it_asked_about() {
    let lines = captured(|| log_check("https://example.invalid/latest.json", "0.16.2"));
    assert_eq!(lines.len(), 1);
    let seen = as_json(&lines[0]);
    assert_eq!(seen["service"], serde_json::json!("updater"));
    assert_eq!(seen["event"], serde_json::json!("updater_check"));
    assert_eq!(seen["endpoint"], serde_json::json!("https://example.invalid/latest.json"));
    assert_eq!(seen["version"], serde_json::json!("0.16.2"));
    // `service` and `event` first, so these read as the engine's own lines beside them do.
    assert!(
        lines[0].starts_with(r#"{"service":"updater","event":"updater_check""#),
        "{}",
        lines[0]
    );
}

/// What a check found, from what a feed answered — through the same two deciders `run` calls, so
/// the class each case below produces is COMPUTED rather than typed in beside the line.
fn found(installed: &str, answer: Option<(&str, String)>) -> (CheckResult, Option<String>) {
    // No answer at all: the feed could not be reached, or the payload did not arrive.
    let Some((advertised, sig)) = answer else {
        return (CheckResult::Failed, None);
    };
    match should_install(installed, advertised, &sig, ASSET) {
        Some(version) => (CheckResult::Offered, Some(version.to_string())),
        None if refusal_is_unverifiable(advertised, &sig, ASSET) => (CheckResult::Refused, None),
        None => (CheckResult::UpToDate, None),
    }
}

#[test]
fn every_end_of_a_check_writes_what_it_found() {
    let cases: &[(&str, Option<(&str, String)>, &str, &str)] = &[
        // installed, what the feed answered, the class, the version on the line
        ("0.16.2", Some(("0.17.0", signed_as("0.17.0"))), "offered", "0.17.0"),
        ("0.16.2", Some(("0.16.2", signed_as("0.16.2"))), "upToDate", "none"),
        ("0.16.2", Some(("99.0.0", signed_as("0.9.0"))), "refused", "none"),
        ("0.16.2", None, "failed", "none"),
    ];
    for (installed, answer, expected_found, expected_offered) in cases {
        let (result, offered) = found(installed, answer.clone());
        assert_eq!(
            result.as_str(), *expected_found,
            "the decider and the case disagree about what this feed answer is"
        );
        let lines = captured(|| log_offer(result.as_str(), offered.as_deref(), InstallKind::AppImage));
        assert_eq!(lines.len(), 1);
        let seen = as_json(&lines[0]);
        assert_eq!(seen["event"], serde_json::json!("updater_offer"));
        assert_eq!(seen["found"], serde_json::json!(*expected_found));
        assert_eq!(seen["offered"], serde_json::json!(*expected_offered));
        assert_eq!(seen["installKind"], serde_json::json!("appimage"));
    }

    // And the one end no check reaches: a copy that cannot replace its own files asks no feed, so
    // the class IS the install kind and the line says which kind.
    let lines = captured(|| log_offer("installKind", None, InstallKind::Deb));
    assert_eq!(lines.len(), 1);
    let seen = as_json(&lines[0]);
    assert_eq!(seen["found"], serde_json::json!("installKind"));
    assert_eq!(seen["offered"], serde_json::json!("none"));
    assert_eq!(seen["installKind"], serde_json::json!("deb"));
    // No address reaches this line. The endpoint is the check's to name, and a payload url is a
    // release's own path rather than a fact about this install.
    assert!(!lines[0].contains("http"), "{}", lines[0]);
}

#[test]
fn a_verdict_names_the_class_of_a_failure_and_never_its_text() {
    for (verdict, expected) in [(Verdict::Installed, "installed"), (Verdict::Deferred, "deferred")]
    {
        let lines = captured(|| log_verdict(verdict, None));
        assert_eq!(lines.len(), 1);
        let seen = as_json(&lines[0]);
        assert_eq!(seen["event"], serde_json::json!("updater_verdict"));
        assert_eq!(seen["verdict"], serde_json::json!(expected));
        assert!(seen.get("errorClass").is_none(), "nothing failed: {}", lines[0]);
    }

    // The shape `tauri_plugin_updater::Error`'s `Debug` has when an install fails, which is the
    // one place a path appears — the AppImage the plugin could not rewrite. The class is logged
    // and the path is not: a log a person may hand over must not carry where their apps live.
    let debug = r#"Io(Os { code: 13, kind: PermissionDenied, message: "/home/someone/Apps/ohmail.AppImage" })"#;
    let lines = captured(|| log_verdict(Verdict::Failed, Some(error_class(debug))));
    let seen = as_json(&lines[0]);
    assert_eq!(seen["verdict"], serde_json::json!("failed"));
    assert_eq!(seen["errorClass"], serde_json::json!("Io"));
    assert!(!lines[0].contains("someone"), "a path must not reach the log: {}", lines[0]);
    assert!(!lines[0].contains("PermissionDenied"), "{}", lines[0]);
}

#[test]
fn an_error_class_is_the_leading_identifier_and_nothing_after_it() {
    // The positive control first, and it is the one that matters: the ordinary shapes are
    // admitted WHOLE. A reader that always answered "Unknown" would satisfy the refusals above
    // and nothing here.
    assert_eq!(error_class("Network"), "Network");
    assert_eq!(error_class("UpToDate"), "UpToDate");
    assert_eq!(error_class("Minisign(SignatureMismatch)"), "Minisign");
    assert_eq!(error_class("Io(Os { code: 13 })"), "Io");
    assert_eq!(error_class("Semver_2(\"x\")"), "Semver_2");
    assert_eq!(
        error_class("Http { status: 404, url: \"https://example.invalid/x\" }"),
        "Http"
    );
    // A rendering with no identifier at the front names something rather than leaving the field
    // empty, and a multi-byte one must not panic on a byte slice.
    assert_eq!(error_class(""), "Unknown");
    assert_eq!(error_class("  leading space"), "Unknown");
    assert_eq!(error_class("Ünicode(x)"), "Ünicode");
}

#[test]
fn every_line_is_one_json_object_in_the_engine_logs_own_shape() {
    // One line per event, one object per line, `"service":"updater"` on each — the whole of what
    // a grep over `engine.log` rests on. Values are escaped by `serde_json` rather than
    // interpolated, so a quote arriving inside one cannot split the object in two.
    let lines = captured(|| {
        log_check("https://example.invalid/\"latest\".json", "0.16.2");
        log_offer(CheckResult::Offered.as_str(), Some("0.17.0"), InstallKind::WindowsSetup);
        log_verdict(Verdict::Installed, None);
    });
    assert_eq!(lines.len(), 3);
    let events: Vec<String> = lines
        .iter()
        .map(|text| {
            let seen = as_json(text);
            assert_eq!(seen["service"], serde_json::json!("updater"));
            assert!(!text.contains('\n'), "one line per event: {text}");
            seen["event"].as_str().unwrap().to_string()
        })
        .collect();
    assert_eq!(events, ["updater_check", "updater_offer", "updater_verdict"]);
    assert_eq!(
        as_json(&lines[0])["endpoint"],
        serde_json::json!("https://example.invalid/\"latest\".json"),
        "the quote survived as data rather than as syntax"
    );
}

#[test]
fn the_logged_endpoint_is_the_configs_and_never_a_second_copy_of_it() {
    // `feed_endpoints` takes an `AppHandle` and cannot be driven here. What CAN be driven is the
    // property that makes it the right shape: the config names the feed, and this file restates
    // no address of its own. A literal here would be a second thing to keep true AND a second
    // first-party URL in the binary, which is what the README's `strings` audit rests on.
    let source = fs::read_to_string(manifest_dir().join("src/updater.rs")).unwrap();
    let code = source
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n");
    // By SCHEME, not by `://` — this module owns two `updater://` event names and those are not
    // addresses.
    assert!(
        !code.contains("https://") && !code.contains("http://"),
        "updater.rs must read the endpoint from the config, never restate one"
    );

    let conf: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(manifest_dir().join("tauri.conf.json")).unwrap())
            .unwrap();
    let endpoints = conf["plugins"]["updater"]["endpoints"].as_array().unwrap();
    assert_eq!(endpoints.len(), 1, "one pinned feed, and the log names that one");
    assert!(endpoints[0].as_str().unwrap().starts_with("https://"));
}

/* ── THE INSTALL FENCE ───────────────────────────────────────────────────────────────────────────
 *
 * A close, the tray's Quit or the relaunch card during the AppImage install exited mid-write and
 * left an image that would not start. `StubInstall` is the plugin's install parked between its
 * rename and its chmod; each exit door is driven against it with its exit handed in, and the exit
 * records whether the image was whole when it ran. `engine_tests.rs` drives the close and the
 * engine's restart against the same stub. */

use super::{
    after_install, at_exit, fenced, hold_the_exit, holds_the_exit, outlived_the_bound, quit_with, told,
    InstallFence, PreventsExit, FENCE, QUIT_WAITS_FOR_INSTALL, TEST_EXIT_FENCE,
};
use std::cell::Cell;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

/// The stub's image size: the property is the order of the writes and the exit, not the bytes.
const IMAGE: usize = 256 * 1024;

/// A fence of the test's own, so no other case's install or quit is on it.
pub(crate) fn fence_for_tests(bound: Duration) -> &'static InstallFence {
    fn quiet(_: Duration) {}
    Box::leak(Box::new(InstallFence::new(bound, quiet)))
}

/// The plugin's AppImage install, parked: the running image renamed away and a quarter of the new
/// one written in its place, not executable; let go, it writes the rest and sets the execute bit.
/// It holds the fence for all of it, as `fenced` does around the real install.
pub(crate) struct StubInstall {
    dir: PathBuf,
    image: PathBuf,
    go: Option<mpsc::Sender<()>>,
    thread: Option<thread::JoinHandle<()>>,
}

impl StubInstall {
    /// A stub inside `fence`, returned once it sits between its rename and its chmod.
    pub(crate) fn parked(fence: &'static InstallFence, name: &str) -> StubInstall {
        let dir = std::env::temp_dir().join(format!("ohmail-fence-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let image = dir.join("ohmail.AppImage");
        fs::write(&image, vec![1u8; IMAGE]).unwrap();
        set_executable(&image, true);
        let (parked_tx, parked) = mpsc::channel();
        let (go, let_go) = mpsc::channel::<()>();
        let (at, kept) = (image.clone(), dir.join("current_app.AppImage"));
        let thread = thread::spawn(move || {
            let _writing = fence.begin_install().expect("the fence was closed before the install");
            fs::rename(&at, &kept).unwrap();
            let new = vec![2u8; IMAGE];
            fs::write(&at, &new[..IMAGE / 4]).unwrap();
            set_executable(&at, false);
            parked_tx.send(()).unwrap();
            let _ = let_go.recv();
            fs::write(&at, &new).unwrap();
            set_executable(&at, true);
        });
        parked.recv_timeout(Duration::from_secs(10)).expect("the stub never reached its park");
        StubInstall { dir, image, go: Some(go), thread: Some(thread) }
    }

    pub(crate) fn image(&self) -> PathBuf {
        self.image.clone()
    }

    /// Let the stub write the rest and set the execute bit, and wait for it to return.
    pub(crate) fn finish(&mut self) {
        drop(self.go.take());
        if let Some(thread) = self.thread.take() {
            thread.join().unwrap();
        }
    }
}

impl Drop for StubInstall {
    fn drop(&mut self) {
        self.finish();
        let _ = fs::remove_dir_all(&self.dir);
    }
}

#[cfg(unix)]
fn set_executable(path: &Path, on: bool) {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(if on { 0o755 } else { 0o644 })).unwrap();
}

#[cfg(not(unix))]
fn set_executable(_: &Path, _: bool) {}

/// Whole and executable: what no exit may come before.
pub(crate) fn image_is_whole(image: &Path) -> bool {
    let Ok(meta) = fs::metadata(image) else { return false };
    #[cfg(unix)]
    let executable = {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    };
    #[cfg(not(unix))]
    let executable = true;
    meta.len() == IMAGE as u64 && executable
}

/// An exit that records whether the image was whole when it ran.
pub(crate) fn exit_probe(image: PathBuf) -> (mpsc::Receiver<bool>, impl FnOnce() + Send + 'static) {
    let (ran, read) = mpsc::channel();
    (read, move || {
        let _ = ran.send(image_is_whole(&image));
    })
}

/// How long an exit is watched NOT happening while the stub is parked.
pub(crate) const HELD_FOR: Duration = Duration::from_millis(300);

#[test]
fn the_shipped_bound_is_a_minute() {
    // The measured write is 0.6-1.3 s; the bound is for an install that is stuck, not slow.
    assert_eq!(QUIT_WAITS_FOR_INSTALL, Duration::from_secs(60));
}

/// The tray's Quit and the relaunch card's Quit: `quit` is `quit_with` over the app's fence.
#[test]
fn a_quit_during_an_install_exits_only_once_the_install_has_returned() {
    let fence = fence_for_tests(Duration::from_secs(30));
    let mut stub = StubInstall::parked(fence, "quit");
    let told_window = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&told_window);
    let (exited, exit) = exit_probe(stub.image());

    quit_with(fence, move || { counted.fetch_add(1, Ordering::SeqCst); }, exit);

    assert!(exited.recv_timeout(HELD_FOR).is_err(), "the quit exited while the install was writing");
    assert_eq!(told_window.load(Ordering::SeqCst), 1, "the window was not told the quit waits");
    assert!(fence.quit_waits(), "the report would not say a quit waits");
    stub.finish();
    let whole = exited.recv_timeout(Duration::from_secs(10)).expect("the quit never exited");
    assert!(whole, "the quit exited before the image was whole and executable");
    assert!(!fence.quit_waits(), "the window is still told a quit waits on an install that returned");
}

/// THE POSITIVE ARM: nothing installing, and the quit is what it always was — the exit, at once, on
/// the thread that asked, with nothing said. Proved by order, not by a clock: the exit has run when
/// `quit_with` returns, on this thread, and the window was told nothing. Watched fail by taking out
/// `quit_with`'s `if !fence.must_wait() { return exit(); }`.
#[test]
fn a_quit_with_no_install_in_flight_exits_at_once_on_the_thread_that_asked() {
    let fence = fence_for_tests(Duration::from_secs(30));
    let told_window = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&told_window);
    let (ran, on) = mpsc::channel();

    quit_with(fence, move || { counted.fetch_add(1, Ordering::SeqCst); }, move || {
        let _ = ran.send(thread::current().id());
    });

    let exited_on = on.try_recv().expect("the exit had not run when the quit returned");
    assert_eq!(exited_on, thread::current().id(), "a quit with nothing to wait for went through a thread");
    assert_eq!(told_window.load(Ordering::SeqCst), 0, "the window was told about an install that is not there");
}

/// THE BOUND ARM: an install that never returns holds every quit to ONE bound, counted from the
/// first quit that waited, and the line is written once.
#[test]
fn an_install_that_never_returns_holds_quits_to_one_bound_and_is_said_once() {
    static OUTLIVED: AtomicUsize = AtomicUsize::new(0);
    fn counted(_: Duration) {
        OUTLIVED.fetch_add(1, Ordering::SeqCst);
    }
    let bound = Duration::from_millis(1000);
    let fence: &'static InstallFence = Box::leak(Box::new(InstallFence::new(bound, counted)));
    let stuck = fence.begin_install().expect("the fence is open");
    let (ran, went) = mpsc::channel();
    let first_asked = Instant::now();

    let first = ran.clone();
    quit_with(fence, || {}, move || { let _ = first.send(first_asked.elapsed()); });
    thread::sleep(Duration::from_millis(500));
    let second = ran.clone();
    quit_with(fence, || {}, move || { let _ = second.send(first_asked.elapsed()); });

    let one = went.recv_timeout(Duration::from_secs(10)).expect("a quit never went");
    let two = went.recv_timeout(Duration::from_secs(10)).expect("a quit never went");
    assert!(one.min(two) >= bound, "a quit went before the bound: {one:?}, {two:?}");
    assert!(
        one.max(two) < bound + Duration::from_millis(300),
        "the second quit waited a bound of its own: {one:?}, {two:?}"
    );
    assert_eq!(OUTLIVED.load(Ordering::SeqCst), 1, "install_outlived_quit_bound was not said exactly once");
    assert!(!fence.must_wait(), "a quit asked after the bound would wait again");
    drop(stuck);
}

#[test]
fn the_outlived_line_names_its_event_and_its_bound() {
    let lines = captured(|| outlived_the_bound(QUIT_WAITS_FOR_INSTALL));
    assert_eq!(lines.len(), 1);
    let seen = as_json(&lines[0]);
    assert_eq!(seen["service"], serde_json::json!("updater"));
    assert_eq!(seen["event"], serde_json::json!("install_outlived_quit_bound"));
    assert_eq!(seen["boundMs"], serde_json::json!("60000"));
}

/// An exit the app did not ask for — its last window gone, the system's Quit — is held while an
/// install writes. A restart's exit never is: Tauri ignores the prevent for its code, so holding
/// it here would be a promise nothing keeps.
#[test]
fn an_exit_the_app_did_not_ask_for_is_held_while_an_install_writes_and_a_restart_never_is() {
    let fence = fence_for_tests(Duration::from_secs(30));
    let codes = [None, Some(0), Some(1), Some(tauri::RESTART_EXIT_CODE)];
    for code in codes {
        assert!(!holds_the_exit(fence, code), "{code:?} held with nothing installing");
    }
    let writing = fence.begin_install().expect("the fence is open");
    assert!(holds_the_exit(fence, None), "the last window's exit was not held");
    assert!(holds_the_exit(fence, Some(0)), "an exit asked with a code was not held");
    assert!(!holds_the_exit(fence, Some(tauri::RESTART_EXIT_CODE)), "a restart's exit was held");
    drop(writing);
    for code in codes {
        assert!(!holds_the_exit(fence, code), "{code:?} still held after the install returned");
    }
}

/// The handler's own act, recorded: how many times the exit was prevented.
struct Prevented(Cell<u32>);
impl PreventsExit for Prevented {
    fn prevent_exit(&self) {
        self.0.set(self.0.get() + 1);
    }
}

/// THE HANDLER ITSELF, not its predicate: an exit Tauri raises while an install writes is prevented
/// and asked again by the quit with its own code; with nothing writing, and for a restart, nothing
/// is prevented and nothing quits.
#[test]
fn an_exit_raised_while_an_install_writes_is_prevented_and_asked_again_by_the_quit() {
    let fence = fence_for_tests(Duration::from_secs(30));
    let run = |code: Option<i32>| {
        let (api, mut quits) = (Prevented(Cell::new(0)), Vec::new());
        hold_the_exit(fence, code, &api, |c| quits.push(c));
        (api.0.get(), quits)
    };
    for code in [None, Some(0), Some(tauri::RESTART_EXIT_CODE)] {
        assert_eq!(run(code), (0, vec![]), "{code:?} touched with nothing installing");
    }
    let writing = fence.begin_install().expect("the fence is open");
    assert_eq!(run(Some(3)), (1, vec![3]), "an exit raised with a code was not prevented and asked again");
    assert_eq!(run(None), (1, vec![0]), "the last window's exit was not prevented and asked again");
    assert_eq!(run(Some(tauri::RESTART_EXIT_CODE)), (0, vec![]), "a restart's exit was held");
    drop(writing);
    assert_eq!(run(None), (0, vec![]), "an exit was held after the install returned");
}

/// A RESTART'S EXIT IS NOTED ON THE FENCE, for the install at the loop's last event: Tauri starts
/// the app again after it, and Windows' installer must too. A quit's never is.
#[test]
fn a_restart_is_noted_on_the_fence_and_a_quit_is_not() {
    let fence = fence_for_tests(Duration::from_secs(30));
    for code in [None, Some(0), Some(1)] {
        hold_the_exit(fence, code, &Prevented(Cell::new(0)), |_| {});
        assert!(!fence.restarts(), "{code:?} was noted as a restart");
    }
    hold_the_exit(fence, Some(tauri::RESTART_EXIT_CODE), &Prevented(Cell::new(0)), |_| {});
    assert!(fence.restarts(), "a restart's exit was not noted");
}

/// THE LOOP'S LAST EVENT AS IT RUNS: `at_exit` itself, on a fence of this test's own, waits for the
/// install and then lets none start.
#[test]
fn at_exit_itself_waits_for_the_install_and_then_lets_none_start() {
    let fence = fence_for_tests(Duration::from_secs(30));
    let mut stub = StubInstall::parked(fence, "at-exit-itself");
    let (exited, exit) = exit_probe(stub.image());
    let last_event = thread::spawn(move || {
        TEST_EXIT_FENCE.with(|c| c.set(Some(fence)));
        at_exit();
        exit();
    });
    assert!(exited.recv_timeout(HELD_FOR).is_err(), "at_exit went while the install was writing");
    stub.finish();
    assert!(exited.recv_timeout(Duration::from_secs(10)).expect("at_exit never went"));
    last_event.join().unwrap();
    assert!(fence.begin_install().is_none(), "an install started after at_exit");
}

/// The loop's last event, the backstop for any exit that slipped past the doors: it waits for the
/// install, and after it no install starts.
#[test]
fn the_loops_last_event_waits_for_the_install_and_then_lets_none_start() {
    let fence = fence_for_tests(Duration::from_secs(30));
    let mut stub = StubInstall::parked(fence, "at-exit");
    let (exited, exit) = exit_probe(stub.image());
    let last_event = thread::spawn(move || {
        fence.close_for_exit();
        exit();
    });
    assert!(exited.recv_timeout(HELD_FOR).is_err(), "the last event went while the install was writing");
    stub.finish();
    assert!(exited.recv_timeout(Duration::from_secs(10)).expect("the last event never went"));
    last_event.join().unwrap();
    assert!(fence.begin_install().is_none(), "an install started under the exit");
    assert_eq!(fenced(fence, || "installed"), None, "an install ran under the exit");
}

/// The relaunch card's Relaunch and the update's restart: every restart waits for an install still
/// writing before it asks, because its exit can be held nowhere later.
#[test]
fn a_restart_starts_the_new_copy_only_once_the_install_has_returned() {
    let fence = fence_for_tests(Duration::from_secs(30));
    let mut stub = StubInstall::parked(fence, "restart");
    let (restarted, restart) = exit_probe(stub.image());
    let relaunch = thread::spawn(move || after_install(fence, restart));
    assert!(restarted.recv_timeout(HELD_FOR).is_err(), "the restart went while the install was writing");
    stub.finish();
    assert!(restarted.recv_timeout(Duration::from_secs(10)).expect("the restart never went"));
    relaunch.join().unwrap();
}

/// WINDOWS' INSTALL RUNS INSIDE ITS OWN RESTART, so the restart's wait comes before the install's
/// hold and never waits for itself.
#[test]
fn an_install_inside_its_own_restart_does_not_wait_for_itself() {
    let fence = fence_for_tests(Duration::from_secs(30));
    let began = Instant::now();
    let installed = after_install(fence, || fenced(fence, || fence.must_wait()));
    assert_eq!(installed, Some(true), "the install did not run inside the fence");
    assert!(began.elapsed() < Duration::from_secs(1), "the restart waited {:?} for its own install", began.elapsed());
    assert!(!fence.must_wait(), "the fence is still held after the install returned");
}

#[test]
fn the_install_holds_the_fence_for_its_own_call_and_no_longer() {
    let fence = fence_for_tests(Duration::from_secs(30));
    assert!(!fence.must_wait());
    assert_eq!(fenced(fence, || fence.must_wait()), Some(true), "an exit would not wait for the install");
    assert!(!fence.must_wait(), "the fence outlived the install");
}

/// The window is told `closing` while a quit waits on an install that is still writing, and only
/// then. The app's own fence, held here for the length of the case and released by it.
#[test]
fn the_window_is_told_closing_only_while_a_quit_waits_on_a_writing_install() {
    let closing = || told(&Flow::default(), None, InstallKind::AppImage, Standing::default())["closing"].clone();
    assert_eq!(closing(), serde_json::json!(false));
    let writing = FENCE.begin_install().expect("the app's fence is open in the tests");
    assert_eq!(closing(), serde_json::json!(false), "closing with no quit asked");
    FENCE.quit_asked();
    assert_eq!(closing(), serde_json::json!(true), "a waiting quit is not told");
    drop(writing);
    assert_eq!(closing(), serde_json::json!(false), "closing after the install returned");
}

/* ── The menu, written on the thread that draws ───────────────────────────────────────────────
 *
 * A double of Tauri's two rules (2.11.5): `run_on_main_thread` runs a task at once on the main
 * thread and posts it from any other, and a menu setter called off that thread posts its write and
 * waits for it (`run_item_main_thread!`). `relabel` needs an app, so its shape is driven here: the
 * item's lock, then the setter, inside one write handed to `on_the_drawing_thread`. */

use super::{on_the_drawing_thread, DrawingThread};
use std::sync::atomic::AtomicU32;

type Write = Box<dyn FnOnce() + Send + 'static>;

/// The thread that draws: tasks run there in the order they were posted.
#[derive(Clone)]
struct DrawingDouble {
    tasks: mpsc::Sender<Write>,
    id: thread::ThreadId,
}

impl DrawingDouble {
    fn start() -> DrawingDouble {
        let (tasks, queue) = mpsc::channel::<Write>();
        let (id_tx, id) = mpsc::channel();
        thread::spawn(move || {
            let _ = id_tx.send(thread::current().id());
            for task in queue {
                task();
            }
        });
        DrawingDouble { tasks, id: id.recv().expect("the drawing thread started") }
    }

    fn here(&self) -> bool {
        thread::current().id() == self.id
    }
}

impl DrawingThread for DrawingDouble {
    fn post(&self, write: Write) {
        if self.here() {
            write();
        } else {
            let _ = self.tasks.send(write);
        }
    }
}

/// A menu item that keeps Tauri's rule: set from another thread, it posts the write and waits.
struct ItemDouble {
    drawing: DrawingDouble,
    labels: Arc<std::sync::Mutex<Vec<u32>>>,
}

impl ItemDouble {
    fn set_text(&self, label: u32) {
        let labels = Arc::clone(&self.labels);
        if self.drawing.here() {
            labels.lock().unwrap().push(label);
            return;
        }
        let (done, written) = mpsc::channel();
        let _ = self.drawing.tasks.send(Box::new(move || {
            labels.lock().unwrap().push(label);
            let _ = done.send(());
        }));
        let _ = written.recv();
    }
}

/// `relabel`'s shape against the doubles: the stage read when the write runs, then the item's lock,
/// then the setter.
fn relabel_double(drawing: &DrawingDouble, item: &Arc<std::sync::Mutex<ItemDouble>>, stage: &Arc<AtomicU32>) {
    let (item, stage) = (Arc::clone(item), Arc::clone(stage));
    on_the_drawing_thread(drawing, move || {
        let label = stage.load(Ordering::SeqCst);
        let item = item.lock().unwrap();
        item.set_text(label);
    });
}

/// A RELABEL FROM ANY THREAD NEVER WAITS FOR THE THREAD THAT DRAWS UNDER THE ITEM'S LOCK. A
/// background relabel used to take the item's lock and set the text there, waiting for that thread;
/// a press on that thread meanwhile waited for the same lock, and neither moved again. The last
/// write to run also carries the newest stage, not the one its caller saw.
#[test]
fn a_relabel_from_any_thread_never_waits_for_the_drawing_thread_under_the_items_lock() {
    let drawing = DrawingDouble::start();
    let labels = Arc::new(std::sync::Mutex::new(Vec::new()));
    let item = Arc::new(std::sync::Mutex::new(ItemDouble { drawing: drawing.clone(), labels: Arc::clone(&labels) }));
    let stage = Arc::new(AtomicU32::new(1));

    // The thread that draws is inside a handler, a press, until the test lets it go.
    let (go, held) = mpsc::channel::<()>();
    let (pressed_tx, pressed) = mpsc::channel();
    {
        let (on_it, item, stage) = (drawing.clone(), Arc::clone(&item), Arc::clone(&stage));
        drawing.post(Box::new(move || {
            let _ = held.recv();
            stage.store(2, Ordering::SeqCst);
            relabel_double(&on_it, &item, &stage);
            let _ = pressed_tx.send(());
        }));
    }
    // A background transition relabels meanwhile.
    let (relabelled_tx, relabelled) = mpsc::channel();
    {
        let (drawing, item, stage) = (drawing.clone(), Arc::clone(&item), Arc::clone(&stage));
        thread::spawn(move || {
            relabel_double(&drawing, &item, &stage);
            let _ = relabelled_tx.send(());
        });
    }

    assert!(
        relabelled.recv_timeout(Duration::from_secs(2)).is_ok(),
        "the background relabel waited for the thread that draws"
    );
    let _ = go.send(());
    assert!(
        pressed.recv_timeout(Duration::from_secs(2)).is_ok(),
        "the press on the thread that draws never finished: it waited for the item's lock"
    );
    let deadline = Instant::now() + Duration::from_secs(2);
    while labels.lock().unwrap().len() < 2 && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(*labels.lock().unwrap(), vec![2, 2], "a write ran off the thread that draws, or wrote a stale stage");
}

/* ── THE WINDOWS INSTALLER'S START, AND A PRESS AFTER IT FAILED ─────────────────────────────────
 *
 * The plugin's Windows install (2.12.0, src/updater.rs:841-883) prepares the installer, runs the
 * hook, starts the installer and exits; it returns only when preparing or starting failed.
 * `StubPayload` keeps that order, and `attempt` is the whole press but the app's answer to it.
 * The same core runs against a real engine in `engine_tests.rs`. */

use super::{attempt, Attempt, EngineDoor, InstallHook, Payload, Resumed, Waiting};
use std::sync::atomic::AtomicBool;

/// After the hook, what the installer's start comes to.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Start {
    /// The start failed, and the plugin returns its error.
    Fails,
    /// The installer replaced the app and the install returned (macOS, Linux).
    Replaces,
    /// The installer started and the plugin ends the process, as it does on Windows.
    #[cfg_attr(not(feature = "local-engine"), allow(dead_code))]
    Exits,
}

/// The plugin's two calls, recorded, in the plugin's order: prepare, the hook, the start.
pub(crate) struct StubPayload {
    hook: Arc<InstallHook>,
    /// What each fetch answers, in order. A fetch the test queued nothing for panics.
    answers: std::sync::Mutex<Vec<Result<Vec<u8>, String>>>,
    fetched: AtomicUsize,
    /// The bytes each install was handed.
    handed: std::sync::Mutex<Vec<Vec<u8>>>,
    /// The bytes each install at quit was handed, and whether it was told to start the app again.
    quit_handed: std::sync::Mutex<Vec<(Vec<u8>, bool)>>,
    /// What reading the staged release back answers.
    staged: std::sync::Mutex<Option<Result<Vec<u8>, String>>>,
    staged_reads: AtomicUsize,
    /// Does preparing succeed? `false` is a disk that cannot take the installer: no hook runs.
    prepares: bool,
    start: Start,
}

impl StubPayload {
    pub(crate) fn new(hook: &Arc<InstallHook>, prepares: bool, start: Start) -> StubPayload {
        StubPayload {
            hook: Arc::clone(hook),
            answers: std::sync::Mutex::new(Vec::new()),
            fetched: AtomicUsize::new(0),
            handed: std::sync::Mutex::new(Vec::new()),
            quit_handed: std::sync::Mutex::new(Vec::new()),
            staged: std::sync::Mutex::new(None),
            staged_reads: AtomicUsize::new(0),
            prepares,
            start,
        }
    }

    pub(crate) fn answering(self, answers: Vec<Result<Vec<u8>, String>>) -> StubPayload {
        *self.answers.lock().unwrap() = answers;
        self
    }

    fn staged(self, answer: Result<Vec<u8>, String>) -> StubPayload {
        *self.staged.lock().unwrap() = Some(answer);
        self
    }

    fn quit_handed(&self) -> Vec<Vec<u8>> {
        self.quit_handed.lock().unwrap().iter().map(|(bytes, _)| bytes.clone()).collect()
    }

    fn quit_restarts(&self) -> Vec<bool> {
        self.quit_handed.lock().unwrap().iter().map(|(_, restart)| *restart).collect()
    }

    pub(crate) fn fetches(&self) -> usize {
        self.fetched.load(Ordering::SeqCst)
    }

    pub(crate) fn handed(&self) -> Vec<Vec<u8>> {
        self.handed.lock().unwrap().clone()
    }
}

impl Payload for StubPayload {
    type Error = String;

    fn fetch(&self) -> Result<Vec<u8>, String> {
        self.fetched.fetch_add(1, Ordering::SeqCst);
        let mut answers = self.answers.lock().unwrap();
        assert!(!answers.is_empty(), "a fetch the test did not expect");
        answers.remove(0)
    }

    fn install(&self, bytes: &[u8]) -> Result<(), String> {
        if !self.prepares {
            return Err("the installer could not be written".into());
        }
        self.handed.lock().unwrap().push(bytes.to_vec());
        self.hook.run();
        match self.start {
            Start::Fails => Err("the installer did not start".into()),
            Start::Replaces => Ok(()),
            Start::Exits => std::process::exit(0),
        }
    }

    fn install_on_quit(&self, bytes: &[u8], restart: bool) -> Result<(), String> {
        if !self.prepares {
            return Err("the installer could not be written".into());
        }
        self.quit_handed.lock().unwrap().push((bytes.to_vec(), restart));
        Ok(())
    }

    fn read_staged(&self) -> Result<Vec<u8>, String> {
        self.staged_reads.fetch_add(1, Ordering::SeqCst);
        self.staged.lock().unwrap().clone().unwrap_or_else(|| Err("nothing staged".into()))
    }
}

/// An engine door that counts, and can hold the hook inside its stop until the test lets go.
#[derive(Default)]
pub(crate) struct StubDoor {
    stops: AtomicUsize,
    resumes: AtomicUsize,
    entered: std::sync::Mutex<Option<mpsc::Sender<()>>>,
    hold: std::sync::Mutex<Option<mpsc::Receiver<()>>>,
}

impl StubDoor {
    fn holding(entered: mpsc::Sender<()>, hold: mpsc::Receiver<()>) -> StubDoor {
        StubDoor {
            entered: std::sync::Mutex::new(Some(entered)),
            hold: std::sync::Mutex::new(Some(hold)),
            ..StubDoor::default()
        }
    }
}

impl EngineDoor for StubDoor {
    fn stop(&self) -> bool {
        self.stops.fetch_add(1, Ordering::SeqCst);
        if let Some(entered) = self.entered.lock().unwrap().take() {
            let _ = entered.send(());
        }
        // Taken, so only the first stop is held; a later one, which no correct run makes, is not.
        let held = self.hold.lock().unwrap().take();
        if let Some(go) = held {
            let _ = go.recv();
        }
        true
    }

    fn resume(&self) -> Resumed {
        self.resumes.fetch_add(1, Ordering::SeqCst);
        Resumed::Running
    }
}

fn waiting(payload: StubPayload, hook: Arc<InstallHook>, bytes: &[u8]) -> std::sync::Mutex<Option<Waiting<StubPayload>>> {
    std::sync::Mutex::new(Some(Waiting::new(payload, bytes.to_vec(), hook)))
}

/// THE INSTALLER DID NOT START: the engine the hook stopped is started again exactly once, the
/// bytes the installer was handed are not kept, and the latch and the fence are free again.
#[test]
fn an_installer_that_did_not_start_resumes_the_engine_once_and_keeps_no_bytes() {
    let door = Arc::new(StubDoor::default());
    let hook = Arc::new(InstallHook::new(door.clone()));
    let pending = waiting(StubPayload::new(&hook, true, Start::Fails), hook, b"v1");
    let (latch, fence) = (AtomicBool::new(false), fence_for_tests(Duration::from_secs(30)));

    let outcome = attempt(&latch, fence, &pending, |_| {});

    assert!(matches!(outcome, Attempt::NotStarted(_, Resumed::Running)), "{outcome:?}");
    assert_eq!(door.stops.load(Ordering::SeqCst), 1, "the hook did not stop the engine once");
    assert_eq!(door.resumes.load(Ordering::SeqCst), 1, "the engine was not started again exactly once");
    assert!(!pending.lock().unwrap().as_ref().unwrap().holds_bytes(), "the installer's bytes are still kept");
    assert!(!latch.load(Ordering::SeqCst), "the latch outlived a start that failed");
    assert!(!fence.must_wait(), "the fence outlived the install");
}

/// THE POSITIVE ARM: an installer never prepared never ran the hook, so the engine was never
/// stopped and nothing starts it again; and one that replaced the app owes no resume either.
#[test]
fn an_installer_never_prepared_or_one_that_replaced_the_app_resumes_nothing() {
    for (prepares, start, expect_stops) in [(false, Start::Fails, 0), (true, Start::Replaces, 1)] {
        let door = Arc::new(StubDoor::default());
        let hook = Arc::new(InstallHook::new(door.clone()));
        let pending = waiting(StubPayload::new(&hook, prepares, start), hook, b"v1");
        let latch = AtomicBool::new(false);
        let outcome = attempt(&latch, fence_for_tests(Duration::from_secs(30)), &pending, |_| {});
        match (prepares, &outcome) {
            (false, Attempt::NotPrepared(_)) => assert!(!latch.load(Ordering::SeqCst)),
            (true, Attempt::Installed) => assert!(latch.load(Ordering::SeqCst), "a restart under way let a press in"),
            _ => panic!("{prepares} {start:?}: {outcome:?}"),
        }
        assert_eq!(door.stops.load(Ordering::SeqCst), expect_stops, "{start:?}");
        assert_eq!(door.resumes.load(Ordering::SeqCst), 0, "{start:?}: an engine was started again");
    }
}

/// THE PRESS AFTER A START THAT FAILED FETCHES AND VERIFIES AGAIN: the installer is handed what the
/// retry's fetch returned, never the bytes it was handed the first time, and the flow is told.
#[test]
fn the_press_after_a_failed_start_fetches_again_and_never_installs_the_kept_bytes() {
    let door = Arc::new(StubDoor::default());
    let hook = Arc::new(InstallHook::new(door.clone()));
    let payload = StubPayload::new(&hook, true, Start::Fails).answering(vec![Ok(b"v1, fetched again".to_vec())]);
    let pending = waiting(payload, hook, b"v1");
    let (latch, fence) = (AtomicBool::new(false), fence_for_tests(Duration::from_secs(30)));
    let mut told = Vec::new();

    assert!(matches!(attempt(&latch, fence, &pending, |s| told.push(s)), Attempt::NotStarted(..)));
    assert!(told.is_empty(), "the first press fetched: {told:?}");
    assert!(matches!(attempt(&latch, fence, &pending, |s| told.push(s)), Attempt::NotStarted(..)));

    let held = pending.lock().unwrap();
    let payload = &held.as_ref().unwrap().payload;
    assert_eq!(payload.fetches(), 1, "the retry did not fetch the payload again");
    assert_eq!(payload.handed(), vec![b"v1".to_vec(), b"v1, fetched again".to_vec()], "a retry installed kept bytes");
    assert_eq!(told, vec![Signal::Refetching, Signal::Downloaded]);
}

/// A RETRY WHOSE PAYLOAD NO LONGER VERIFIES HANDS THE INSTALLER NOTHING. The fetch answers what the
/// plugin's primitive says over the committed fixture with one byte changed, against the shipped key.
#[test]
fn a_retry_whose_payload_no_longer_verifies_hands_the_installer_nothing() {
    let pk = minisign_public_key();
    let sig = minisign_signature(&fs::read_to_string(fixtures_dir().join("payload.bin.sig")).unwrap());
    let mut bytes = fs::read(fixtures_dir().join("payload.bin")).unwrap();
    assert!(pk.verify(&bytes, &sig, true).is_ok(), "the fixture does not verify, so this measures nothing");
    bytes[0] ^= 0x01;
    let refetched = pk.verify(&bytes, &sig, true).map(|_| bytes.clone()).map_err(|err| format!("{err:?}"));
    assert!(refetched.is_err(), "the changed fixture verified, so this measures nothing");

    let door = Arc::new(StubDoor::default());
    let hook = Arc::new(InstallHook::new(door.clone()));
    let payload = StubPayload::new(&hook, true, Start::Fails).answering(vec![refetched]);
    let pending = waiting(payload, hook, b"v1");
    let (latch, fence) = (AtomicBool::new(false), fence_for_tests(Duration::from_secs(30)));
    assert!(matches!(attempt(&latch, fence, &pending, |_| {}), Attempt::NotStarted(..)));

    let outcome = attempt(&latch, fence, &pending, |_| {});

    assert!(matches!(outcome, Attempt::FetchFailed(_)), "{outcome:?}");
    let held = pending.lock().unwrap();
    let waiting = held.as_ref().unwrap();
    assert_eq!(waiting.payload.handed(), vec![b"v1".to_vec()], "an installer was handed bytes that did not verify");
    assert!(!waiting.holds_bytes(), "the next press would install without fetching");
    assert_eq!(door.stops.load(Ordering::SeqCst), 1, "the engine was stopped for nothing");
}

/// A SECOND PRESS DURING THE HOOK IS A NO-OP: while the first press waits in the hook for the
/// engine, a second one is answered at once and starts no install of its own.
#[test]
fn a_second_press_while_the_hook_stops_the_engine_changes_nothing() {
    let (entered_tx, entered) = mpsc::channel();
    let (go, hold) = mpsc::channel::<()>();
    let door = Arc::new(StubDoor::holding(entered_tx, hold));
    let hook = Arc::new(InstallHook::new(door.clone()));
    let pending = Arc::new(waiting(StubPayload::new(&hook, true, Start::Fails), hook, b"v1"));
    let latch = Arc::new(AtomicBool::new(false));
    let fence = fence_for_tests(Duration::from_secs(30));
    let first = {
        let (pending, latch) = (Arc::clone(&pending), Arc::clone(&latch));
        thread::spawn(move || attempt(&latch, fence, &pending, |_| {}))
    };
    entered.recv_timeout(Duration::from_secs(10)).expect("the hook never ran");

    let (answer_tx, answer) = mpsc::channel();
    {
        let (pending, latch) = (Arc::clone(&pending), Arc::clone(&latch));
        thread::spawn(move || {
            let _ = answer_tx.send(attempt(&latch, fence, &pending, |_| {}));
        });
    }
    let second = answer.recv_timeout(Duration::from_secs(2));
    drop(go);
    let first = first.join().unwrap();

    assert!(matches!(second, Ok(Attempt::Busy)), "the second press was not refused at once: {second:?}");
    assert!(matches!(first, Attempt::NotStarted(..)), "{first:?}");
    assert_eq!(pending.lock().unwrap().as_ref().unwrap().payload.handed().len(), 1, "a second install started");
    assert_eq!(door.stops.load(Ordering::SeqCst), 1, "the engine was stopped twice");
}

/// THE HOOK RECORDS, THEN STOPS, AND DOES NOTHING ELSE: no resume, and its line says the engine
/// left. Armed again by each attempt, so a failure before it is never read as one after it.
#[test]
fn the_hook_records_that_it_ran_stops_the_engine_and_starts_nothing() {
    let door = Arc::new(StubDoor::default());
    let hook = InstallHook::new(door.clone());
    assert!(!hook.ran());
    let lines = captured(|| hook.run());
    assert!(hook.ran(), "the hook did not record that it ran");
    assert_eq!(door.stops.load(Ordering::SeqCst), 1);
    assert_eq!(door.resumes.load(Ordering::SeqCst), 0, "the hook started the engine again");
    assert_eq!(lines.len(), 1);
    let seen = as_json(&lines[0]);
    assert_eq!(seen["event"], serde_json::json!("updater_hook"));
    assert_eq!(seen["engineLeft"], serde_json::json!("true"));
    hook.arm();
    assert!(!hook.ran(), "a new attempt inherited the last one's record");
}

/// THE INSTALL'S STOP IS A RESTART: the hook stops the shell's real engine through `ShellDoor`, and
/// the engine reads the `leaving` frame last before its EOF, so it keeps the organizer claim for the
/// copy the installer starts. Driven against the stand-in engine, never a stub door.
#[cfg(feature = "local-engine")]
#[test]
fn the_hook_stops_the_engine_as_a_restart() {
    use crate::engine::tests::{is_the_restart_frame, quick, wait_for, Fixture};
    use crate::engine::{Engine, EngineState, Shell};
    let _live = crate::inherited_fds::tests::live_process();
    let fixture = Fixture::new("hook-restart");
    let shell = Arc::new(Shell::around(Engine::spawn_with(fixture.launch("record"), quick())));
    wait_for(
        || matches!(shell.engine().state(), EngineState::Serving { .. }),
        Duration::from_secs(20),
        "the engine to announce itself",
    );
    let hook = super::InstallHook::new(Arc::new(super::ShellDoor(Arc::clone(&shell))));

    hook.run();

    let frames = fixture.frames();
    assert!(frames.last().is_some_and(is_the_restart_frame), "{frames:?}");
    assert_eq!(fixture.exits(), 1, "the engine did not leave for the installer");
}

/// AN INSTALLER THAT DID NOT START LEAVES THE RELEASE ON OFFER AND SAYS SO: the same press installs
/// it, the dialog is not asked again, and the report carries the instant the window keys its
/// sentence on, until the press's fetch begins.
#[test]
fn an_installer_that_did_not_start_leaves_the_release_on_offer_and_the_report_says_so() {
    let at = 1_700_000_000_000u64;
    let mut flow = ready();
    let kind = InstallKind::WindowsSetup;
    assert_eq!(report(&flow, None, "0.9.1", kind)["notStartedAt"], serde_json::Value::Null, "an ordinary ready says it");

    flow.apply(Signal::InstallerDidNotStart { at_unix_ms: at });
    assert_eq!(flow.stage(), &Stage::Ready("0.9.2".into()));
    assert_eq!(flow.press(), Press::Restart);
    assert_eq!(flow.menu_label(), "Restart to Install 0.9.2");
    assert!(!flow.should_prompt(), "the one dialog was owed again");
    let seen = report(&flow, None, "0.9.1", kind);
    assert_eq!(seen["notStartedAt"], serde_json::json!(at));
    assert_eq!(seen["canInstall"], serde_json::json!(true));
    assert_eq!(field(&seen, "state"), "ready");

    flow.apply(Signal::Refetching);
    assert_eq!(flow.stage(), &Stage::Downloading("0.9.2".into()));
    assert_eq!(report(&flow, None, "0.9.1", kind)["notStartedAt"], serde_json::Value::Null);
    flow.apply(Signal::Downloaded);
    assert_eq!(flow.stage(), &Stage::Ready("0.9.2".into()));
    assert!(!flow.should_prompt(), "a press already pressed was asked about again");

    flow.apply(Signal::InstallerDidNotStart { at_unix_ms: at + 1 });
    flow.apply(Signal::Failed);
    flow.apply(Signal::CheckStarted);
    assert_eq!(flow.not_started_at(), None, "a new cycle carried the last release's sentence");
}

/// A CYCLE A PERSON PRESSED FOR CARRIES THE PRESS: the window asks about its ready at once, keyed by
/// that instant, while a cycle nobody pressed for keeps the once-a-day ask.
#[test]
fn a_pressed_check_carries_its_instant_through_ready_and_a_scheduled_one_does_not() {
    let at = 1_700_000_000_000u64;
    let kind = InstallKind::AppImage;
    let mut flow = Flow::default();
    flow.apply(Signal::Pressed { at_unix_ms: at });
    assert_eq!(flow.pressed_at(), None, "a press outside a starting check was kept");

    flow.apply(Signal::CheckStarted);
    flow.apply(Signal::Pressed { at_unix_ms: at });
    flow.apply(Signal::Offered("0.9.2".into()));
    flow.apply(Signal::Downloaded);
    assert_eq!(report(&flow, None, "0.9.1", kind)["pressedAt"], serde_json::json!(at));

    flow.apply(Signal::Failed);
    flow.apply(Signal::CheckStarted);
    assert_eq!(report(&flow, None, "0.9.1", kind)["pressedAt"], serde_json::Value::Null, "a scheduled cycle carried the last press");
}

/// THE PLUGIN'S OWN SIGNED-VERSION CHECK SEES NO VERSION IN OUR SIGNATURES, AND STAYS OFF. 2.12.0
/// reads a `version:` field of the verified trusted comment and refuses one that disagrees with the
/// feed; `requireSignedVersion` would refuse a comment with none. Our signer writes `timestamp` and
/// `file` only, the release riding in `file`, so the plugin admits our releases and the switch,
/// like `allowDowngrades`, must stay off.
#[test]
fn our_signers_trusted_comment_names_no_version_field_and_the_signature_still_verifies() {
    // The plugin's reader as 2.12.0 writes it (`signed_version`, src/updater.rs:1600-1604).
    fn plugin_signed_version(comment: &str) -> Option<&str> {
        comment.split('\t').find_map(|field| field.strip_prefix("version:"))
    }
    assert_eq!(plugin_signed_version("timestamp:1700000000\tfile:app.zip\tversion:1.2.3"), Some("1.2.3"));

    let pk = minisign_public_key();
    let payload = fs::read(fixtures_dir().join("payload.bin")).unwrap();
    for name in ["payload.bin.sig", "payload-versioned.bin.sig", "payload-forged-untrusted.bin.sig"] {
        let sig_b64 = fs::read_to_string(fixtures_dir().join(name)).unwrap();
        let sig = minisign_signature(&sig_b64);
        assert_eq!(plugin_signed_version(sig.trusted_comment()), None, "{name}: the plugin would compare a version");
        pk.verify(&payload, &sig, true).unwrap_or_else(|err| panic!("{name} no longer verifies: {err:?}"));
    }
    let versioned = fs::read_to_string(fixtures_dir().join("payload-versioned.bin.sig")).unwrap();
    assert!(signed_release(&versioned).is_some(), "the pipeline's shape no longer names its release");

    let conf: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(manifest_dir().join("tauri.conf.json")).unwrap()).unwrap();
    let updater = &conf["plugins"]["updater"];
    for switch in ["requireSignedVersion", "require-signed-version", "allowDowngrades", "allow-downgrades"] {
        assert!(
            updater.get(switch).map_or(true, |on| on == &serde_json::json!(false)),
            "{switch} is on in tauri.conf.json"
        );
    }
}

/* ── INSTALLED AT THE NEXT RESTART ─────────────────────────────────────────────────────────────
 *
 * With Settings' switch on (the default) a verified release goes in when the app quits, or at the
 * next launch for an AppImage staged beside itself. Never while a send waits, never through the
 * fence the loop's last event closed, never fetched at quit, and a staged release is verified
 * again before it is used. */

use super::{
    appimage_launch_put, at_quit, auto_at, failure_stands, keep_quit_outcome, launch_apply, plain_launch,
    press_now, quit_install, report_with, setup_parameters, standing_of, verify_staged, windows_launch_put,
    AtLaunch, AtQuit, AutoAt, Held, Launch, Policy, QuitFacts, QuitInstall, SendHold, Skip, Standing, HOLD_FOR,
};
use std::ffi::{OsStr, OsString};
use crate::appimage_stage::{self, tests::Bed, Failure, PolicyRead};

/// Every fact a quit reads, each allowing the install.
fn quitting() -> QuitFacts {
    QuitFacts {
        ready: true,
        payload: true,
        auto: true,
        failed_before: false,
        send_waits: false,
        self_applies: true,
        replaceable: true,
        session_ending: false,
        busy: false,
        restarting: false,
    }
}

#[test]
fn the_install_at_quit_goes_in_only_when_every_fact_allows_it() {
    assert_eq!(quit_install(quitting()), QuitInstall::Install);
    let rows = [
        (QuitFacts { busy: true, ..quitting() }, Skip::Busy),
        (QuitFacts { self_applies: false, ..quitting() }, Skip::CannotSelfApply),
        (QuitFacts { ready: false, ..quitting() }, Skip::NotReady),
        (QuitFacts { payload: false, ..quitting() }, Skip::NoPayload),
        (QuitFacts { auto: false, ..quitting() }, Skip::AskFirst),
        // Its install at quit or launch failed once: it waits for a press, so a quit never loops.
        (QuitFacts { failed_before: true, ..quitting() }, Skip::FailedBefore),
        (QuitFacts { send_waits: true, ..quitting() }, Skip::SendWaits),
        (QuitFacts { replaceable: false, ..quitting() }, Skip::NeedsPermission),
        // Windows ending the session: tao hands WM_ENDSESSION over as the loop's exit, and an
        // installer started then can be cut off half-way.
        (QuitFacts { session_ending: true, ..quitting() }, Skip::SessionEnding),
    ];
    for (facts, skip) in rows {
        assert_eq!(quit_install(facts), QuitInstall::Skip(skip), "{facts:?}");
    }
    let names: Vec<&str> = rows.iter().map(|(_, skip)| skip.as_str()).collect();
    assert_eq!(
        names,
        [
            "busy",
            "cannotSelfApply",
            "notReady",
            "noPayload",
            "askFirst",
            "failedBefore",
            "sendWaits",
            "needsPermission",
            "sessionEnding"
        ]
    );
}

fn holding(payload: StubPayload, hook: Arc<InstallHook>, held: Held) -> std::sync::Mutex<Option<Waiting<StubPayload>>> {
    std::sync::Mutex::new(Some(Waiting::holding(payload, held, hook)))
}

#[test]
fn the_install_at_quit_runs_past_the_closed_fence_and_never_fetches() {
    let door = Arc::new(StubDoor::default());
    let hook = Arc::new(InstallHook::new(door.clone()));
    let pending = waiting(StubPayload::new(&hook, true, Start::Replaces), hook, b"v2");
    let (latch, fence) = (AtomicBool::new(false), fence_for_tests(Duration::from_secs(30)));
    fence.close_for_exit();
    assert!(matches!(attempt(&latch, fence, &pending, |_| {}), Attempt::Closed), "a press got past the closed fence");

    assert_eq!(at_quit(&latch, &pending, quitting()), AtQuit::Installed);

    let held = pending.lock().unwrap();
    let payload = &held.as_ref().unwrap().payload;
    assert_eq!(payload.quit_handed(), vec![b"v2".to_vec()], "the quit did not install the verified bytes");
    assert_eq!(payload.quit_restarts(), vec![false], "a quit started the app again");
    assert!(payload.handed().is_empty(), "the quit ran the press's install, which starts the app again");
    assert_eq!(payload.fetches(), 0, "the quit fetched");
    assert!(latch.load(Ordering::SeqCst), "the latch let go while the app goes");
    assert_eq!(door.resumes.load(Ordering::SeqCst), 0, "the quit started the engine again");
}

#[test]
fn the_install_at_quit_skips_a_busy_latch_and_fetches_no_release_it_does_not_hold() {
    let hook = Arc::new(InstallHook::new(Arc::new(StubDoor::default())));
    let pending = waiting(StubPayload::new(&hook, true, Start::Replaces), Arc::clone(&hook), b"v2");
    assert_eq!(at_quit(&AtomicBool::new(true), &pending, quitting()), AtQuit::Skipped(Skip::Busy));
    // An installer that did not start took the bytes; the quit fetches nothing to replace them.
    let gone = holding(StubPayload::new(&hook, true, Start::Replaces), hook, Held::Nothing);
    let latch = AtomicBool::new(false);
    assert_eq!(at_quit(&latch, &gone, quitting()), AtQuit::Skipped(Skip::NoPayload));
    assert!(!latch.load(Ordering::SeqCst), "a quit that installed nothing kept the latch");
    for slot in [&pending, &gone] {
        let held = slot.lock().unwrap();
        let payload = &held.as_ref().unwrap().payload;
        assert_eq!(payload.fetches(), 0);
        assert!(payload.quit_handed().is_empty());
    }
}

#[test]
fn a_staged_release_is_read_back_for_the_quit_and_one_that_is_gone_installs_nothing() {
    let hook = Arc::new(InstallHook::new(Arc::new(StubDoor::default())));
    let gone = StubPayload::new(&hook, true, Start::Replaces).staged(Err("no staged release".into()));
    let pending = holding(gone, Arc::clone(&hook), Held::Staged);
    assert_eq!(at_quit(&AtomicBool::new(false), &pending, quitting()), AtQuit::Failed("no staged release".into()));
    assert!(pending.lock().unwrap().as_ref().unwrap().payload.quit_handed().is_empty(), "an installer was handed nothing read");

    let verified = StubPayload::new(&hook, true, Start::Replaces).staged(Ok(b"v2, read back".to_vec()));
    let pending = holding(verified, hook, Held::Staged);
    assert_eq!(at_quit(&AtomicBool::new(false), &pending, quitting()), AtQuit::Installed);
    assert_eq!(pending.lock().unwrap().as_ref().unwrap().payload.quit_handed(), vec![b"v2, read back".to_vec()]);
}

#[test]
fn while_a_send_waits_no_press_and_no_menu_item_installs_and_the_hold_lapses() {
    let flow = ready();
    assert_eq!(press_now(&flow, false), Press::Restart);
    assert_eq!(press_now(&flow, true), Press::Nothing, "a press installs while a send waits");
    assert_eq!(menu_text(InstallKind::AppImage, &flow, true), ("Restart to Install 0.9.2".to_string(), false));
    assert!(menu_text(InstallKind::AppImage, &flow, false).1);
    // A check installs nothing, so the hold leaves it alone.
    assert_eq!(press_now(&Flow::default(), true), Press::Check);

    let hold = SendHold::default();
    let at = Instant::now();
    assert!(!hold.held(at));
    hold.set(true, at);
    assert!(hold.held(at + HOLD_FOR - Duration::from_millis(1)));
    assert!(!hold.held(at + HOLD_FOR), "a window that went away holds the install for ever");
    hold.set(false, at);
    assert!(!hold.held(at), "the send's end did not let go");
}

use super::{menu_pick, MenuPick, RestartAsk, RESTART_ASKED_EVENT, RESTART_ASK_BOUND};

#[test]
fn the_menus_restart_asks_a_window_that_can_save_and_presses_everything_else() {
    let mut downloading = Flow::default();
    downloading.apply(Signal::CheckStarted);
    downloading.apply(Signal::Offered("0.9.2".into()));
    let mut failed = Flow::default();
    failed.apply(Signal::CheckStarted);
    failed.apply(Signal::Failed);
    assert_eq!(menu_pick(&ready(), false, true), MenuPick::AskWindow);
    assert_eq!(menu_pick(&ready(), false, false), MenuPick::Press(Press::Restart), "no window restarts at once");
    assert_eq!(menu_pick(&ready(), true, true), MenuPick::Press(Press::Nothing), "asked while a send waits");
    for held in [false, true] {
        for window in [false, true] {
            assert_eq!(menu_pick(&Flow::default(), held, window), MenuPick::Press(Press::Check));
            assert_eq!(menu_pick(&failed, held, window), MenuPick::Press(Press::Check));
            assert_eq!(menu_pick(&downloading, held, window), MenuPick::Press(Press::Nothing));
        }
    }
}

#[test]
fn one_ask_stands_at_a_time_and_is_answered_or_lapsed_once() {
    let asks = RestartAsk::default();
    let at = Instant::now();
    let a = asks.ask(at).expect("the first ask");
    assert_eq!(asks.ask(at), None, "a second menu press asked again");
    assert!(asks.answer());
    assert!(!asks.lapse(a), "the timer pressed after the window did");
    let b = asks.ask(at).expect("a new ask after the answer");
    assert!(asks.lapse(b));
    assert!(!asks.lapse(b), "one ask lapsed twice");
    assert!(!asks.answer());
    // An ask whose timer never ran does not hold the item for ever.
    let old = RestartAsk::default();
    assert!(old.ask(at).is_some());
    assert!(old.ask(at + RESTART_ASK_BOUND).is_some());
}

#[test]
fn the_ask_outlasts_the_windows_save_and_names_the_windows_event() {
    assert!(RESTART_ASK_BOUND > Duration::from_millis(3_000));
    assert_eq!(RESTART_ASKED_EVENT, "updater://restart-asked");
}

#[test]
fn the_window_is_told_the_switch_the_hold_and_whether_the_quit_installs() {
    let on = Standing { auto_install: true, held: false, installs_on_quit: true, auto_at: Some(AutoAt::Quit), ..Standing::default() };
    let seen = report_with(&ready(), None, "0.9.1", InstallKind::AppImage, on);
    assert_eq!(seen["autoInstall"], serde_json::json!(true));
    assert_eq!(seen["held"], serde_json::json!(false));
    assert_eq!(seen["installsOnQuit"], serde_json::json!(true));
    assert_eq!(seen["canInstall"], serde_json::json!(true));
    assert_eq!(seen["autoInstallsAt"], serde_json::json!("quit"));
    assert_eq!(seen["installFailedAt"], serde_json::Value::Null);

    let held = report_with(&ready(), None, "0.9.1", InstallKind::AppImage, Standing { held: true, installs_on_quit: false, ..on });
    assert_eq!(held["held"], serde_json::json!(true));
    assert_eq!(held["canInstall"], serde_json::json!(false), "the pane offers Restart while a send waits");
    assert_eq!(held["state"], serde_json::json!("ready"));

    let asks = report_with(&ready(), None, "0.9.1", InstallKind::AppImage, Standing::default());
    assert_eq!(asks["autoInstall"], serde_json::json!(false));
    assert_eq!(asks["installsOnQuit"], serde_json::json!(false));
    assert_eq!(asks["autoInstallsAt"], serde_json::Value::Null);
}

/* WHAT SETTINGS SAYS UNDER THE SWITCH is what the shell will do on this copy: an AppImage or a
   Windows setup that can stage beside itself installs at its next start too; the macOS app installs
   as it quits; where replacing the app needs a password, nothing goes in without Restart. */
#[test]
fn the_switch_says_when_this_copy_installs_and_never_more() {
    use InstallKind::*;
    assert_eq!(auto_at(AppImage, true, true), Some(AutoAt::QuitOrLaunch));
    assert_eq!(auto_at(AppImage, true, false), Some(AutoAt::Quit), "an AppImage that cannot stage");
    // A session end skips the quit's install on Windows, so the staged setup runs at the next launch.
    assert_eq!(auto_at(WindowsSetup, true, true), Some(AutoAt::QuitOrLaunch), "the Windows setup stages for a launch");
    assert_eq!(auto_at(WindowsSetup, true, false), Some(AutoAt::Quit), "a Windows setup that cannot stage");
    assert_eq!(auto_at(MacBundle, true, true), Some(AutoAt::Quit), "the macOS app installs at a start");
    assert_eq!(auto_at(MacBundle, false, true), Some(AutoAt::Restart));
    assert_eq!(auto_at(AppImage, false, true), Some(AutoAt::Restart));
    for kind in [Deb, Rpm, LinuxPackage, Flatpak, MacAppStore, Unpackaged] {
        assert_eq!(auto_at(kind, true, true), None, "{}", kind.as_str());
    }
    let names: Vec<&str> = [AutoAt::QuitOrLaunch, AutoAt::Quit, AutoAt::Restart].iter().map(|at| at.as_str()).collect();
    assert_eq!(names, ["quitOrLaunch", "quit", "restart"]);
}

/* ── AN AUTOMATIC INSTALL THAT FAILS IS SAID, AND NEVER LOOPS ─────────────────────────────────────
 *
 * A quit or a launch installs with no window on screen, so a failure there used to be a log line
 * only: the next launch fetched the release again, promised the quit again, and the next quit
 * failed the same way, every session. Now it is kept beside the policy file: the next launch's
 * report names it (the window's line says so, with Retry through the press, which speaks), no quit
 * tries that release by itself again, and a newer release or an install ends it. */

#[test]
fn an_install_at_quit_that_fails_is_kept_and_the_next_report_says_so_and_promises_no_quit() {
    let bed = Bed::new("quit-failed");
    let hook = Arc::new(InstallHook::new(Arc::new(StubDoor::default())));
    let pending = waiting(StubPayload::new(&hook, false, Start::Replaces), hook, b"v2");
    let outcome = at_quit(&AtomicBool::new(false), &pending, quitting());
    assert_eq!(outcome, AtQuit::Failed("the installer could not be written".into()));

    keep_quit_outcome(&bed.data, "0.9.2", &outcome, 1_761_000_000_000);
    let kept = appimage_stage::read_failure(&bed.data).expect("the failure was only logged");
    assert_eq!((kept.version.as_str(), kept.at.as_str()), ("0.9.2", "quit"));

    // The next launch, the same release on offer again.
    let failed = Some(&kept).filter(|failed| failure_stands(failed, "0.9.1", Some("0.9.2")));
    let standing = standing_of(true, quitting(), failed, Some(AutoAt::QuitOrLaunch));
    let seen = report_with(&ready(), None, "0.9.1", InstallKind::AppImage, standing);
    assert_eq!(seen["installsOnQuit"], serde_json::json!(false), "the quit is promised again");
    assert_eq!(seen["installFailedAt"], serde_json::json!(1_761_000_000_000u64));
    assert_eq!(seen["canInstall"], serde_json::json!(true), "Retry has no press to go through");
    assert_eq!(quit_install(QuitFacts { failed_before: true, ..quitting() }), QuitInstall::Skip(Skip::FailedBefore));

    // An install ends it.
    keep_quit_outcome(&bed.data, "0.9.2", &AtQuit::<String>::Installed, 1);
    assert_eq!(appimage_stage::read_failure(&bed.data), None);
}

#[test]
fn a_kept_failure_stands_only_for_its_release_and_only_while_it_is_newer_than_the_one_running() {
    let failure = Failure { version: "0.9.2".into(), error_class: "Io".into(), at: "quit".into(), at_unix_ms: 1 };
    assert!(failure_stands(&failure, "0.9.1", None), "at launch, before the check");
    assert!(failure_stands(&failure, "0.9.1", Some("0.9.2")));
    assert!(!failure_stands(&failure, "0.9.1", Some("0.9.3")), "a newer release is on offer");
    assert!(!failure_stands(&failure, "0.9.2", None), "it went in after all");
    assert!(!failure_stands(&failure, "0.9.3", None));
    assert!(!failure_stands(&Failure { version: "garbled".into(), ..failure.clone() }, "0.9.1", None));
}

#[test]
fn the_switch_is_on_without_a_file_and_off_when_it_says_ask_or_cannot_be_read() {
    assert_eq!(Policy::read(&PolicyRead::Missing), Policy::Auto);
    assert_eq!(Policy::read(&PolicyRead::Text("auto\n".into())), Policy::Auto);
    assert_eq!(Policy::read(&PolicyRead::Text("ask\n".into())), Policy::Ask);
    assert_eq!(Policy::read(&PolicyRead::Text("yes please".into())), Policy::Ask);
    assert_eq!(Policy::read(&PolicyRead::Unreadable), Policy::Ask);
    let bed = Bed::new("policy-switch");
    for policy in [Policy::Ask, Policy::Auto] {
        appimage_stage::write_policy(&bed.data, policy.word()).unwrap();
        assert_eq!(Policy::read(&appimage_stage::read_policy(&bed.data)), policy);
    }
}

#[test]
fn a_staged_release_verifies_only_as_signed_newer_and_for_this_asset() {
    let payload = fs::read(fixtures_dir().join("payload.bin")).unwrap();
    let (sig, key) = (versioned_sig_b64(), shipped_pubkey());
    assert_eq!(verify_staged(&payload, &sig, &key, "0.13.2", "0.13.3", ASSET), Some(semver::Version::parse("0.13.3").unwrap()));
    assert_eq!(verify_staged(&payload, &sig, &key, "0.13.3", "0.13.3", ASSET), None, "the version running");
    assert_eq!(verify_staged(&payload, &sig, &key, "0.14.0", "0.13.3", ASSET), None, "a downgrade");
    assert_eq!(verify_staged(&payload, &sig, &key, "0.13.2", "0.13.4", ASSET), None, "a record that names another version");
    assert_eq!(verify_staged(&payload, &sig, &key, "0.13.2", "0.13.3", "ohmail-linux-aarch64.AppImage"), None, "another asset");
    let mut flipped = payload.clone();
    flipped[0] ^= 0x01;
    assert_eq!(verify_staged(&flipped, &sig, &key, "0.13.2", "0.13.3", ASSET), None, "one flipped byte");
    let legacy = fs::read_to_string(fixtures_dir().join("payload.bin.sig")).unwrap();
    assert_eq!(verify_staged(&payload, &legacy, &key, "0.13.2", "0.13.3", ASSET), None, "no signed version");
    assert_eq!(verify_staged(&payload, &sig, "not a key", "0.13.2", "0.13.3", ASSET), None);
}

/// A bed with the fixture release staged beside its image, signed as 0.13.3 for this asset.
fn staged_bed(name: &str) -> Bed {
    let bed = Bed::new(name);
    let payload = fs::read(fixtures_dir().join("payload.bin")).unwrap();
    appimage_stage::stage(&bed.data, &bed.record("0.13.3", &versioned_sig_b64()), &payload).unwrap();
    bed
}

fn at_launch(bed: &Bed, running: &str, policy: Policy, asset: &str) -> AtLaunch {
    let key = shipped_pubkey();
    let launch = Launch { dir: &bed.data, image: &bed.image, running, pubkey: &key, policy, expected_asset: asset };
    launch_apply(&launch, appimage_launch_put(&bed.data, &bed.image))
}

#[test]
fn a_launch_applies_a_staged_release_only_when_everything_matches() {
    let bed = staged_bed("launch-applies");
    assert_eq!(at_launch(&bed, "0.13.2", Policy::Auto, ASSET), AtLaunch::Applied(semver::Version::parse("0.13.3").unwrap()));
    assert_eq!(fs::read(&bed.image).unwrap(), fs::read(fixtures_dir().join("payload.bin")).unwrap());
    assert_eq!(appimage_stage::read_record(&bed.data), None, "the record outlived its apply");
    // The copy it started, on the version it installed, finds nothing to do.
    assert_eq!(at_launch(&bed, "0.13.3", Policy::Auto, ASSET), AtLaunch::Nothing);
}

/// The launch refuses, the image is the old one byte for byte, and nothing is left to retry.
fn refused(bed: &Bed, running: &str, policy: Policy, asset: &str) {
    let outcome = at_launch(bed, running, policy, asset);
    assert!(matches!(outcome, AtLaunch::Refused(_)), "{outcome:?}");
    assert_eq!(fs::read(&bed.image).unwrap(), b"the old image", "the image was touched");
    assert_eq!(appimage_stage::read_record(&bed.data), None, "the record is kept for the next launch");
    assert!(!appimage_stage::staged_path(&bed.image).unwrap().exists(), "the staged release is kept");
    assert_eq!(appimage_stage::read_failure(&bed.data), None, "a refusal was kept as a failed install");
}

/// The launch could not put the release in: kept for the line, the staged release discarded.
fn failed_at_launch(bed: &Bed, reason: &'static str) {
    assert_eq!(at_launch(bed, "0.13.2", Policy::Auto, ASSET), AtLaunch::Refused(reason));
    let kept = appimage_stage::read_failure(&bed.data).expect("the failed launch install was only logged");
    assert_eq!((kept.version.as_str(), kept.at.as_str()), ("0.13.3", "launch"));
    assert!(kept.at_unix_ms > 0);
    assert_eq!(appimage_stage::read_record(&bed.data), None, "the record is kept for the next launch to retry");
}

#[test]
fn a_launch_that_cannot_put_the_release_in_keeps_the_failure_for_the_line() {
    // The staged release is gone.
    let gone = staged_bed("launch-missing");
    fs::remove_file(appimage_stage::staged_path(&gone.image).unwrap()).unwrap();
    failed_at_launch(&gone, "missing");
    assert_eq!(fs::read(&gone.image).unwrap(), b"the old image");

    // The rename over the image fails: here a folder holds its name.
    let stuck = staged_bed("launch-not-applied");
    fs::remove_file(&stuck.image).unwrap();
    fs::create_dir(&stuck.image).unwrap();
    fs::write(stuck.image.join("kept"), b"kept").unwrap();
    failed_at_launch(&stuck, "notApplied");
    assert_eq!(fs::read(stuck.image.join("kept")).unwrap(), b"kept");
}

#[test]
fn a_launch_refuses_every_mismatch_and_leaves_the_image_untouched() {
    refused(&staged_bed("launch-equal"), "0.13.3", Policy::Auto, ASSET);
    refused(&staged_bed("launch-older"), "0.14.0", Policy::Auto, ASSET);
    refused(&staged_bed("launch-switch-off"), "0.13.2", Policy::Ask, ASSET);
    refused(&staged_bed("launch-other-asset"), "0.13.2", Policy::Auto, "ohmail-linux-aarch64.AppImage");

    let flipped = staged_bed("launch-flipped");
    let staged = appimage_stage::staged_path(&flipped.image).unwrap();
    let mut bytes = fs::read(&staged).unwrap();
    bytes[0] ^= 0x01;
    fs::write(&staged, bytes).unwrap();
    refused(&flipped, "0.13.2", Policy::Auto, ASSET);

    // A record written for another copy of the app: that copy's release is not this image's.
    let elsewhere = staged_bed("launch-other-image");
    let other = elsewhere.root.join("Elsewhere").join("ohmail-linux-x86_64.AppImage");
    fs::create_dir_all(other.parent().unwrap()).unwrap();
    fs::write(&other, b"another copy").unwrap();
    let payload = fs::read(fixtures_dir().join("payload.bin")).unwrap();
    let record = appimage_stage::Record { image: other.clone(), version: "0.13.3".into(), signature: versioned_sig_b64() };
    appimage_stage::stage(&elsewhere.data, &record, &payload).unwrap();
    refused(&elsewhere, "0.13.2", Policy::Auto, ASSET);
    assert_eq!(fs::read(&other).unwrap(), b"another copy", "the other copy was replaced");
}

#[test]
fn the_staged_release_is_found_beside_the_image_and_never_where_a_record_points() {
    let bed = Bed::new("launch-record-path");
    let payload = fs::read(fixtures_dir().join("payload.bin")).unwrap();
    let planted = bed.root.join("planted.AppImage");
    fs::write(&planted, &payload).unwrap();
    let record = serde_json::json!({
        "image": bed.image.to_str().unwrap(),
        "version": "0.13.3",
        "signature": versioned_sig_b64(),
        "staged": planted.to_str().unwrap(),
    });
    fs::write(bed.data.join(appimage_stage::RECORD_FILE), record.to_string()).unwrap();

    let outcome = at_launch(&bed, "0.13.2", Policy::Auto, ASSET);

    assert!(matches!(outcome, AtLaunch::Refused(_)), "{outcome:?}");
    assert_eq!(fs::read(&bed.image).unwrap(), b"the old image");
    assert_eq!(fs::read(&planted).unwrap(), payload, "a file the record named was moved");
}

/* ── WINDOWS: A RELEASE A SESSION END SKIPPED GOES IN AT THE NEXT LAUNCH ──────────────────────
 *
 * The verified setup is staged beside the exe as it downloads. A session end skips the quit's
 * install without reading it, and the next plain launch verifies it again and starts it, the
 * stage gone and a provisional failure written first: a setup that starts and then fails is never
 * run again by itself. The decision is the AppImage's, so every refusal runs nothing. */

/// What the injected run saw at the moment the launch started the setup.
struct SetupRun {
    bytes: Vec<u8>,
    parameters: OsString,
    record_left: bool,
    staged_left: bool,
    failure: Option<Failure>,
}

fn windows_at_launch(bed: &Bed, running: &str, policy: Policy, asset: &str, answer: std::io::Result<()>) -> (AtLaunch, Option<SetupRun>) {
    let key = shipped_pubkey();
    let temp = bed.root.join("Temp");
    let mut seen = None;
    let run = |setup: &Path, parameters: &OsStr| {
        seen = Some(SetupRun {
            bytes: fs::read(setup).unwrap(),
            parameters: parameters.to_os_string(),
            record_left: appimage_stage::read_record(&bed.data).is_some(),
            staged_left: appimage_stage::staged_path(&bed.image).unwrap().exists(),
            failure: appimage_stage::read_failure(&bed.data),
        });
        answer
    };
    let launch = Launch { dir: &bed.data, image: &bed.image, running, pubkey: &key, policy, expected_asset: asset };
    let outcome = launch_apply(&launch, windows_launch_put(&bed.data, &temp, &bed.image, OsStr::new("/P /UPDATE /R /ARGS"), run));
    (outcome, seen)
}

#[test]
fn a_windows_launch_starts_the_verified_setup_with_its_stage_gone_and_a_failure_written_first() {
    let bed = staged_bed("win-launch-applies");
    let (outcome, run) = windows_at_launch(&bed, "0.13.2", Policy::Auto, ASSET, Ok(()));
    assert_eq!(outcome, AtLaunch::Applied(semver::Version::parse("0.13.3").unwrap()));
    let run = run.expect("the setup was not started");
    assert_eq!(run.bytes, fs::read(fixtures_dir().join("payload.bin")).unwrap(), "the setup is not the staged release");
    assert_eq!(run.parameters, OsString::from("/P /UPDATE /R /ARGS"));
    assert!(!run.record_left && !run.staged_left, "the stage outlived the start: the next launch would run it again");
    let provisional = run.failure.expect("no failure before the start: a setup that fails later would run every launch");
    assert_eq!((provisional.version.as_str(), provisional.at.as_str()), ("0.13.3", "launch"));
    // The new version, once it runs, finds the provisional failure over.
    assert!(!failure_stands(&provisional, "0.13.3", None));
    assert_eq!(fs::read(&bed.image).unwrap(), b"the old image", "the launch wrote over the exe itself");
    let (again, run) = windows_at_launch(&bed, "0.13.2", Policy::Auto, ASSET, Ok(()));
    assert_eq!(again, AtLaunch::Nothing);
    assert!(run.is_none(), "a second launch started the setup again");
}

#[test]
fn a_windows_setup_that_does_not_start_is_kept_as_failed_with_its_class_and_nothing_stays_staged() {
    let bed = staged_bed("win-launch-not-started");
    let refused = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
    let (outcome, run) = windows_at_launch(&bed, "0.13.2", Policy::Auto, ASSET, Err(refused));
    assert!(run.is_some());
    assert_eq!(outcome, AtLaunch::Refused("notApplied"));
    let kept = appimage_stage::read_failure(&bed.data).expect("the failed start was only logged");
    assert_eq!((kept.version.as_str(), kept.at.as_str(), kept.error_class.as_str()), ("0.13.3", "launch", "PermissionDenied"));
    assert_eq!(appimage_stage::read_record(&bed.data), None);
    assert!(!appimage_stage::staged_path(&bed.image).unwrap().exists());
}

#[test]
fn a_windows_launch_starts_no_setup_on_any_mismatch() {
    let none = |bed: &Bed, running: &str, policy: Policy, asset: &str| {
        let (outcome, run) = windows_at_launch(bed, running, policy, asset, Ok(()));
        assert!(matches!(outcome, AtLaunch::Refused(_)), "{outcome:?}");
        assert!(run.is_none(), "a refused release was started");
        assert_eq!(fs::read(&bed.image).unwrap(), b"the old image");
    };
    none(&staged_bed("win-launch-equal"), "0.13.3", Policy::Auto, ASSET);
    none(&staged_bed("win-launch-older"), "0.14.0", Policy::Auto, ASSET);
    none(&staged_bed("win-launch-switch-off"), "0.13.2", Policy::Ask, ASSET);
    none(&staged_bed("win-launch-other-asset"), "0.13.2", Policy::Auto, "ohmail-linux-aarch64.AppImage");

    let flipped = staged_bed("win-launch-flipped");
    let staged = appimage_stage::staged_path(&flipped.image).unwrap();
    let mut bytes = fs::read(&staged).unwrap();
    bytes[0] ^= 0x01;
    fs::write(&staged, bytes).unwrap();
    none(&flipped, "0.13.2", Policy::Auto, ASSET);

    let elsewhere = staged_bed("win-launch-other-image");
    let other = elsewhere.root.join("Elsewhere").join("ohmail.exe");
    fs::create_dir_all(other.parent().unwrap()).unwrap();
    fs::write(&other, b"another copy").unwrap();
    let payload = fs::read(fixtures_dir().join("payload.bin")).unwrap();
    let record = appimage_stage::Record { image: other.clone(), version: "0.13.3".into(), signature: versioned_sig_b64() };
    appimage_stage::stage(&elsewhere.data, &record, &payload).unwrap();
    none(&elsewhere, "0.13.2", Policy::Auto, ASSET);

    // A record that names a path of its own: the stage is read beside the exe, never there.
    let planted_bed = Bed::new("win-launch-record-path");
    let planted = planted_bed.root.join("planted.exe");
    fs::write(&planted, &payload).unwrap();
    let named = serde_json::json!({
        "image": planted_bed.image.to_str().unwrap(),
        "version": "0.13.3",
        "signature": versioned_sig_b64(),
        "staged": planted.to_str().unwrap(),
    });
    fs::write(planted_bed.data.join(appimage_stage::RECORD_FILE), named.to_string()).unwrap();
    none(&planted_bed, "0.13.2", Policy::Auto, ASSET);
}

#[test]
fn the_launch_setup_gets_the_plugins_own_arguments_for_a_restart_with_none() {
    let conf: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(manifest_dir().join("tauri.conf.json")).unwrap()).unwrap();
    assert_eq!(setup_parameters(conf["plugins"].get("updater")), OsString::from("/P /UPDATE /R /ARGS"));
    let with = |windows: serde_json::Value| serde_json::json!({ "pubkey": "", "windows": windows });
    let rows = [
        (with(serde_json::json!({ "installMode": "quiet" })), "/S /UPDATE /R /ARGS"),
        (with(serde_json::json!({ "installMode": "basicUi" })), "/UPDATE /ARGS"),
        (with(serde_json::json!({ "installMode": "passive", "installerArgs": ["/NS", "/D=x"] })), "/P /UPDATE /R /ARGS /NS /D=x"),
        (serde_json::json!({ "pubkey": "" }), "/P /UPDATE /R /ARGS"),
    ];
    for (updater, want) in rows {
        assert_eq!(setup_parameters(Some(&updater)), OsString::from(want), "{updater}");
    }
}

#[test]
fn only_a_plain_launch_starts_the_setup_and_a_link_waits() {
    let exe = OsString::from("C:\\Apps\\ohmail\\ohmail.exe");
    assert!(plain_launch(&[exe.clone()]));
    assert!(!plain_launch(&[exe.clone(), OsString::from("mailto:?subject=hello")]));
    assert!(!plain_launch(&[exe, OsString::from("ohmail://signin")]));
    assert!(!plain_launch(&[]));
}

#[test]
fn a_session_end_leaves_the_staged_setup_unread_for_the_next_launch() {
    let hook = Arc::new(InstallHook::new(Arc::new(StubDoor::default())));
    let staged = StubPayload::new(&hook, true, Start::Replaces).staged(Ok(b"v2".to_vec()));
    let pending = holding(staged, hook, Held::Staged);
    let ending = QuitFacts { session_ending: true, ..quitting() };
    assert_eq!(at_quit(&AtomicBool::new(false), &pending, ending), AtQuit::Skipped(Skip::SessionEnding));
    let slot = pending.lock().unwrap();
    let waiting = slot.as_ref().unwrap();
    assert_eq!(waiting.payload.staged_reads.load(Ordering::SeqCst), 0, "the session end read the stage");
    assert!(matches!(waiting.held, Held::Staged), "the session end let go of the stage");
    assert!(waiting.payload.quit_handed().is_empty());
}

/// THE RELAUNCH CARD'S RESTART IS AN EXIT TOO: the release goes in, and the installer is told to start
/// the app again, so the relaunch somebody asked for still happens (Windows' installer otherwise leaves
/// the app closed). A plain quit is never told to.
#[test]
fn an_install_at_an_exit_that_restarts_starts_the_app_again() {
    let hook = Arc::new(InstallHook::new(Arc::new(StubDoor::default())));
    let pending = waiting(StubPayload::new(&hook, true, Start::Replaces), hook, b"v2");
    let restarting = QuitFacts { restarting: true, ..quitting() };
    assert_eq!(quit_install(restarting), QuitInstall::Install, "a restart's exit decides like a quit");
    assert_eq!(at_quit(&AtomicBool::new(false), &pending, restarting), AtQuit::Installed);
    assert_eq!(pending.lock().unwrap().as_ref().unwrap().payload.quit_restarts(), vec![true]);
}

use super::{leave_saving_with, LeaveAsk, LEAVE_ASKED_EVENT, LEAVE_ASK_BOUND};
use std::sync::Mutex;

#[test]
fn a_leave_waits_for_the_windows_answer_or_its_bound_and_a_second_joins_the_first() {
    let slot = LeaveAsk::new();
    let (run, first) = slot.ask(Instant::now(), Duration::from_secs(5));
    assert!(first);
    assert_eq!(slot.ask(Instant::now(), Duration::from_secs(5)), (run, false), "a second leave asked again");
    assert!(slot.answer());
    let began = Instant::now();
    assert!(slot.wait(run), "the answer was not seen");
    assert!(began.elapsed() < Duration::from_secs(1), "an answered leave waited its bound");
    assert!(!slot.answer(), "an answer with nothing standing answered something");

    let (late, first) = slot.ask(Instant::now(), Duration::from_millis(60));
    assert!(first && late > run, "an answered ask stood on");
    let began = Instant::now();
    assert!(!slot.wait(late), "a leave nobody answered read as saved");
    assert!(began.elapsed() >= Duration::from_millis(60));
    assert!(slot.ask(Instant::now(), Duration::from_millis(60)).1, "a lapsed ask held the next leave");
}

#[test]
fn each_window_finishes_saving_before_an_app_close_continues() {
    let leave = LeaveAsk::new();
    let (run, _) = leave.ask_windows(Instant::now(), Duration::from_secs(1), vec![
        "main".into(), "secondary-compose-1-a".into(),
    ]);
    assert!(!leave.answer_window("updater"));
    assert!(!leave.answer_window("main"));
    assert!(!leave.answer_window("main"));
    assert!(leave.answer_window("secondary-compose-1-a"));
    assert!(leave.wait(run));
}

#[test]
fn a_leave_hides_asks_the_window_and_goes_once_it_saved() {
    use std::sync::mpsc;
    for installing in [false, true] {
        let slot: &'static LeaveAsk = Box::leak(Box::new(LeaveAsk::new()));
        let order = Arc::new(Mutex::new(Vec::<&str>::new()));
        let (went, gone) = mpsc::channel();
        let (o1, o2, o3) = (Arc::clone(&order), Arc::clone(&order), Arc::clone(&order));
        leave_saving_with(
            slot,
            true,
            installing,
            move || o1.lock().unwrap().push("hide"),
            move || o2.lock().unwrap().push("ask"),
            move || {
                o3.lock().unwrap().push("then");
                went.send(()).unwrap();
            },
        );
        assert!(gone.recv_timeout(Duration::from_millis(300)).is_err(), "the leave went before the save");
        assert!(slot.answer(), "no ask stood for the window to answer");
        gone.recv_timeout(Duration::from_secs(2)).expect("the answered leave never went");
        let want: &[&str] = if installing { &["ask", "then"] } else { &["hide", "ask", "then"] };
        assert_eq!(*order.lock().unwrap(), want, "installing: {installing}");
    }
    // No window to save anything: the leave goes at once, asking nothing.
    let slot: &'static LeaveAsk = Box::leak(Box::new(LeaveAsk::new()));
    let order = Arc::new(Mutex::new(Vec::<&str>::new()));
    let (o1, o2, o3) = (Arc::clone(&order), Arc::clone(&order), Arc::clone(&order));
    leave_saving_with(slot, false, false, move || o1.lock().unwrap().push("hide"),
        move || o2.lock().unwrap().push("ask"), move || o3.lock().unwrap().push("then"));
    assert_eq!(*order.lock().unwrap(), ["then"]);
    assert!(!slot.answer());
}

#[test]
fn the_leave_outlasts_the_windows_save_and_names_its_event() {
    assert!(LEAVE_ASK_BOUND > Duration::from_millis(3_000));
    assert_eq!(LEAVE_ASKED_EVENT, "shell://leave-asked");
}
