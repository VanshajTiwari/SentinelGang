/*
 * Background orchestration for Gmail OTP sessions.
 *
 * Flow: a content script reports an OTP field in a specific frame
 * -> a bounded watch session starts for that tab and frame
 * -> Gmail is polled for new mail that passes the engine's checks
 * -> a single unambiguous, unconsumed code is sent back to that same frame
 * -> the code is recorded as consumed (hash only) and the user is notified.
 *
 * The code is never submitted, never sent to any third party, and never
 * shown in a notification.
 */
(function (root) {
  "use strict";

  const cfg = root.AutofillOtpConfig;
  const engine = root.AutofillOtpEngine;
  const gmail = root.AutofillGmailClient;

  const SETTINGS_KEY = "otpSettings";
  const CONNECTION_KEY = "otpGmail";
  const CONSUMED_KEY = "otpConsumed";
  const NOT_CONNECTED_NOTICE_COOLDOWN_MS = 60 * 1000;
  const FATAL_AUTH_CODES = new Set([
    "AUTH_REQUIRED",
    "AUTH_FAILED",
    "AUTH_CANCELLED",
    "ACCESS_DENIED",
    "IDENTITY_UNAVAILABLE",
    "NOT_CONFIGURED",
    "SCOPE_DENIED"
  ]);

  // tabId -> active session. At most one watch session per tab.
  const sessionsByTab = new Map();
  let lastNotConnectedNoticeAt = 0;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function safeHttpOrigin(url) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
    } catch {
      return null;
    }
  }

  async function getSettings() {
    const stored = await chrome.storage.local.get([SETTINGS_KEY]);
    const saved = stored[SETTINGS_KEY] || {};
    return {
      enabled: saved.enabled === true,
      trustedSenderDomains: engine.normalizeTrustedDomains(saved.trustedSenderDomains)
    };
  }

  async function getConnection() {
    const stored = await chrome.storage.local.get([CONNECTION_KEY]);
    const saved = stored[CONNECTION_KEY] || {};
    return {
      connected: saved.connected === true,
      email: saved.email || "",
      lastError: saved.lastError || "",
      lastEvent: saved.lastEvent || ""
    };
  }

  // Mirrors the site on/off rules in content.js, so disabled sites are respected here too.
  async function isSiteAllowed(origin) {
    const stored = await chrome.storage.local.get(["enableAllSites", "enabledOrigins", "disabledOrigins"]);
    if (stored.enableAllSites !== false) {
      return !(Array.isArray(stored.disabledOrigins) && stored.disabledOrigins.includes(origin));
    }
    return Array.isArray(stored.enabledOrigins) && stored.enabledOrigins.includes(origin);
  }

  function notify(title, message) {
    try {
      const result = chrome.notifications.create(`autofill-otp-${Date.now()}`, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon48.png"),
        title,
        message,
        priority: 1
      });
      result?.catch?.(() => {});
    } catch {
      // Notifications are a convenience; ignore if unavailable.
    }
  }

  function notifyNotConnectedOnce() {
    const now = Date.now();
    if (now - lastNotConnectedNoticeAt < NOT_CONNECTED_NOTICE_COOLDOWN_MS) return;
    lastNotConnectedNoticeAt = now;
    notify(
      "Connect Gmail for OTP",
      "Open AutoFill > OTP to connect Gmail so verification codes can be filled automatically."
    );
  }

  async function setConnection(next) {
    const current = await getConnection();
    await chrome.storage.local.set({ [CONNECTION_KEY]: { ...current, ...next } });
  }

  async function getConsumedHashes() {
    const stored = await chrome.storage.session.get([CONSUMED_KEY]);
    const now = Date.now();
    const list = Array.isArray(stored[CONSUMED_KEY]) ? stored[CONSUMED_KEY] : [];
    return new Set(
      list.filter((entry) => now - entry.at < cfg.consumedRetentionMs).map((entry) => entry.hash)
    );
  }

  async function recordConsumed(origin, code) {
    const hash = await engine.hashOtpKey(origin, code);
    const stored = await chrome.storage.session.get([CONSUMED_KEY]);
    const now = Date.now();
    const existing = Array.isArray(stored[CONSUMED_KEY]) ? stored[CONSUMED_KEY] : [];
    const next = [
      { hash, at: now },
      ...existing.filter((entry) => now - entry.at < cfg.consumedRetentionMs && entry.hash !== hash)
    ].slice(0, cfg.maxConsumedEntries);
    await chrome.storage.session.set({ [CONSUMED_KEY]: next });
  }

  function isFatalAuthError(error) {
    return FATAL_AUTH_CODES.has(error?.code);
  }

  function senderLabel(fromHeader) {
    const raw = String(fromHeader || "");
    const angle = raw.match(/<([^>]+)>/);
    const addr = (angle ? angle[1] : raw).trim();
    const at = addr.lastIndexOf("@");
    return at >= 0 ? addr.slice(at + 1).toLowerCase() : addr || "unknown sender";
  }

  function skipDiagnostic(meta, reason, siteHost) {
    const sender = senderLabel(meta?.from);
    if (reason === "sender_mismatch" || reason === "free_mail_sender" || reason === "unknown_domain") {
      return `Skipped email from ${sender} (${reason}) on ${siteHost}. Add "${sender}" to Extra trusted sender domains if trusted.`;
    }
    if (reason === "dmarc_failed") {
      return `Rejected email from ${sender} (DMARC check failed).`;
    }
    if (reason === "no_code_found") {
      return `Checked email from ${sender} for ${siteHost}, but no OTP format matched.`;
    }
    return "";
  }

  /**
   * One poll: list recent mail, pre-check metadata, download bodies only for
   * messages that pass, then decide. Messages are marked seen once evaluated
   * so they are never re-processed in the same session.
   */
  async function pollOnce(session) {
    const now = Date.now();
    const sinceEpochSeconds = Math.floor((session.startedAt - cfg.clockSkewMs) / 1000);
    const ids = await gmail.listMessageIds({
      query: `after:${sinceEpochSeconds} -in:spam -in:trash`,
      maxResults: cfg.listLimit
    });

    const fresh = ids.filter((id) => !session.seenIds.has(id)).slice(0, cfg.maxMessagesPerPoll);
    const accepted = [];

    for (const id of fresh) {
      const meta = await gmail.getMessageMetadata(id);
      const pre = engine.preCheckMessage(meta, {
        siteHost: session.host,
        startedAt: session.startedAt,
        now,
        extraTrustedDomains: session.trustedSenderDomains,
        clockSkewMs: cfg.clockSkewMs,
        maxAgeMs: cfg.maxMessageAgeMs
      });
      if (!pre.ok) {
        session.seenIds.add(id);
        const note = skipDiagnostic(meta, pre.reason, session.host);
        if (note && note !== session.lastSkipNote) {
          session.lastSkipNote = note;
          await setConnection({ lastEvent: note });
        }
        continue;
      }

      const body = await gmail.getMessageBody(id);
      const codes = engine.extractOtpCandidates({ subject: meta.subject, body: `${body.plain}\n${body.html}` });
      session.seenIds.add(id);
      if (codes.length) {
        accepted.push({ messageId: id, internalDate: Number(meta.internalDate), codes });
      } else {
        const note = skipDiagnostic(meta, "no_code_found", session.host);
        if (note && note !== session.lastSkipNote) {
          session.lastSkipNote = note;
          await setConnection({ lastEvent: note });
        }
      }
    }

    if (!accepted.length) return { status: "none" };
    return evaluateAccepted(session, accepted);
  }

  async function evaluateAccepted(session, accepted) {
    const consumed = await getConsumedHashes();
    const codes = [...new Set(accepted.flatMap((message) => message.codes))];
    const hashByCode = new Map();
    for (const code of codes) {
      hashByCode.set(code, await engine.hashOtpKey(session.origin, code));
    }
    return engine.decideOtp(accepted, (code) => consumed.has(hashByCode.get(code)));
  }

  async function deliver(session, outcome) {
    let result;
    try {
      // Targeted at the frame that reported the field, and checked again there against its origin.
      result = await chrome.tabs.sendMessage(
        session.tabId,
        { type: "otpFill", origin: session.origin, code: outcome.code },
        { frameId: session.frameId }
      );
    } catch {
      result = { filled: false, reason: "no_receiver" };
    }

    if (result?.filled) {
      await recordConsumed(session.origin, outcome.code);
      return finish(session, { type: "filled" });
    }
    return finish(session, { type: "fill_failed", reason: result?.reason || "unknown" });
  }

  async function finish(session, result) {
    if (session.done) return;
    session.done = true;
    if (sessionsByTab.get(session.tabId) === session) {
      sessionsByTab.delete(session.tabId);
    }

    switch (result.type) {
      case "filled":
        await setConnection({ lastEvent: `Filled verification code on ${session.host}.` });
        notify("Verification code filled", `AutoFill entered the code on ${session.host}. Review it and submit the form yourself.`);
        break;
      case "timeout":
        await setConnection({
          lastEvent: session.lastSkipNote || `Timed out waiting for a matching OTP email on ${session.host}.`
        });
        notify("No verification email found", session.lastSkipNote || "No matching code arrived within 2 minutes. Check your inbox or request a new code.");
        break;
      case "ambiguous":
        await setConnection({ lastEvent: `Multiple codes found on ${session.host}; skipped autofill.` });
        notify("Several codes found", "More than one possible code arrived, so nothing was filled. Please enter the code manually.");
        break;
      case "auth":
        await setConnection({ connected: false, lastError: friendlyError(result.error), lastEvent: "" });
        notify("Gmail needs reconnecting", "Open AutoFill > OTP and connect Gmail again.");
        break;
      case "fill_failed":
        await setConnection({ lastEvent: `Found code for ${session.host} but field could not be filled (${result.reason}).` });
        notify("Code found but not filled", "A matching code arrived but no empty OTP field was available. Enter it manually.");
        break;
      case "error":
        await setConnection({ lastEvent: `Gmail check failed while watching ${session.host}.` });
        notify("OTP lookup failed", "Gmail could not be checked. Enter the code manually.");
        break;
      case "cancelled":
      default:
        break;
    }
  }

  async function runSession(session) {
    while (!session.done) {
      if (Date.now() >= session.deadline) {
        await finish(session, { type: "timeout" });
        return;
      }

      let outcome = null;
      try {
        outcome = await pollOnce(session);
        session.errors = 0;
      } catch (error) {
        if (isFatalAuthError(error)) {
          await finish(session, { type: "auth", error });
          return;
        }
        session.errors += 1;
        if (session.errors >= cfg.maxConsecutiveErrors) {
          await finish(session, { type: "error" });
          return;
        }
      }

      if (session.done) return;
      if (outcome?.status === "found") {
        await deliver(session, outcome);
        return;
      }
      if (outcome?.status === "ambiguous") {
        await finish(session, { type: "ambiguous" });
        return;
      }

      await sleep(Math.max(0, Math.min(cfg.pollIntervalMs, session.deadline - Date.now())));
    }
  }

  async function startSession({ tabId, frameId, origin, trustedSenderDomains }) {
    const startedAt = Date.now();
    const session = {
      id: `otp_${startedAt}_${Math.random().toString(36).slice(2, 8)}`,
      tabId,
      frameId,
      origin,
      host: new URL(origin).hostname,
      trustedSenderDomains,
      startedAt,
      deadline: startedAt + cfg.sessionTimeoutMs,
      seenIds: new Set(),
      lastSkipNote: "",
      errors: 0,
      done: false
    };
    sessionsByTab.set(tabId, session);
    await setConnection({ lastEvent: `Watching ${session.host} for verification email…` });
    runSession(session).catch(() => finish(session, { type: "error" }));
    return session;
  }

  async function handleDetection(payload, sender) {
    const tabId = sender?.tab?.id;
    if (!Number.isInteger(tabId) || tabId < 0) return { ok: false, reason: "no_tab" };

    const origin = safeHttpOrigin(sender.url);
    if (!origin || payload?.origin !== origin) return { ok: false, reason: "origin_mismatch" };
    const frameId = Number.isInteger(sender.frameId) ? sender.frameId : 0;

    const settings = await getSettings();
    if (!settings.enabled) return { ok: false, reason: "disabled" };

    const tabOrigin = safeHttpOrigin(sender.tab?.url);
    const allowed = (await isSiteAllowed(origin)) && (!tabOrigin || (await isSiteAllowed(tabOrigin)));
    if (!allowed) return { ok: false, reason: "site_disabled" };

    const existing = sessionsByTab.get(tabId);
    if (existing && !existing.done && existing.origin === origin && existing.frameId === frameId) {
      return { ok: true, reason: "already_watching" };
    }
    if (existing && !existing.done) {
      await finish(existing, { type: "cancelled" });
    }

    const connection = await getConnection();
    if (!connection.connected) {
      notifyNotConnectedOnce();
      return { ok: false, reason: "not_connected" };
    }

    await startSession({
      tabId,
      frameId,
      origin,
      trustedSenderDomains: settings.trustedSenderDomains
    });
    return { ok: true, reason: "watching" };
  }

  async function getStatus() {
    const settings = await getSettings();
    const connection = await getConnection();
    let redirectUri = "";
    try {
      redirectUri = gmail.getRedirectUrl();
    } catch {
      // chrome.identity unavailable: the extension must be reloaded after the manifest change.
    }
    return {
      redirectUri,
      configured: gmail.isConfigured(),
      enabled: settings.enabled,
      trustedSenderDomains: settings.trustedSenderDomains,
      connected: connection.connected,
      email: connection.email,
      lastError: connection.lastError,
      lastEvent: connection.lastEvent
    };
  }

  function friendlyError(error) {
    switch (error?.code) {
      case "NOT_CONFIGURED":
        return "Add your Google OAuth client ID in otp/config.js, then reload the extension.";
      case "IDENTITY_UNAVAILABLE":
        return error?.message || "Browser identity API is unavailable. Reload the extension and avoid InPrivate windows.";
      case "AUTH_CANCELLED":
        return "Google sign-in did not complete. If Google showed Error 400: redirect_uri_mismatch, add the exact Redirect URI below (including the trailing /) to a Web application OAuth client in Google Cloud Console.";
      case "ACCESS_DENIED":
        return "Google denied access. If your OAuth app is in Testing mode, add your Gmail address under Test users in Google Cloud Console.";
      case "SCOPE_DENIED":
        return "Gmail read-only access was not granted. Connect again and allow it.";
      case "AUTH_FAILED":
      case "AUTH_REQUIRED":
        return error?.message || "Gmail sign-in did not complete. Try connecting again.";
      default:
        return error?.message || "Gmail connection failed.";
    }
  }

  async function connectGmail() {
    try {
      await setConnection({ lastError: "" });
      await gmail.getAccessToken({ interactive: true });
      const email = await gmail.getProfileEmail();
      await chrome.storage.local.set({
        [CONNECTION_KEY]: { connected: true, email, connectedAt: Date.now(), lastError: "", lastEvent: "" }
      });
      return { ok: true, email };
    } catch (error) {
      const message = friendlyError(error);
      await setConnection({ connected: false, lastError: message });
      return { ok: false, error: message };
    }
  }

  async function disconnectGmail() {
    for (const session of Array.from(sessionsByTab.values())) {
      await finish(session, { type: "cancelled" });
    }
    await gmail.disconnect();
    await setConnection({ connected: false, email: "", lastError: "", lastEvent: "" });
    return { ok: true };
  }

  const HANDLERS = {
    otpDetected: (payload, sender) => handleDetection(payload, sender),
    otpStatus: () => getStatus(),
    otpConnect: () => connectGmail(),
    otpDisconnect: () => disconnectGmail()
  };

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const handler = HANDLERS[message?.type];
    if (!handler) return false;
    Promise.resolve()
      .then(() => handler(message.payload, sender))
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, error: error?.message || "Unexpected error." }));
    return true;
  });

  // Navigation or closing the tab ends the watch: the field it was for is gone.
  chrome.tabs.onRemoved.addListener((tabId) => {
    const session = sessionsByTab.get(tabId);
    if (session) finish(session, { type: "cancelled" });
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status !== "loading") return;
    const session = sessionsByTab.get(tabId);
    if (session) finish(session, { type: "cancelled" });
  });
})(globalThis);
