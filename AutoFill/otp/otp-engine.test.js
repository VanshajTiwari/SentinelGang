// Run from the AutoFill folder with: node --test otp/otp-engine.test.js
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const engine = require("./otp-engine.js");

const CLOCK = { clockSkewMs: 60000, maxAgeMs: 10 * 60 * 1000 };

test("extracts a plain OTP from a sentence with a keyword", () => {
  assert.deepEqual(
    engine.extractOtpCandidates({ subject: "", body: "Your OTP is 482913. Valid for 10 minutes." }),
    ["482913"]
  );
});

test("ignores digits in URLs, emails and reference numbers", () => {
  const body = [
    "Use this verification code: 111222",
    "Open https://example.com/verify?code=999888 to continue.",
    "Reference: 99887766",
    "Write to help123456@example.com"
  ].join("\n");
  assert.deepEqual(engine.extractOtpCandidates({ subject: "", body }), ["111222"]);
});

test("accepts a code alone on the line below its label", () => {
  assert.deepEqual(
    engine.extractOtpCandidates({ body: "Your verification code:\n738295" }),
    ["738295"]
  );
  assert.deepEqual(
    engine.extractOtpCandidates({ body: "Your verification code:\n\n738295" }),
    ["738295"]
  );
  assert.deepEqual(
    engine.extractOtpCandidates({ body: "Your 6-digit code is 738295." }),
    ["738295"]
  );
});

test("does not treat expiry durations as codes", () => {
  assert.deepEqual(
    engine.extractOtpCandidates({ body: "Your OTP 123456 expires in 1800 seconds." }),
    ["123456"]
  );
});

test("does not treat dates or currency as codes", () => {
  assert.deepEqual(
    engine.extractOtpCandidates({ body: "Verification email sent on 12/05/2026." }),
    []
  );
  assert.deepEqual(
    engine.extractOtpCandidates({ body: "Your verification code is ₹5000 for the order." }),
    []
  );
});

test("accepts uppercase alphanumeric OTPs that contain letters and digits", () => {
  assert.deepEqual(
    engine.extractOtpCandidates({ body: "Your OTP is 4X9K2M." }),
    ["4X9K2M"]
  );
});

test("reports multiple different codes so the caller can flag ambiguity", () => {
  const codes = engine.extractOtpCandidates({
    body: "Your OTP is 111111.\nYour other verification code is 222222."
  });
  assert.deepEqual(codes.sort(), ["111111", "222222"]);
  const decision = engine.decideOtp([{ messageId: "a", internalDate: 1, codes }]);
  assert.equal(decision.status, "ambiguous");
});

test("sender matches the same organisation, including subdomains", () => {
  const result = engine.senderAuthorization({
    fromHeader: "Naukri <noreply@naukri.com>",
    siteHost: "jobs.naukri.com"
  });
  assert.deepEqual(result, { allowed: true, reason: "same_organisation" });
});

test("handles two-part public suffixes when resolving organisations", () => {
  assert.equal(engine.registrableDomain("www.naukri.co.in"), "naukri.co.in");
  assert.equal(engine.registrableDomain("shop.example.co.uk"), "example.co.uk");
  assert.equal(engine.registrableDomain("localhost"), null);
  assert.equal(engine.registrableDomain("127.0.0.1"), null);
});

test("rejects free-mail senders unless the user explicitly trusts them", () => {
  assert.equal(
    engine.senderAuthorization({ fromHeader: "x <otp@gmail.com>", siteHost: "gmail.com" }).reason,
    "free_mail_sender"
  );
  assert.equal(
    engine.senderAuthorization({
      fromHeader: "x <otp@gmail.com>",
      siteHost: "jobs.example.com",
      extraTrustedDomains: ["gmail.com"]
    }).allowed,
    true
  );
});

test("rejects senders from an unrelated organisation", () => {
  const result = engine.senderAuthorization({
    fromHeader: "Phisher <hr@other-company.com>",
    siteHost: "careers.acme.com"
  });
  assert.deepEqual(result, { allowed: false, reason: "sender_mismatch" });
});

test("allows known ATS vendor senders for hosted career sites", () => {
  const result = engine.senderAuthorization({
    fromHeader: "Workday <workday@myworkday.com>",
    siteHost: "acme.wd5.myworkdayjobs.com"
  });
  assert.deepEqual(result, { allowed: true, reason: "ats_vendor" });

  const oracle = engine.senderAuthorization({
    fromHeader: "JPMorgan Chase & Co. Human Resources <eino.fa.sender@workflow.mail.us2.cloud.oracle.com>",
    siteHost: "jpmc.fa.oraclecloud.com"
  });
  assert.deepEqual(oracle, { allowed: true, reason: "ats_vendor" });
});

test("extracts code from Oracle Recruiting confirmation email", () => {
  const body = [
    "Please use this code to confirm your identity on our careers site: 709390",
    "",
    "This verification code will expire in 10 minutes. If it expires, you can request a new one by clicking the \"Send New Code\" link on the verification page."
  ].join("\n");
  assert.deepEqual(engine.extractOtpCandidates({ subject: "", body }), ["709390"]);
});

test("accepts explicit extra trusted sender domains and subdomains", () => {
  const result = engine.senderAuthorization({
    fromHeader: "ok <no-reply@mail.example.in>",
    siteHost: "careers.other.in",
    extraTrustedDomains: ["Example.in"]
  });
  assert.deepEqual(result, { allowed: true, reason: "trusted_sender" });
});

test("normalizes trusted domain input from free text", () => {
  assert.deepEqual(
    engine.normalizeTrustedDomains("https://Example.in/path, bad value, foo.com ;foo.com"),
    ["example.in", "foo.com"]
  );
});

test("preCheck enforces the session window, age and sender", () => {
  const now = Date.now();
  const base = { from: "Naukri <no-reply@naukri.com>", authResults: "" };
  const ctx = { siteHost: "jobs.naukri.com", startedAt: now - 1000, now, ...CLOCK };

  assert.equal(engine.preCheckMessage({ ...base, internalDate: String(now - 5 * 60000) }, { ...ctx, startedAt: now }).reason,
    "before_session");
  // Within the clock-skew tolerance of the session start is still accepted.
  assert.equal(engine.preCheckMessage({ ...base, internalDate: String(now - 2000) }, { ...ctx, startedAt: now }).ok,
    true);
  assert.equal(engine.preCheckMessage({ ...base, internalDate: String(now + 5 * 60000) }, ctx).reason,
    "future_timestamp");
  assert.equal(engine.preCheckMessage({ ...base, internalDate: String(now - 11 * 60000) }, { ...ctx, startedAt: now - 20 * 60000 }).reason,
    "too_old");
  assert.equal(engine.preCheckMessage({ ...base, internalDate: "" }, ctx).reason, "no_timestamp");
  assert.equal(engine.preCheckMessage({ ...base, internalDate: String(now) }, ctx).ok, true);
});

test("preCheck rejects messages that failed DMARC", () => {
  const now = Date.now();
  const result = engine.preCheckMessage(
    {
      from: "Naukri <no-reply@naukri.com>",
      internalDate: String(now),
      authResults: "mx.google.com; dmarc=fail header.from=naukri.com"
    },
    { siteHost: "jobs.naukri.com", startedAt: now, now, ...CLOCK }
  );
  assert.deepEqual(result, { ok: false, reason: "dmarc_failed" });
});

test("decideOtp returns none, found, and skips consumed codes", () => {
  assert.equal(engine.decideOtp([]).status, "none");

  const accepted = [
    { messageId: "m1", internalDate: 100, codes: ["123456"] },
    { messageId: "m2", internalDate: 200, codes: ["654321"] }
  ];
  assert.deepEqual(engine.decideOtp(accepted.slice(0, 1)), { status: "found", code: "123456", messageId: "m1" });

  const consumed = (code) => code === "123456";
  assert.deepEqual(engine.decideOtp(accepted, consumed), { status: "found", code: "654321", messageId: "m2" });
  assert.equal(engine.decideOtp(accepted.slice(0, 1), consumed).status, "none");
});

test("hashOtpKey is deterministic and scoped to the origin", async () => {
  const a = await engine.hashOtpKey("https://jobs.example.com", "123456");
  const b = await engine.hashOtpKey("https://jobs.example.com", "123456");
  const c = await engine.hashOtpKey("https://other.example.com", "123456");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(a.length, 64);
  assert.ok(!a.includes("123456"));
});
