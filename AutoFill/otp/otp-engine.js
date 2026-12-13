/*
 * Gmail OTP engine: pure, side-effect-free validation and extraction.
 *
 * Runs inside the MV3 service worker (loaded with importScripts) and under
 * Node for unit tests. It performs no network or storage access; the caller
 * supplies message metadata and bodies that were already fetched.
 */
(function (root) {
  "use strict";

  // Public mailbox providers: anyone can register these, so they never
  // identify an organisation. They are accepted only via explicit user trust.
  const FREE_MAIL_DOMAINS = new Set([
    "gmail.com",
    "googlemail.com",
    "outlook.com",
    "hotmail.com",
    "live.com",
    "msn.com",
    "yahoo.com",
    "yahoo.co.in",
    "ymail.com",
    "icloud.com",
    "me.com",
    "aol.com",
    "protonmail.com",
    "proton.me",
    "rediffmail.com",
    "zoho.com"
  ]);

  // Hosted applicant-tracking systems send mail from a vendor domain that is
  // not the registrable domain of the company careers site.
  const ATS_SENDER_ALIASES = Object.freeze({
    "myworkdayjobs.com": ["myworkday.com", "workday.com"],
    "myworkdaysite.com": ["myworkday.com", "workday.com"],
    "oraclecloud.com": ["oracle.com"],
    "taleo.net": ["oracle.com"],
    "greenhouse.io": ["greenhouse-mail.io"],
    "successfactors.com": ["sap.com"],
    "successfactors.eu": ["sap.com"]
  });

  // Common two-label public suffixes, so "naukri.co.in" resolves to itself
  // and not to "co.in". This is intentionally small; users can extend trust
  // with explicit sender domains.
  const MULTI_PART_SUFFIXES = new Set([
    "co.in", "net.in", "org.in", "ac.in", "gov.in", "res.in", "firm.in",
    "co.uk", "org.uk", "ac.uk", "gov.uk",
    "com.au", "net.au", "org.au",
    "co.nz", "co.jp", "co.za", "com.sg", "com.hk", "com.br", "com.mx"
  ]);

  const OTP_KEYWORD = /\b(otp|one[\s-]?time|verification|verify\s+code|passcode|pass\s*code|security\s+code|authentication\s+code|auth\s+code|login\s+code|sign[\s-]?in\s+code|confirmation\s+code|access\s+code|email\s+code|verification\s+pin|(?:\d[\s-]?)?digit\s+(?:code|pin)|(?:enter|use)\s+(?:this\s+|the\s+)?code|code\s+to\s+(?:confirm|verify)|confirm\s+your\s+identity|2fa|mfa)\b/i;

  // Segments mentioning these are about other numbers (payments, references,
  // promos), so a digit run there is never treated as an OTP.
  const NON_OTP_CONTEXT = /\b(promo|coupon|discount|referral|postal|zip|pin\s*code|reference|ref\s*(no|number|id)|order|invoice|tracking|ticket|booking|transaction|amount|price|receipt|account\s+number)\b|₹|\brs\.?\s*\d|\binr\b|\$/i;

  // 4-8 digit runs not glued to letters, dots, commas, slashes, signs or currency.
  const DIGIT_CODE = /(?<![A-Za-z0-9.,#$₹+\-\/%])\d{4,8}(?![A-Za-z0-9\-\/%]|[.,:]\d|\s*%)/g;

  // Uppercase alphanumeric codes such as "4X9K2M" (must contain both a letter and a digit).
  const ALNUM_CODE = /(?<![A-Za-z0-9])(?=[A-Z0-9]{6,8}(?![A-Za-z0-9]))(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,8}(?![A-Za-z0-9])/g;

  const TIME_UNIT_AFTER = /^\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|times?|digits?|characters?|chars?|attempts?|%)\b/i;
  const TIME_CONTEXT_BEFORE = /\b(expires?|expiry|valid\s+for|within|after)\s*$/i;

  function stripHtml(html) {
    return html
      .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6]|table)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d{1,6});/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&amp;/gi, "&");
  }

  function toPlainText(body) {
    const text = String(body || "");
    return /<[a-z][\s\S]*>/i.test(text) ? stripHtml(text) : text;
  }

  // Links and addresses can contain digit runs (e.g. ?code=123456); remove them
  // before scanning so they are never mistaken for OTPs.
  function cleanForScan(text) {
    return text
      .replace(/\bhttps?:\/\/\S+/gi, " ")
      .replace(/\bwww\.\S+/gi, " ")
      .replace(/\S+@\S+/g, " ")
      .replace(/#[0-9a-fA-F]{3,8}\b/g, " ");
  }

  function isAdjacentNonCode(segment, index, length) {
    const after = segment.slice(index + length, index + length + 20);
    const before = segment.slice(Math.max(0, index - 20), index);
    return TIME_UNIT_AFTER.test(after) || TIME_CONTEXT_BEFORE.test(before);
  }

  function collectFromSegment(segment, found) {
    if (NON_OTP_CONTEXT.test(segment)) return;
    for (const match of segment.matchAll(DIGIT_CODE)) {
      if (!isAdjacentNonCode(segment, match.index, match[0].length)) found.add(match[0]);
    }
    for (const match of segment.matchAll(ALNUM_CODE)) {
      if (!isAdjacentNonCode(segment, match.index, match[0].length)) found.add(match[0]);
    }
  }

  /**
   * Extracts OTP candidates from a message. A candidate is accepted only when
   * an OTP keyword is in the same sentence, or when it is a short line directly
   * under a line that carries the keyword ("Your code:" / "738295").
   * Returns a de-duplicated array of code strings (may be empty).
   */
  function extractOtpCandidates({ subject = "", body = "" } = {}) {
    const text = cleanForScan(`${subject || ""}\n${toPlainText(body)}`);
    const found = new Set();
    let previousLineHasKeyword = false;
    let blankLinesSinceKeyword = 0;

    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) {
        if (previousLineHasKeyword) {
          blankLinesSinceKeyword += 1;
          if (blankLinesSinceKeyword > 2) {
            previousLineHasKeyword = false;
            blankLinesSinceKeyword = 0;
          }
        }
        continue;
      }

      for (const sentence of line.split(/(?<=[.!?;])\s+/)) {
        if (OTP_KEYWORD.test(sentence)) collectFromSegment(sentence, found);
      }

      if (previousLineHasKeyword && line.length <= 12) {
        collectFromSegment(line, found);
      }

      previousLineHasKeyword = OTP_KEYWORD.test(line) && !NON_OTP_CONTEXT.test(line);
      blankLinesSinceKeyword = 0;
    }

    return [...found];
  }

  function normalizeDomain(value) {
    const domain = String(value || "")
      .trim()
      .toLowerCase()
      .replace(/^\.+|\.+$/g, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) ? domain : null;
  }

  function registrableDomain(host) {
    const domain = normalizeDomain(host);
    if (!domain || /^\d+(\.\d+){3}$/.test(domain)) return null;
    const labels = domain.split(".");
    const lastTwo = labels.slice(-2).join(".");
    if (labels.length >= 3 && MULTI_PART_SUFFIXES.has(lastTwo)) {
      return labels.slice(-3).join(".");
    }
    return lastTwo;
  }

  function senderDomainOf(fromHeader) {
    const raw = String(fromHeader || "");
    const angle = raw.match(/<([^>]+)>/);
    const address = (angle ? angle[1] : raw).trim();
    const at = address.lastIndexOf("@");
    if (at < 0) return null;
    return normalizeDomain(address.slice(at + 1));
  }

  function normalizeTrustedDomains(input) {
    const list = Array.isArray(input) ? input : String(input || "").split(/[\s,;]+/);
    const cleaned = list
      .map((item) => String(item || "").trim().toLowerCase())
      .map((item) => item.replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
      .map((item) => normalizeDomain(item))
      .filter(Boolean);
    return [...new Set(cleaned)];
  }

  /**
   * Decides whether a sender may deliver OTPs for a site. Matching is by
   * organisation (registrable domain), not by exact host, so
   * "no-reply@naukri.com" is accepted for "jobs.naukri.com".
   */
  function senderAuthorization({ fromHeader, siteHost, extraTrustedDomains = [] }) {
    const senderHost = senderDomainOf(fromHeader);
    if (!senderHost) return { allowed: false, reason: "no_sender_domain" };

    const trusted = normalizeTrustedDomains(extraTrustedDomains);
    if (trusted.some((domain) => senderHost === domain || senderHost.endsWith(`.${domain}`))) {
      return { allowed: true, reason: "trusted_sender" };
    }

    const siteRegistrable = registrableDomain(siteHost);
    const senderRegistrable = registrableDomain(senderHost);
    if (!siteRegistrable || !senderRegistrable) return { allowed: false, reason: "unknown_domain" };
    if (FREE_MAIL_DOMAINS.has(senderRegistrable)) return { allowed: false, reason: "free_mail_sender" };
    if (senderRegistrable === siteRegistrable) return { allowed: true, reason: "same_organisation" };
    if ((ATS_SENDER_ALIASES[siteRegistrable] || []).includes(senderRegistrable)) {
      return { allowed: true, reason: "ats_vendor" };
    }
    return { allowed: false, reason: "sender_mismatch" };
  }

  /**
   * Cheap checks run on message metadata before the body is downloaded:
   * timestamp inside the session window, sender matches the site, and the
   * message did not fail DMARC.
   */
  function preCheckMessage(meta, {
    siteHost,
    startedAt,
    now = Date.now(),
    extraTrustedDomains = [],
    clockSkewMs,
    maxAgeMs
  }) {
    const receivedAt = Number(meta?.internalDate);
    if (!Number.isFinite(receivedAt) || receivedAt <= 0) return { ok: false, reason: "no_timestamp" };
    if (receivedAt < startedAt - clockSkewMs) return { ok: false, reason: "before_session" };
    if (receivedAt > now + clockSkewMs) return { ok: false, reason: "future_timestamp" };
    if (now - receivedAt > maxAgeMs) return { ok: false, reason: "too_old" };

    const sender = senderAuthorization({
      fromHeader: meta.from,
      siteHost,
      extraTrustedDomains
    });
    if (!sender.allowed) return { ok: false, reason: sender.reason };

    if (/\bdmarc=fail\b/i.test(meta.authResults || "")) return { ok: false, reason: "dmarc_failed" };

    return { ok: true, reason: sender.reason };
  }

  /**
   * Final decision across all accepted messages. Ambiguity is never resolved
   * by guessing: two different valid codes means the caller must ask the user.
   * `accepted` is [{ messageId, internalDate, codes: [...] }].
   */
  function decideOtp(accepted, isConsumed = () => false) {
    const byCode = new Map();
    for (const message of accepted) {
      for (const code of message.codes) {
        if (isConsumed(code)) continue;
        const existing = byCode.get(code);
        if (!existing || message.internalDate > existing.internalDate) {
          byCode.set(code, { code, messageId: message.messageId, internalDate: message.internalDate });
        }
      }
    }

    if (byCode.size === 0) return { status: "none" };
    if (byCode.size > 1) return { status: "ambiguous", candidateCount: byCode.size };
    const [entry] = byCode.values();
    return { status: "found", code: entry.code, messageId: entry.messageId };
  }

  /** SHA-256 of origin + code, so consumed OTPs are recorded without storing plaintext. */
  async function hashOtpKey(origin, code) {
    const data = new TextEncoder().encode(`${origin}|${code}`);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  const api = {
    FREE_MAIL_DOMAINS,
    ATS_SENDER_ALIASES,
    toPlainText,
    extractOtpCandidates,
    registrableDomain,
    normalizeTrustedDomains,
    senderAuthorization,
    preCheckMessage,
    decideOtp,
    hashOtpKey
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.AutofillOtpEngine = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
