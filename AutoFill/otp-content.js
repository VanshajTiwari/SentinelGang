/*
 * Gmail OTP content script (separate from content.js so the existing
 * autofill path is unchanged).
 *
 * - Detects OTP inputs: single inputs and split "one box per digit" groups.
 * - Reports detection to the background (origin of this frame only).
 * - Fills a code only when the background asks this exact frame to, the
 * origin matches, and every target field is empty. It never submits a form.
 */
(() => {
  if (window.__autofillOtpInstalled) return;
  window.__autofillOtpInstalled = true;

  const OTP_HINT_PATTERN = /\b(otp|one[\s-]?time|verification|verify\s+code|passcode|pass\s*code|security\s+code|auth(?:entication)?\s+code|2fa|mfa|login\s+code|sign[\s-]?in\s+code|confirmation\s+code|access\s+code|email\s+code|security\s+pin|(?:\d[\s-]?)?digit\s+(?:code|pin)|(?:enter|use)\s+(?:the\s+|this\s+)?code|code\s+to\s+(?:confirm|verify)|confirm\s+your\s+identity|code\s+sent|sent\s+(?:you\s+)?a\s+code)\b/i;
  const GENERIC_CODE_ATTR_PATTERN = /\b(code|pin|token|digit|otp|passcode|verify)\b/i;
  const ALLOWED_INPUT_TYPES = new Set(["", "text", "tel", "number", "password"]);
  const MIN_GROUP_SIZE = 4;
  const MAX_GROUP_SIZE = 8;
  // Short on purpose: the background already ignores duplicates while a watch is active,
  // and a user refocusing the field after a timeout should start a new watch.
  const DETECTION_REPORT_COOLDOWN_MS = 5 * 1000;
  const SCAN_DEBOUNCE_MS = 400;

  function getTagName(element) {
    return element && typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  }

  function isVisible(element) {
    if (!element.getClientRects().length) return false;
    const style = window.getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none";
  }

  function isEditable(element) {
    return !element.disabled && !element.readOnly && element.getAttribute("aria-disabled") !== "true";
  }

  function normalizeIdentifiers(text) {
    return String(text || "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_\-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function labelText(element) {
    const root = element.getRootNode?.() || document;
    const parts = [
      element.getAttribute("autocomplete"),
      element.name,
      element.id,
      element.getAttribute("placeholder"),
      element.getAttribute("aria-label"),
      element.getAttribute("title"),
      element.getAttribute("data-testid"),
      element.getAttribute("data-automation-id"),
      element.getAttribute("data-qa")
    ];
    for (const label of element.labels || []) {
      parts.push(label.textContent);
    }
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy && typeof root.getElementById === "function") {
      for (const id of labelledBy.split(/\s+/)) {
        parts.push(root.getElementById(id)?.textContent);
      }
    }
    return normalizeIdentifiers(parts.filter(Boolean).join(" "));
  }

  function scopeOf(element) {
    const structural = element.closest?.('form, dialog, [role="dialog"], [role="tabpanel"], section, main');
    if (structural) return structural;
    let node = element.parentElement;
    let best = null;
    for (let depth = 0; depth < 4 && node && node !== document.body; depth += 1) {
      best = node;
      if ((node.textContent || "").trim().length >= 40) break;
      node = node.parentElement;
    }
    return best || element.getRootNode?.() || document;
  }

  function scopeHintText(element) {
    const scope = scopeOf(element);
    const text = scope === document || !scope.textContent ? document.body?.textContent || "" : scope.textContent;
    return normalizeIdentifiers(text).slice(0, 1200);
  }

  // Contact and account fields that can mention "verification" ("verify your email").
  // They are OTP fields only if the label also says OTP or code.
  const CONTACT_FIELD_PATTERN = /\b(e-?mail|phone|mobile|password|username|zip|postal)\b/i;
  const EXPLICIT_CODE_PATTERN = /\b(otp|one[\s-]?time|code|pin)\b/i;

  function looksLikeOtpLabel(text) {
    if (!OTP_HINT_PATTERN.test(text)) return false;
    if (CONTACT_FIELD_PATTERN.test(text) && !EXPLICIT_CODE_PATTERN.test(text)) return false;
    return true;
  }

  function isOtpSingleInput(element) {
    const type = (element.type || "text").toLowerCase();
    if (!ALLOWED_INPUT_TYPES.has(type)) return false;
    if (!isEditable(element) || !isVisible(element)) return false;
    const maxLength = element.maxLength;
    if (maxLength > 0 && (maxLength < MIN_GROUP_SIZE || maxLength > MAX_GROUP_SIZE)) return false;
    const autocomplete = (element.getAttribute("autocomplete") || "").toLowerCase();
    if (autocomplete.includes("one-time-code")) return true;
    const directLabel = labelText(element);
    if (looksLikeOtpLabel(directLabel)) return true;

    const inputMode = (element.getAttribute("inputmode") || "").toLowerCase();
    const looksLikeCodeBox =
      (maxLength >= MIN_GROUP_SIZE && maxLength <= MAX_GROUP_SIZE) ||
      inputMode === "numeric" ||
      GENERIC_CODE_ATTR_PATTERN.test(directLabel);
    if (looksLikeCodeBox && !CONTACT_FIELD_PATTERN.test(directLabel)) {
      return OTP_HINT_PATTERN.test(scopeHintText(element));
    }
    return false;
  }

  function isOtpBoxCandidate(element) {
    const type = (element.type || "text").toLowerCase();
    if (!ALLOWED_INPUT_TYPES.has(type) || !isEditable(element) || !isVisible(element)) return false;
    const autocomplete = (element.getAttribute("autocomplete") || "").toLowerCase();
    return autocomplete.includes("one-time-code") || looksLikeOtpLabel(labelText(element));
  }

  // Walks light DOM and open shadow roots, since OTP widgets are often componentised.
  function collectInputs(root, result = []) {
    if (!root || typeof root.querySelectorAll !== "function") return result;
    for (const input of root.querySelectorAll("input")) {
      result.push(input);
    }
    for (const node of root.querySelectorAll("*")) {
      if (node.shadowRoot) collectInputs(node.shadowRoot, result);
    }
    return result;
  }

  function sortByDocumentOrder(elements) {
    return elements.slice().sort((a, b) => {
      if (a === b) return 0;
      return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });
  }

  /**
   * Returns OTP field groups for this frame.
   * - kind "single": one input that takes the whole code.
   * - kind "boxes": one input per digit, grouped by their form or root.
   */
  function findOtpGroups() {
    const inputs = collectInputs(document);
    const groups = [];
    const boxesByScope = new Map();

    for (const element of inputs) {
      if (getTagName(element) !== "INPUT") continue;
      if (element.maxLength === 1 || element.getAttribute("maxlength") === "1") {
        const eligible =
          isOtpBoxCandidate(element) ||
          (ALLOWED_INPUT_TYPES.has((element.type || "text").toLowerCase()) &&
            isEditable(element) &&
            isVisible(element) &&
            OTP_HINT_PATTERN.test(scopeHintText(element)));
        if (!eligible) continue;
        const scope = scopeOf(element);
        if (!boxesByScope.has(scope)) boxesByScope.set(scope, []);
        boxesByScope.get(scope).push(element);
      } else if (isOtpSingleInput(element)) {
        groups.push({ kind: "single", inputs: [element], length: element.maxLength > 0 ? element.maxLength : 6 });
      }
    }

    for (const boxes of boxesByScope.values()) {
      const ordered = sortByDocumentOrder(boxes);
      if (ordered.length >= MIN_GROUP_SIZE && ordered.length <= MAX_GROUP_SIZE) {
        groups.push({ kind: "boxes", inputs: ordered, length: ordered.length });
      }
    }
    return groups;
  }

  function nativeSetValue(element, value) {
    const win = element.ownerDocument?.defaultView || window;
    const prototype = getTagName(element) === "TEXTAREA"
      ? win.HTMLTextAreaElement?.prototype
      : win.HTMLInputElement?.prototype;
    const setter = prototype && Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (element._valueTracker && typeof element._valueTracker.setValue === "function") {
      element._valueTracker.setValue("");
    }
    if (setter) setter.call(element, value);
    else element.value = value;

    try {
      element.dispatchEvent(new InputEvent("input", {
        bubbles: true,
        composed: true,
        cancelable: true,
        data: value,
        inputType: "insertText"
      }));
    } catch {
      element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }
    element.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  function fillGroup(group, code) {
    if (group.kind === "single") {
      const element = group.inputs[0];
      if (element.value) return { filled: false, reason: "field_not_empty" };
      if (element.maxLength > 0 && code.length > element.maxLength) {
        return { filled: false, reason: "length_mismatch" };
      }
      nativeSetValue(element, code);
      return { filled: element.value === code, reason: element.value === code ? "filled" : "value_rejected" };
    }

    if (group.inputs.length !== code.length) return { filled: false, reason: "length_mismatch" };
    if (group.inputs.some((input) => input.value)) return { filled: false, reason: "field_not_empty" };

    group.inputs.forEach((input, index) => nativeSetValue(input, code[index]));
    const allSet = group.inputs.every((input, index) => input.value === code[index]);
    return { filled: allSet, reason: allSet ? "filled" : "value_rejected" };
  }

  let lastSignature = "";
  let lastReportAt = 0;

  async function reportDetection(groups) {
    if (!groups.length) return;
    const origin = window.location.origin;
    if (!/^https?:\/\//.test(origin)) return;

    const signature = groups.map((group) => `${group.kind}:${group.length}:${group.inputs.length}`).join("|");
    const now = Date.now();
    if (signature === lastSignature && now - lastReportAt < DETECTION_REPORT_COOLDOWN_MS) return;

    try {
      const response = await chrome.runtime.sendMessage({
        type: "otpDetected",
        payload: { origin, digits: groups[0].length }
      });
      if (response?.ok) {
        lastSignature = signature;
        lastReportAt = Date.now();
      }
    } catch {
      // Extension context was invalidated (for example after an update).
    }
  }

  let scanTimer = null;
  function scheduleScan(delay = SCAN_DEBOUNCE_MS) {
    window.clearTimeout(scanTimer);
    scanTimer = window.setTimeout(() => {
      try {
        reportDetection(findOtpGroups());
      } catch {
        // Ignore detection errors on unusual pages.
      }
    }, delay);
  }

  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type !== "otpFill") return false;

      if (message.origin !== window.location.origin) {
        sendResponse({ filled: false, reason: "origin_mismatch" });
        return false;
      }
      const code = typeof message.code === "string" ? message.code : "";
      if (!/^[A-Za-z0-9]{4,8}$/.test(code)) {
        sendResponse({ filled: false, reason: "invalid_code" });
        return false;
      }

      const groups = findOtpGroups();
      if (!groups.length) {
        sendResponse({ filled: false, reason: "no_field" });
        return false;
      }

      const active = document.activeElement;
      const preferred = groups.find((group) => group.inputs.includes(active)) || groups[0];
      sendResponse(fillGroup(preferred, code));
      return false;
    });
  } catch {
    // Runtime messaging unavailable.
  }

  document.addEventListener("focusin", (event) => {
    const target = event.target;
    if (target && getTagName(target) === "INPUT") {
      lastSignature = "";
      scheduleScan(100);
    }
  }, true);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) scheduleScan(200);
  });

  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "local" && (changes.otpSettings || changes.otpGmail)) {
        lastSignature = "";
        scheduleScan(150);
      }
    });
  } catch {
    // Storage change listener unavailable.
  }

  try {
    const observer = new MutationObserver(() => scheduleScan());
    observer.observe(document.documentElement, { childList: true, subtree: true });
  } catch {
    // Ignore if the document is not ready.
  }

  scheduleScan(1200);
})();
