# Job Application Autofill

A Chrome/Edge Manifest V3 extension that autofills job application forms across modern job boards and ATS portals using your saved profile, locally parsed resume, self-growing knowledge base, and optional Groq AI.

## Install in Chrome or Edge

1. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select this `AutoFill` folder.
4. Open the extension popup:
   - **Profile**: Enter your contact, location (including pincode/ZIP code), work, and CTC details (or upload your resume first to auto-fill empty profile fields).
   - **Resume**: Upload a `.pdf`, `.docx`, `.rtf`, `.txt`, or `.md` resume (or paste text). The original wording and structure are preserved verbatim without rewriting.
   - **KB**: View, search, add, or remove learned Q&As.
   - **Groq AI** *(optional)*: Enter your own Groq API key from `console.groq.com` (`openai/gpt-oss-20b` by default) to answer unfamiliar application questions using your Profile, Resume, and Knowledge Base.
5. On any job application page, click or focus an empty field to fill only that field. Use **Fill page now** in the popup when you intentionally want to fill multiple fields at once.

## How It Works

- **Universal website & frame support**: Runs across all HTTP/HTTPS pages and embedded application iframes, including React/Vue/Angular forms, Shadow DOM components, custom `<div>` layouts, standard `<select>` dropdowns, and `contenteditable` fields.
- **Smart field formatting**: Automatically splits **Full name** into **First name** and **Last name**, handles **Country code** (`+91`) separately from 10-digit **Phone** numbers (such as on Workday), fills **Pincode/ZIP** fields, converts **Current/Expected CTC** to lakhs when a question asks in LPA/Lakhs or full rupees with zeroes otherwise, and extracts numeric values for `<input type="number">` fields.
- **Self-growing Knowledge Base**: Whenever Groq AI cannot determine an answer and you fill it in manually, the Q&A is saved locally so future applications answer it automatically.
- **Privacy**: All profile data, parsed resume text, learned Q&As, and API settings stay in `chrome.storage.local` in your browser. Passwords are never filled unless opted in and are never sent to Groq AI.

## Gmail OTP autofill (optional)

When a job portal asks for a verification code, AutoFill can read the matching email from Gmail and fill the code into the OTP field. It never submits the form.

**Flow:** an OTP field is detected in the frame that shows it, then a bounded watch starts (up to 2 minutes, polling every 3 seconds). Each new email from the site's organisation is checked for a code. A single valid, unused code is filled into that same frame and you get a notification. Two different valid codes, or no match, mean nothing is filled and you are told why.

**Checks before a code is filled:**
- Sender: the email must come from the site's organisation (for example `no-reply@naukri.com` for `jobs.naukri.com`), a known ATS vendor (such as `myworkday.com` for `*.myworkdayjobs.com`), or a domain you add in the OTP tab. Free-mail senders such as gmail.com are rejected unless you add them yourself.
- Authenticity: emails that Gmail reports as failing DMARC are rejected.
- Time: only mail received after the field was detected (with a small clock-skew tolerance), and never older than 10 minutes.
- Format: 4 to 8 digits, or an uppercase code containing both letters and digits. Code-like numbers near words such as "reference", "order", "promo", currency, or durations are ignored.
- Reuse: a code is recorded (as a SHA-256 hash, per site) once filled and is never filled again.

**Setup (one time, for the extension owner):**
1. In Google Cloud Console, create a project, enable the Gmail API, and configure the OAuth consent screen with the scope `https://www.googleapis.com/auth/gmail.readonly`.
2. Create an OAuth client of type **Web application**. Under *Authorized redirect URIs*, add the URI shown in the popup's **OTP** tab (`https://<extension-id>.chromiumapp.org/`).
3. Paste the client ID into `otp/config.js` (`googleClientId`) and reload the extension.
4. In the popup's **OTP** tab, click **Connect Gmail**, then turn on **Auto-fill OTP codes from Gmail**.

Notes:
- The OAuth consent screen is in *Testing* mode until verified by Google. Test users must be added there, and Google's verification process is needed for general use of the `gmail.readonly` scope.
- Authentication uses the OAuth implicit grant, because an extension cannot keep a client secret safely and this project has no backend. Tokens are kept in `chrome.storage.session` (memory only, cleared when the browser closes), are readable only by the background service worker, and are revoked on disconnect.
- Emails and codes are never sent to any AI service or third party. The only network calls are to `gmail.googleapis.com` (read-only) and `oauth2.googleapis.com` (token revocation).
- If the browser suspends the background worker during a watch, the watch ends. Reselect the OTP field to start it again.

Files: `otp/config.js`, `otp/otp-engine.js` (pure validation, unit-tested by `node --test otp/otp-engine.test.js`), `otp/gmail-client.js`, `otp/otp-session.js` (background orchestration), `otp-content.js` (field detection and filling), `otp-popup.js` (OTP tab).
