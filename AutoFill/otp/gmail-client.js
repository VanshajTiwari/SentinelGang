/*
 * Gmail API access for OTP retrieval.
 *
 * Runs only in the background service worker. OAuth tokens are kept in
 * chrome.storage.session, which content scripts cannot read (the default
 * access level is TRUSTED_CONTEXTS). Nothing in this file is exposed to pages.
 *
 * Auth: OAuth 2.0 implicit grant through chrome.identity.launchWebAuthFlow,
 * with a random state value checked on return. A client secret cannot be
 * shipped in an extension, so the implicit grant is the no-backend option.
 */
(function (root) {
  "use strict";

  const cfg = root.AutofillOtpConfig;

  const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
  const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
  const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";
  const TOKEN_KEY = "otpAccessToken";
  const TOKEN_REFRESH_MARGIN_MS = 60 * 1000;
  const MAX_BODY_CHARS = 20000;

  class OtpError extends Error {
    constructor(code, message) {
      super(message);
      this.name = "OtpError";
      this.code = code;
    }
  }

  let pendingAuth = null;
  let pendingInteractive = false;

  // Keep tokens out of content scripts even if the default access level changes.
  try {
    chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});
  } catch {
    // Older browsers without storage.session fall back to the defaults.
  }

  function isConfigured() {
    return /^\d+-[\w-]+\.apps\.googleusercontent\.com$/.test(cfg.googleClientId || "");
  }

  function getRedirectUrl() {
    if (typeof chrome === "undefined" || !chrome.identity?.getRedirectURL) {
      throw new OtpError(
        "IDENTITY_UNAVAILABLE",
        "chrome.identity is unavailable. Reload the extension in edge://extensions and use a normal (non-InPrivate) window."
      );
    }
    return chrome.identity.getRedirectURL();
  }

  function randomHex(bytes = 16) {
    const array = new Uint8Array(bytes);
    crypto.getRandomValues(array);
    return Array.from(array, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function readCachedToken() {
    const stored = await chrome.storage.session.get([TOKEN_KEY]);
    const entry = stored[TOKEN_KEY];
    if (entry?.token && entry.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now()) {
      return entry.token;
    }
    return null;
  }

  async function readStoredEmail() {
    try {
      const stored = await chrome.storage.local.get(["otpGmail"]);
      const email = stored?.otpGmail?.email;
      return typeof email === "string" && email.includes("@") ? email.trim() : "";
    } catch {
      return "";
    }
  }

  function parseOAuthRedirect(redirected) {
    const url = new URL(redirected || "http://invalid");
    const hashParams = new URLSearchParams(url.hash.replace(/^#/, ""));
    const queryParams = new URLSearchParams(url.search.replace(/^\?/, ""));
    return {
      get(key) {
        return hashParams.get(key) ?? queryParams.get(key);
      }
    };
  }

  async function runAuthFlow({ interactive }) {
    if (!isConfigured()) {
      throw new OtpError("NOT_CONFIGURED", "Gmail OTP needs a Google OAuth client ID in otp/config.js.");
    }
    if (typeof chrome === "undefined" || !chrome.identity?.launchWebAuthFlow) {
      throw new OtpError(
        "IDENTITY_UNAVAILABLE",
        "chrome.identity is unavailable. Reload the extension in edge://extensions and use a normal (non-InPrivate) window."
      );
    }

    const state = randomHex();
    const params = new URLSearchParams({
      client_id: cfg.googleClientId,
      response_type: "token",
      redirect_uri: getRedirectUrl(),
      scope: cfg.gmailScope,
      state,
      // "none" makes the flow silent: it succeeds only if the user already consented.
      prompt: interactive ? "select_account" : "none",
      include_granted_scopes: "false"
    });
    if (!interactive) {
      const loginHint = await readStoredEmail();
      if (loginHint) params.set("login_hint", loginHint);
    }

    let redirected;
    try {
      redirected = await chrome.identity.launchWebAuthFlow({
        url: `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`,
        interactive
      });
    } catch (error) {
      const rawMessage = error?.message || "";
      throw new OtpError(
        interactive ? "AUTH_CANCELLED" : "AUTH_REQUIRED",
        rawMessage || "Google sign-in did not complete."
      );
    }

    const data = parseOAuthRedirect(redirected);
    const oauthError = data.get("error");
    const oauthDetail = data.get("error_description") || oauthError;
    if (oauthError && data.get("state") !== state) {
      throw new OtpError(
        oauthError === "access_denied" ? "ACCESS_DENIED" : "AUTH_FAILED",
        `Google sign-in failed (${oauthDetail}).`
      );
    }
    if (data.get("state") !== state) {
      throw new OtpError("AUTH_FAILED", "Google's response did not match this sign-in request.");
    }
    if (oauthError) {
      if (oauthError === "access_denied") {
        throw new OtpError("ACCESS_DENIED", `Google sign-in was denied (${oauthDetail}).`);
      }
      throw new OtpError("AUTH_REQUIRED", `Google sign-in needs your action (${oauthDetail}).`);
    }

    const token = data.get("access_token");
    if (!token) {
      throw new OtpError("AUTH_FAILED", "Google did not return an access token.");
    }

    const granted = (data.get("scope") || "").split(/\s+/);
    if (!granted.includes(cfg.gmailScope)) {
      throw new OtpError("SCOPE_DENIED", "Read-only Gmail access was not granted.");
    }

    const expiresIn = Number.parseInt(data.get("expires_in") || "3600", 10) || 3600;
    await chrome.storage.session.set({
      [TOKEN_KEY]: { token, expiresAt: Date.now() + expiresIn * 1000 }
    });
    return token;
  }

  // Shares one in-flight auth attempt so concurrent sessions do not open several windows.
  async function getAccessToken({ interactive = false } = {}) {
    const cached = await readCachedToken();
    if (cached) return cached;

    if (pendingAuth && interactive && !pendingInteractive) {
      await pendingAuth.catch(() => {});
      const afterSilent = await readCachedToken();
      if (afterSilent) return afterSilent;
    }

    if (!pendingAuth) {
      pendingInteractive = interactive;
      pendingAuth = runAuthFlow({ interactive }).finally(() => {
        pendingAuth = null;
        pendingInteractive = false;
      });
    }
    return pendingAuth;
  }

  async function gmailGet(path, params = {}, allowRetry = true) {
    const token = await getAccessToken({ interactive: false });
    const url = new URL(`${GMAIL_API}${path}`);
    for (const [key, value] of Object.entries(params)) {
      if (Array.isArray(value)) {
        for (const item of value) url.searchParams.append(key, item);
      } else if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }

    const response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${token}` },
      credentials: "omit",
      cache: "no-store"
    });

    if (response.status === 401) {
      await chrome.storage.session.remove(TOKEN_KEY);
      if (allowRetry) {
        return gmailGet(path, params, false);
      }
      throw new OtpError("AUTH_REQUIRED", "Gmail authorization expired.");
    }
    if (!response.ok) {
      throw new OtpError("API_ERROR", `Gmail API returned HTTP ${response.status}.`);
    }
    return response.json();
  }

  function headerValue(message, name) {
    const lower = name.toLowerCase();
    const header = (message.payload?.headers || []).find((item) => item.name?.toLowerCase() === lower);
    return header?.value || "";
  }

  function decodeBase64Url(data) {
    const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  }

  function collectBodyParts(payload, acc = { plain: "", html: "" }, depth = 0) {
    if (!payload || depth > 8) return acc;
    const mime = (payload.mimeType || "").toLowerCase();
    if (payload.body?.data && (mime === "text/plain" || mime === "text/html")) {
      try {
        const text = decodeBase64Url(payload.body.data);
        if (mime === "text/plain") acc.plain += `\n${text}`;
        else acc.html += `\n${text}`;
      } catch {
        // Skip undecodable parts.
      }
    }
    for (const part of payload.parts || []) {
      collectBodyParts(part, acc, depth + 1);
    }
    return acc;
  }

  async function listMessageIds({ query, maxResults }) {
    const data = await gmailGet("/messages", {
      q: query,
      maxResults,
      includeSpamTrash: "false"
    });
    return (data.messages || []).map((item) => item.id).filter(Boolean);
  }

  // Metadata only (headers and timestamp): enough to check the sender before downloading the body.
  async function getMessageMetadata(id) {
    const message = await gmailGet(`/messages/${encodeURIComponent(id)}`, {
      format: "metadata",
      metadataHeaders: ["From", "Subject", "Authentication-Results"]
    });
    return {
      id: message.id || id,
      internalDate: message.internalDate || "",
      from: headerValue(message, "From"),
      subject: headerValue(message, "Subject"),
      authResults: headerValue(message, "Authentication-Results")
    };
  }

  function trimHtmlStyles(html) {
    return String(html || "")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, " ");
  }

  async function getMessageBody(id) {
    const message = await gmailGet(`/messages/${encodeURIComponent(id)}`, { format: "full" });
    const parts = collectBodyParts(message.payload);
    return {
      plain: parts.plain.slice(0, MAX_BODY_CHARS),
      html: trimHtmlStyles(parts.html).slice(0, MAX_BODY_CHARS)
    };
  }

  async function getProfileEmail() {
    const profile = await gmailGet("/profile");
    return profile.emailAddress || "";
  }

  async function disconnect() {
    const stored = await chrome.storage.session.get([TOKEN_KEY]);
    const token = stored[TOKEN_KEY]?.token;
    await chrome.storage.session.remove(TOKEN_KEY);
    if (token) {
      try {
        await fetch(GOOGLE_REVOKE_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token }).toString(),
          credentials: "omit"
        });
      } catch {
        // Revocation is best effort; the local token is already gone.
      }
    }
  }

  root.AutofillGmailClient = {
    OtpError,
    isConfigured,
    getRedirectUrl,
    getAccessToken,
    listMessageIds,
    getMessageMetadata,
    getMessageBody,
    getProfileEmail,
    disconnect
  };
})(globalThis);
