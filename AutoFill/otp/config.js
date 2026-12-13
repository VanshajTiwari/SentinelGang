/*
 * Gmail OTP configuration.
 *
 * Setup (one time, by the extension owner):
 *   1. In Google Cloud Console, create a project and enable the Gmail API.
 *   2. Configure the OAuth consent screen with the scope
 *      https://www.googleapis.com/auth/gmail.readonly.
 *   3. Create an OAuth client of type "Web application".
 *   4. Add the redirect URI shown in AutoFill > OTP (chrome.identity.getRedirectURL())
 *      to "Authorized redirect URIs".
 *   5. Paste the client ID below and reload the extension.
 *
 * No client secret is used or needed. Tokens never leave the background
 * service worker.
 */
globalThis.AutofillOtpConfig = Object.freeze({
  googleClientId: "1024602264542-1abpn81bf4eq09997uvjgtlur4je3njd.apps.googleusercontent.com",
  gmailScope: "https://www.googleapis.com/auth/gmail.readonly",

  // A watch session ends after this long, or as soon as a code is filled.
  sessionTimeoutMs: 120 * 1000,
  pollIntervalMs: 3000,
  listLimit: 10,
  maxMessagesPerPoll: 5,
  maxConsecutiveErrors: 4,

  // Tolerance for clock drift and emails sent right before focusing the OTP field.
  clockSkewMs: 180 * 1000,
  // Emails older than this can never be used, even inside a session.
  maxMessageAgeMs: 10 * 60 * 1000,

  // Consumed-OTP records (hashes only) are kept this long, and capped.
  consumedRetentionMs: 60 * 60 * 1000,
  maxConsumedEntries: 100
});
