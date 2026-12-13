// Gmail OTP settings tab. Connection and token handling happen in the background worker.
(() => {
  const form = document.getElementById("otp-form");
  const statusText = document.getElementById("otp-status");
  const connectButton = document.getElementById("otp-connect");
  const disconnectButton = document.getElementById("otp-disconnect");
  const saveStatus = document.getElementById("otp-save-status");
  const redirectEl = document.getElementById("otp-redirect");
  const copyRedirectButton = document.getElementById("otp-copy-redirect");
  const enabledInput = form.elements.otpEnabled;
  const trustedInput = form.elements.otpTrusted;

  let trustedLoaded = false;
  let currentRedirectUri = "";

  function showStatus(el, text, isError = false) {
    el.textContent = text;
    el.classList.toggle("error", isError);
    if (!isError && text) {
      window.setTimeout(() => {
        if (el.textContent === text) {
          el.textContent = "";
          el.classList.remove("error");
        }
      }, 4000);
    }
  }

  function parseTrustedDomains(raw) {
    const domains = (raw || "")
      .split(/[\s,;]+/)
      .map((item) => item.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
      .filter(Boolean);
    const valid = domains.filter((domain) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain));
    return { valid: [...new Set(valid)], invalid: domains.filter((domain) => !valid.includes(domain)) };
  }

  function render(status) {
    currentRedirectUri = status.redirectUri || "";
    redirectEl.textContent = currentRedirectUri || "Reload extension to view redirect URI.";
    if (copyRedirectButton) copyRedirectButton.disabled = !currentRedirectUri;
    enabledInput.checked = Boolean(status.enabled);
    if (!trustedLoaded) {
      trustedInput.value = (status.trustedSenderDomains || []).join(", ");
      trustedLoaded = true;
    }

    connectButton.disabled = !status.configured;
    disconnectButton.disabled = !status.connected;

    if (!status.configured) {
      statusText.textContent =
        "Gmail OTP is not configured yet. Add your Google OAuth client ID in otp/config.js, then reload the extension.";
    } else if (status.connected) {
      const who = status.email ? ` as ${status.email}` : "";
      const base = `Connected${who}. ${status.enabled ? "OTP auto-fill is on." : "Turn on auto-fill below to use it."}`;
      statusText.textContent = status.lastEvent ? `${base} (${status.lastEvent})` : base;
      if (saveStatus.classList.contains("error")) {
        showStatus(saveStatus, "", false);
      }
    } else {
      statusText.textContent =
        "Not connected. Connect Gmail to let AutoFill read recent verification emails (read-only).";
      if (status.lastError) {
        showStatus(saveStatus, status.lastError, true);
      }
    }
  }

  async function refresh() {
    try {
      const status = await chrome.runtime.sendMessage({ type: "otpStatus" });
      if (status) render(status);
    } catch (error) {
      statusText.textContent = `Unable to load OTP status: ${error.message}`;
    }
  }

  copyRedirectButton?.addEventListener("click", async () => {
    if (!currentRedirectUri) return;
    try {
      await navigator.clipboard.writeText(currentRedirectUri);
      showStatus(saveStatus, "Copied redirect URI to clipboard.");
    } catch {
      showStatus(saveStatus, "Select and copy the redirect URI manually.", true);
    }
  });

  connectButton.addEventListener("click", async () => {
    connectButton.disabled = true;
    showStatus(saveStatus, "Waiting for Google sign-in…");
    try {
      const result = await chrome.runtime.sendMessage({ type: "otpConnect" });
      if (result?.ok) {
        showStatus(saveStatus, `Gmail connected${result.email ? ` (${result.email})` : ""}.`);
      } else {
        showStatus(saveStatus, result?.error || "Gmail connection failed.", true);
      }
    } catch (error) {
      showStatus(saveStatus, error?.message || "Gmail connection failed.", true);
    } finally {
      await refresh();
    }
  });

  disconnectButton.addEventListener("click", async () => {
    try {
      await chrome.runtime.sendMessage({ type: "otpDisconnect" });
      showStatus(saveStatus, "Gmail disconnected.");
    } catch (error) {
      showStatus(saveStatus, error?.message || "Failed to disconnect Gmail.", true);
    } finally {
      await refresh();
    }
  });

  enabledInput.addEventListener("change", async () => {
    const stored = await chrome.storage.local.get(["otpSettings"]);
    await chrome.storage.local.set({
      otpSettings: {
        ...(stored.otpSettings || {}),
        enabled: enabledInput.checked
      }
    });
    showStatus(saveStatus, enabledInput.checked ? "OTP auto-fill enabled." : "OTP auto-fill paused.");
    await refresh();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const { valid, invalid } = parseTrustedDomains(trustedInput.value);
    const stored = await chrome.storage.local.get(["otpSettings"]);
    await chrome.storage.local.set({
      otpSettings: {
        ...(stored.otpSettings || {}),
        enabled: enabledInput.checked,
        trustedSenderDomains: valid
      }
    });
    trustedInput.value = valid.join(", ");
    if (invalid.length) {
      showStatus(saveStatus, `Saved. Ignored invalid domain(s): ${invalid.join(", ")}`, true);
    } else {
      showStatus(saveStatus, "OTP settings saved.");
    }
    await refresh();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && (changes.otpGmail || changes.otpSettings)) {
      refresh();
    }
  });

  refresh();
})();
