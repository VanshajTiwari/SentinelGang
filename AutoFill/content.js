(() => {
  if (window.__jobApplicationAutofillInstalled) return;
  window.__jobApplicationAutofillInstalled = true;

  const DEFAULT_PROFILE = {
    jobSource: "LinkedIn"
  };

  const SKIPPED_INPUT_TYPES = new Set([
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "search",
    "submit"
  ]);

  const IGNORED_TEXT_TAGS = new Set([
    "BUTTON",
    "DATALIST",
    "INPUT",
    "NOSCRIPT",
    "OPTGROUP",
    "OPTION",
    "SCRIPT",
    "SELECT",
    "STYLE",
    "SVG",
    "TEXTAREA"
  ]);

  const STOP_WORDS = new Set([
    "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "did",
    "enter", "for", "from", "how", "if", "in", "is", "it", "of", "on", "or",
    "please", "select", "specify", "tell", "that", "the", "this", "to", "us",
    "what", "where", "which", "with", "would", "you", "your"
  ]);

  const NON_AUTOFILL_PATTERN = /\b(captcha|recaptcha|hcaptcha|otp|one[\s-]?time[\s-]?password|verification\s+code|security\s+code|2fa|mfa|promo\s*code|coupon|discount\s*code|search|filter)\b/i;

  const NAME_EXCLUSION_PATTERN = /\b(company|employer|organization|org|school|college|university|institution|user|file|middle|nick|manager|supervisor|reference|referral|project|bank|account|card|street|city|state|country|domain|host|team|department|degree|course|spouse|parent|father|mother|emergency)\b/i;

  const LOCATION_EXCLUSION_PATTERN = /\b(e\s*mail|web|url|ip|mac|linkedin|github|portfolio|zip|postal|pin\s*code|country|state|province)\b/i;

  const STATE_EXCLUSION_PATTERN = /\b(please\s+state|state\s+your|state\s+whether|state\s+why|state\s+if|statement|united\s+states)\b/i;

  const COUNTRY_EXCLUSION_PATTERN = /\b(citizenship\s+status|work\s+authorization|visa|sponsorship)\b/i;

  const ASKS_IN_LAKHS_PATTERN = /\b(lpa|lakh(s)?|lac(s)?|in\s+l\b|\(l\)|per\s+annum\s+in\s+l)\b/i;

  const OPEN_ENDED_HINT_PATTERN = /\b(describe|explain|tell\s+us|share\s+your|elaborate|why\s+do\s+you|why\s+are\s+you|what\s+makes)\b/i;

  const fieldPatterns = [
    [
      "jobSource",
      [
        /\b(how\s+(did\s+|do\s+)?you\s+(find|hear|learn|know|discover|come\s+across)\s+(about\s+)?(this\s+|the\s+|our\s+)?(job|role|position|opening|opportunity|vacancy|posting|company|us)|where\s+(did\s+)?you\s+(find|hear|see|learn|discover)\s+(about\s+)?(this\s+|the\s+|our\s+)?(job|role|position|opening|opportunity|posting|us)|how\s+you\s+find\s+(the\s+|this\s+)?job)\b/i,
        /\b(referral\s+source|application\s+source|candidate\s+source|job\s+source|lead\s+source|source\s+of\s+(application|hire|referral)|hear\s+about\s+us|heard\s+about\s+(us|this)|source\s*prompt)\b/i,
        /^(?:your\s+)?(?:job\s+|application\s+|candidate\s+|referral\s+)?source$/i
      ]
    ],
    ["linkedin", [/\b(linkedin|linked\s+in)\b/i]],
    ["email", [/\b(e\s*mail(\s+address)?|mail\s+id)\b/i]],
    [
      "countryCode",
      [
        /\b(country\s*(phone|dial(ing)?|calling)?\s*code|phone\s*country\s*code|country\s*phone\s*code|dial(ing)?\s*code|calling\s*code|isd\s*code|phone\s*prefix|country\s*prefix|tel\s+country\s+code)\b/i
      ]
    ],
    [
      "phone",
      [
        /\b(phone(\s+number)?|mobile(\s+number)?|telephone|contact\s+number|cell(\s+number)?|whatsapp)\b/i
      ]
    ],
    ["password", [/\b(password|passcode|passphrase)\b/i]],
    [
      "currentCtc",
      [
        /\b(current\s+(annual\s+|fixed\s+|total\s+)?(ctc|salary|compensation|pay|package|remuneration|earnings)|present\s+(ctc|salary|compensation|package)|existing\s+(ctc|salary|package)|last\s+drawn\s+(ctc|salary)|curr\s*ctc|cctc)\b/i
      ]
    ],
    [
      "expectedCtc",
      [
        /\b(expected\s+(annual\s+|fixed\s+|total\s+)?(ctc|salary|compensation|pay|package|remuneration)|desired\s+(ctc|salary|compensation|package)|salary\s+expectation(s)?|compensation\s+expectation(s)?|target\s+(ctc|salary|compensation)|exp\s*ctc|ectc)\b/i
      ]
    ],
    [
      "company",
      [
        /\b(current\s+company|current\s+employer|present\s+employer|previous\s+employer|most\s+recent\s+employer|employer(\s+name)?|company\s+name|current\s+organization|organization(\s+name)?|workplace)\b/i,
        /^(?:company|employer|organization|org)$/i
      ]
    ],
    [
      "jobTitle",
      [
        /\b(current\s+(job\s+)?title|current\s+role|current\s+position|job\s+title|designation|position\s+title|role\s+title)\b/i,
        /^(?:title|designation|role)$/i
      ]
    ],
    [
      "noticePeriod",
      [
        /\b(notice\s+period|availability\s+to\s+join|when\s+can\s+you\s+(join|start)|how\s+soon\s+can\s+you\s+(join|start)|joining\s+time|earliest\s+start(\s+date)?|available\s+to\s+start|days\s+notice|serving\s+notice)\b/i,
        /^(?:notice|availability)$/i
      ]
    ],
    [
      "experience",
      [
        /\b(years?\s+(of\s+)?(relevant\s+|work\s+|total\s+|professional\s+)?experience|total\s+experience|work\s+experience|relevant\s+experience|experience\s+in\s+years|how\s+many\s+years\s+(of\s+)?experience)\b/i,
        /^(?:total\s+)?experience$/i
      ]
    ],
    ["firstName", [/\b(first\s*name|given\s*name|forename|f\s*name)\b/i]],
    ["lastName", [/\b(last\s*name|family\s*name|surname|l\s*name)\b/i]],
    ["fullName", [/\b(full\s*name|your\s*name|candidate\s*name|applicant\s*name|legal\s*name|first\s+and\s+last\s*name|contact\s*name)\b/i]],
    ["postalCode", [/\b(pin\s*code|pincode|postal\s*code|zip(?:\s*code)?)\b/i]],
    ["city", [/\b(current\s+city|city(\s*\/\s*town)?|town|municipality)\b/i]],
    ["state", [/\b(state(\s*\/\s*province|\s*\/\s*region|\s*\/\s*territory)?|province|region|county|territory)\b/i]],
    ["country", [/\b(country(\s+of\s+(residence|location|origin))?|nation)\b/i]],
    ["location", [/\b(current\s+location|city\s+and\s+(state|country)|location)\b/i]]
  ];

  const stateCache = {
    profile: { ...DEFAULT_PROFILE },
    enabledOrigins: [],
    disabledOrigins: [],
    enableAllSites: true,
    knowledgeBase: [],
    groqEnabled: true,
    tabOrigin: null,
    loaded: false
  };

  let loadPromise = null;
  const recentFillTimestamps = new WeakMap();
  const inFlightGroq = new WeakSet();
  const pendingLearning = new WeakMap();
  const aiFilledElements = new WeakMap();

  function applyStoredState(stored) {
    if (!stored) return;
    if ("profile" in stored) {
      stateCache.profile = { ...DEFAULT_PROFILE, ...(stored.profile || {}) };
    }
    if ("enabledOrigins" in stored) {
      stateCache.enabledOrigins = Array.isArray(stored.enabledOrigins) ? stored.enabledOrigins : [];
    }
    if ("disabledOrigins" in stored) {
      stateCache.disabledOrigins = Array.isArray(stored.disabledOrigins) ? stored.disabledOrigins : [];
    }
    if ("enableAllSites" in stored) {
      stateCache.enableAllSites = stored.enableAllSites !== false;
    }
    if ("knowledgeBase" in stored) {
      stateCache.knowledgeBase = Array.isArray(stored.knowledgeBase) ? stored.knowledgeBase : [];
    }
    if ("groqConfig" in stored) {
      stateCache.groqEnabled = stored.groqConfig?.enabled !== false;
    }
  }

  async function ensureStateLoaded() {
    if (stateCache.loaded) return;
    if (!loadPromise) {
      loadPromise = (async () => {
        try {
          const stored = await chrome.storage.local.get([
            "profile",
            "enabledOrigins",
            "disabledOrigins",
            "enableAllSites",
            "knowledgeBase",
            "groqConfig"
          ]);
          applyStoredState(stored);
        } catch {
          // Ignore storage read errors in restricted contexts.
        }

        if (window.top === window) {
          stateCache.tabOrigin = location.origin;
        } else {
          try {
            const response = await chrome.runtime.sendMessage({ type: "getTabOrigin" });
            stateCache.tabOrigin = response?.tabOrigin || null;
          } catch {
            stateCache.tabOrigin = null;
          }
        }
        stateCache.loaded = true;
      })();
    }
    await loadPromise;
  }

  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      const updated = {};
      for (const [key, change] of Object.entries(changes)) {
        updated[key] = change.newValue;
      }
      applyStoredState(updated);
    });
  } catch {
    // Ignore if runtime context was invalidated.
  }

  void ensureStateLoaded();

  function isSiteEnabled() {
    const origins = [location.origin, stateCache.tabOrigin].filter(
      (origin) => origin && origin !== "null"
    );
    if (stateCache.enableAllSites) {
      return !origins.some((origin) => stateCache.disabledOrigins.includes(origin));
    }
    return origins.some((origin) => stateCache.enabledOrigins.includes(origin));
  }

  function getTagName(element) {
    return element && typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  }

  function isFormControl(element) {
    if (!element || element.nodeType !== 1) return false;
    const tag = getTagName(element);
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    return Boolean(element.isContentEditable);
  }

  function isControlEditable(element) {
    if (!isFormControl(element)) return false;
    if (element.disabled || element.readOnly) return false;
    if (element.getAttribute("aria-disabled") === "true") return false;
    if (element.getAttribute("aria-readonly") === "true") return false;
    if (getTagName(element) === "INPUT") {
      const type = (element.type || "text").toLowerCase();
      if (SKIPPED_INPUT_TYPES.has(type)) return false;
    }
    return true;
  }

  function isElementVisible(element) {
    if (!element || element.nodeType !== 1) return false;
    if (element.closest?.('[hidden], [aria-hidden="true"]')) return false;
    const win = element.ownerDocument?.defaultView || window;
    const style = win.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    return element.getClientRects().length > 0;
  }

  function isPlaceholderOption(option, index) {
    if (!option) return true;
    if (option.disabled) return true;
    const value = (option.value || "").trim();
    const text = (option.textContent || "").trim();
    if (!value) return true;
    if (index === 0) {
      if (/^(?:-+|–+|—+|select\b|choose\b|please\b|pick\b|none\b|--)/i.test(text)) {
        return true;
      }
      if (/^(?:-1|0|default|placeholder|select|none|empty)$/i.test(value)) {
        return true;
      }
    }
    return false;
  }

  function isFieldEmpty(element) {
    const tag = getTagName(element);
    if (element.isContentEditable) {
      return !(element.textContent || "").trim();
    }
    if (tag === "SELECT") {
      const idx = element.selectedIndex;
      if (idx < 0) return true;
      return isPlaceholderOption(element.options[idx], idx);
    }
    return !(element.value || "").trim();
  }

  function readControlValue(element) {
    const tag = getTagName(element);
    if (element.isContentEditable) {
      return (element.textContent || "").trim();
    }
    if (tag === "SELECT") {
      const idx = element.selectedIndex;
      if (idx < 0) return "";
      const opt = element.options[idx];
      if (!opt || isPlaceholderOption(opt, idx)) return "";
      return (opt.textContent || opt.value || "").trim();
    }
    return (element.value || "").trim();
  }

  function extractCleanText(node) {
    if (!node) return "";
    if (node.nodeType === 3) return node.nodeValue || "";
    if (node.nodeType !== 1) return "";
    const tag = getTagName(node);
    if (IGNORED_TEXT_TAGS.has(tag)) return "";
    if (node.getAttribute?.("role") === "alert") return "";
    const className = typeof node.className === "string" ? node.className : "";
    if (/\b(error|validation|helper-error)\b/i.test(className)) return "";

    let text = "";
    for (const child of node.childNodes) {
      const part = extractCleanText(child);
      if (part) text += (text ? " " : "") + part;
    }
    return text.replace(/\s+/g, " ").trim();
  }

  function findById(rootNode, id) {
    if (!id) return null;
    if (rootNode && typeof rootNode.getElementById === "function") {
      const found = rootNode.getElementById(id);
      if (found) return found;
    }
    if (rootNode && typeof rootNode.querySelector === "function") {
      try {
        const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id;
        const found = rootNode.querySelector(`#${escaped}`);
        if (found) return found;
      } catch {
        // Ignore invalid selector.
      }
    }
    return document.getElementById(id);
  }

  function normalizeText(raw) {
    return (raw || "")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_\-.[\]/]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeQuestion(raw) {
    return (raw || "")
      .toLowerCase()
      .replace(/[*?:()[\]{}"'`]/g, " ")
      .replace(/\brequired\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function getFieldDescriptions(element) {
    const rootNode = element.getRootNode?.() || document;

    const directParts = [
      element.name,
      element.id,
      element.getAttribute("placeholder"),
      element.getAttribute("aria-label"),
      element.getAttribute("autocomplete"),
      element.getAttribute("title"),
      element.getAttribute("data-testid"),
      element.getAttribute("data-automation-id"),
      element.getAttribute("data-qa"),
      element.getAttribute("data-test"),
      element.getAttribute("data-field"),
      element.getAttribute("data-field-name")
    ];

    const labelParts = [];
    if (element.labels) {
      for (const label of element.labels) {
        labelParts.push(extractCleanText(label));
      }
    }

    const enclosingLabel = element.closest?.("label");
    if (enclosingLabel) {
      labelParts.push(extractCleanText(enclosingLabel));
    }

    if (element.id && typeof rootNode.querySelectorAll === "function") {
      try {
        const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(element.id) : element.id;
        for (const label of rootNode.querySelectorAll(`label[for="${escaped}"]`)) {
          labelParts.push(extractCleanText(label));
        }
      } catch {
        // Ignore invalid selector.
      }
    }

    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const el = findById(rootNode, id);
        if (el) labelParts.push(extractCleanText(el));
      }
    }

    const contextualParts = [];
    let container = element.parentElement;
    let bestContainer = null;
    for (let depth = 0; depth < 4 && container; depth += 1) {
      const containerTag = getTagName(container);
      if (containerTag === "FORM" || containerTag === "BODY" || containerTag === "HTML") break;
      const controls = container.querySelectorAll(
        'input:not([type="hidden"]), textarea, select, [contenteditable="true"], [contenteditable=""]'
      );
      if (controls.length <= 1) {
        bestContainer = container;
        container = container.parentElement;
      } else {
        break;
      }
    }

    if (bestContainer) {
      const labelSelectors =
        'label, legend, [role="heading"], h1, h2, h3, h4, h5, h6, th, [class*="label" i], [class*="question" i], [class*="prompt" i], [class*="title" i]';
      for (const node of bestContainer.querySelectorAll(labelSelectors)) {
        contextualParts.push(extractCleanText(node));
      }
      if (!contextualParts.filter(Boolean).length) {
        contextualParts.push(extractCleanText(bestContainer));
      }
    }

    if (element.previousElementSibling) {
      contextualParts.push(extractCleanText(element.previousElementSibling));
    }
    if (element.parentElement?.previousElementSibling) {
      const prev = element.parentElement.previousElementSibling;
      if (!prev.querySelector?.("input, textarea, select")) {
        contextualParts.push(extractCleanText(prev));
      }
    }

    const describedBy = element.getAttribute("aria-describedby");
    if (describedBy) {
      for (const id of describedBy.split(/\s+/)) {
        const el = findById(rootNode, id);
        if (el) contextualParts.push(extractCleanText(el));
      }
    }
    const ariaDescription = element.getAttribute("aria-description");
    if (ariaDescription) contextualParts.push(ariaDescription);

    return {
      direct: normalizeText(directParts.filter(Boolean).join(" ")),
      labels: normalizeText(labelParts.filter(Boolean).join(" ")),
      contextual: normalizeText(contextualParts.filter(Boolean).join(" ")),
      rawLabel: labelParts.filter(Boolean).join(" ").trim(),
      rawContextual: contextualParts.filter(Boolean).join(" ").trim(),
      rawDirect: (
        element.getAttribute("aria-label") ||
        element.getAttribute("placeholder") ||
        element.getAttribute("title") ||
        ""
      ).trim()
    };
  }

  function getBestQuestionText(element, descriptions = getFieldDescriptions(element)) {
    const candidate =
      descriptions.rawLabel ||
      descriptions.rawContextual ||
      descriptions.rawDirect ||
      descriptions.direct;
    return (candidate || "").replace(/\s+/g, " ").trim();
  }

  function matchPatterns(description, element) {
    if (!description) return null;

    const isTextarea = getTagName(element) === "TEXTAREA";
    const isOpenEnded = isTextarea || OPEN_ENDED_HINT_PATTERN.test(description);

    for (const [key, patterns] of fieldPatterns) {
      for (const pattern of patterns) {
        if (pattern.test(description)) {
          if (isOpenEnded && (key === "company" || key === "experience" || key === "jobTitle")) {
            continue;
          }
          if (key === "phone" && /\b(extension|ext)\b/i.test(description)) {
            continue;
          }
          if (key === "state" && STATE_EXCLUSION_PATTERN.test(description)) {
            continue;
          }
          if (key === "country" && COUNTRY_EXCLUSION_PATTERN.test(description)) {
            continue;
          }
          if (key === "location" && LOCATION_EXCLUSION_PATTERN.test(description) && !/\b(city|location)\b/i.test(description)) {
            continue;
          }
          if (key === "jobTitle" && /\b(applied|applying)\s+for\b/i.test(description)) {
            continue;
          }
          return key;
        }
      }
    }

    if (!isOpenEnded && /\bname\b/i.test(description) && !NAME_EXCLUSION_PATTERN.test(description)) {
      return "fullName";
    }

    if (!isOpenEnded && /\baddress\b/i.test(description) && !LOCATION_EXCLUSION_PATTERN.test(description)) {
      return "location";
    }

    return null;
  }

  function profileKey(element, descriptions = getFieldDescriptions(element)) {
    if (element.getAttribute("role") === "searchbox" || element.closest?.('[role="search"]')) {
      return null;
    }

    const type = getTagName(element) === "INPUT" ? (element.type || "text").toLowerCase() : "";
    const autocomplete = (element.getAttribute("autocomplete") || "").toLowerCase();
    const { direct, labels, contextual } = descriptions;
    const primary = [labels, direct].filter(Boolean).join(" ").trim();
    const combined = [primary, contextual].filter(Boolean).join(" ").trim();

    if (NON_AUTOFILL_PATTERN.test(primary || combined)) return null;

    if (type === "password" || /\bpassword\b/.test(autocomplete)) return "password";
    if (type === "email" || autocomplete === "email") return "email";
    if (autocomplete === "tel-country-code") return "countryCode";
    if (autocomplete === "tel-national") return "phone";
    if (type === "tel" || /\btel\b/.test(autocomplete)) {
      const matched = matchPatterns(primary || combined, element);
      return matched === "countryCode" ? "countryCode" : "phone";
    }
    if (autocomplete === "given-name") return "firstName";
    if (autocomplete === "family-name") return "lastName";
    if (autocomplete === "name") return "fullName";
    if (autocomplete === "organization") return "company";
    if (autocomplete === "organization-title") return "jobTitle";
    if (autocomplete === "address-level2") return "city";
    if (autocomplete === "address-level1") return "state";
    if (autocomplete === "postal-code") return "postalCode";
    if (autocomplete === "country" || autocomplete === "country-name") return "country";

    return (
      matchPatterns(labels, element) ||
      matchPatterns(direct, element) ||
      matchPatterns(primary, element) ||
      matchPatterns(contextual, element)
    );
  }

  function hasSeparateCountryCodeField(element) {
    const scope = element.closest?.("form") || element.getRootNode?.() || document;
    if (!scope || typeof scope.querySelectorAll !== "function") return false;
    for (const candidate of scope.querySelectorAll("input, select")) {
      if (candidate === element) continue;
      if (profileKey(candidate) === "countryCode") return true;
    }
    return false;
  }

  function normalizePhoneValue(rawPhone, profile, element) {
    const cleaned = rawPhone.trim();
    const digitsOnly = cleaned.replace(/\D/g, "");
    if (!digitsOnly) return cleaned;

    const ccDigits = (profile.countryCode || "").replace(/\D/g, "");
    const maxLength = parseInt(element.getAttribute("maxlength") || "", 10);
    const { direct, labels } = getFieldDescriptions(element);
    const hintText = `${direct} ${labels}`;
    const wantsLocalTenDigits =
      maxLength === 10 ||
      /\b(10[\s-]*digit|without\s+country\s+code|local\s+number|phone[\s-]*number)\b/i.test(hintText) ||
      hasSeparateCountryCodeField(element);

    let localDigits = digitsOnly;
    if (ccDigits && digitsOnly.length > 10 && digitsOnly.startsWith(ccDigits)) {
      localDigits = digitsOnly.slice(ccDigits.length);
    } else if (digitsOnly.length > 10 && cleaned.startsWith("+")) {
      localDigits = digitsOnly.slice(-10);
    } else if (digitsOnly.length === 11 && digitsOnly.startsWith("0")) {
      localDigits = digitsOnly.slice(1);
    }

    if (wantsLocalTenDigits) {
      return localDigits.length > 10 ? localDigits.slice(-10) : localDigits;
    }

    return cleaned;
  }

  function parseCtcValues(raw) {
    const text = (raw || "").trim();
    if (!text) return null;
    const normalized = text.replace(/(\d),(?=\d)/g, "$1");
    const match = normalized.match(/(\d+(?:\.\d+)?)/);
    if (!match) return null;
    const num = parseFloat(match[1]);
    if (Number.isNaN(num)) return null;

    let rupees;
    let lakhs;
    if (/\b(cr|crore|crores)\b/i.test(normalized)) {
      rupees = Math.round(num * 10000000);
      lakhs = Number((rupees / 100000).toFixed(2));
    } else if (/\b(lpa|lakh|lakhs|lac|lacs|l)\b/i.test(normalized) || num < 1000) {
      lakhs = Number(num.toFixed(2));
      rupees = Math.round(num * 100000);
    } else if (/\bk\b/i.test(normalized)) {
      rupees = Math.round(num * 1000);
      lakhs = Number((rupees / 100000).toFixed(2));
    } else {
      rupees = Math.round(num);
      lakhs = Number((rupees / 100000).toFixed(2));
    }

    return {
      lakhs: String(lakhs),
      rupees: String(rupees)
    };
  }

  function formatCtcForElement(rawCtc, element, descriptions) {
    const parsed = parseCtcValues(rawCtc);
    if (!parsed) return rawCtc;
    const hint = `${descriptions.labels} ${descriptions.direct} ${descriptions.contextual}`;
    if (ASKS_IN_LAKHS_PATTERN.test(hint)) {
      return parsed.lakhs;
    }
    return parsed.rupees;
  }

  function resolveProfileValue(profile, key, element, descriptions = getFieldDescriptions(element)) {
    if (!profile) return null;

    let raw = null;
    if (key === "firstName") {
      const full = (profile.fullName || "").trim();
      raw = full ? full.split(/\s+/)[0] : "";
    } else if (key === "lastName") {
      const parts = (profile.fullName || "").trim().split(/\s+/);
      raw = parts.length > 1 ? parts.slice(1).join(" ") : "";
    } else if (key === "jobSource") {
      raw = profile.jobSource !== undefined ? profile.jobSource : DEFAULT_PROFILE.jobSource;
    } else if (key === "location") {
      raw =
        (profile.location || "").trim() ||
        [profile.city, profile.state, profile.country]
          .map((part) => (part || "").trim())
          .filter(Boolean)
          .join(", ");
    } else {
      raw = profile[key];
    }

    if (typeof raw !== "string") return null;
    let value = raw.trim();
    if (!value) return null;

    if (key === "currentCtc" || key === "expectedCtc") {
      value = formatCtcForElement(value, element, descriptions);
    }

    if (key === "phone" && getTagName(element) === "INPUT") {
      value = normalizePhoneValue(value, profile, element);
    }

    if (getTagName(element) === "INPUT") {
      const type = (element.type || "text").toLowerCase();
      const inputMode = (element.getAttribute("inputmode") || "").toLowerCase();
      if (type === "number" || inputMode === "numeric" || inputMode === "decimal") {
        const withoutCommas = value.replace(/(\d),(?=\d)/g, "$1");
        const numeric = withoutCommas.match(/\d+(?:\.\d+)?/)?.[0];
        return numeric || null;
      }
      if (type === "url" && key === "linkedin" && !/^https?:\/\//i.test(value)) {
        value = `https://${value.replace(/^\/+/, "")}`;
      }
    }

    return value;
  }

  function meaningfulTokens(normalized) {
    return normalized
      .split(/\s+/)
      .filter((tok) => tok && !STOP_WORDS.has(tok));
  }

  function findKnowledgeMatch(questionText) {
    const norm = normalizeQuestion(questionText);
    if (!norm || !stateCache.knowledgeBase.length) return null;

    const exact = stateCache.knowledgeBase.find(
      (entry) => entry.normalizedQuestion === norm || normalizeQuestion(entry.question) === norm
    );
    if (exact?.answer) return exact;

    const qTokens = meaningfulTokens(norm);
    if (qTokens.length < 2) return null;
    const qSet = new Set(qTokens);

    let bestEntry = null;
    let bestScore = 0;

    for (const entry of stateCache.knowledgeBase) {
      if (!entry.answer) continue;
      const eNorm = entry.normalizedQuestion || normalizeQuestion(entry.question);
      const eTokens = meaningfulTokens(eNorm);
      if (eTokens.length < 2) continue;
      const eSet = new Set(eTokens);

      let intersection = 0;
      for (const tok of qSet) {
        if (eSet.has(tok)) intersection += 1;
      }
      const union = new Set([...qSet, ...eSet]).size;
      const score = union ? intersection / union : 0;
      if (score >= 0.78 && score > bestScore) {
        bestScore = score;
        bestEntry = entry;
      }
    }

    return bestEntry;
  }

  function dispatchFieldEvents(element, value) {
    const win = element.ownerDocument?.defaultView || window;
    try {
      const InputEventCtor = win.InputEvent || InputEvent;
      element.dispatchEvent(
        new InputEventCtor("input", {
          bubbles: true,
          composed: true,
          cancelable: true,
          data: value,
          inputType: "insertText"
        })
      );
    } catch {
      element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    }
    element.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }

  function setValue(element, value) {
    if (element.isContentEditable) {
      element.textContent = value;
      dispatchFieldEvents(element, value);
      return;
    }

    const tag = getTagName(element);
    const win = element.ownerDocument?.defaultView || window;
    const prototype =
      tag === "TEXTAREA"
        ? win.HTMLTextAreaElement?.prototype
        : tag === "SELECT"
          ? win.HTMLSelectElement?.prototype
          : win.HTMLInputElement?.prototype;
    const setter = prototype && Object.getOwnPropertyDescriptor(prototype, "value")?.set;

    if (element._valueTracker && typeof element._valueTracker.setValue === "function") {
      element._valueTracker.setValue(element.value === value ? "__autofill_reset__" : "");
    }

    if (setter) {
      setter.call(element, value);
    } else {
      element.value = value;
    }

    dispatchFieldEvents(element, value);
  }

  function matchRangeOption(options, num) {
    for (const option of options) {
      const text = option.textContent.trim();
      const rangeMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/i);
      if (rangeMatch) {
        const min = parseFloat(rangeMatch[1]);
        const max = parseFloat(rangeMatch[2]);
        if (num >= min && num <= max) return option;
      }
      const plusMatch = text.match(/(\d+(?:\.\d+)?)\s*\+/);
      if (plusMatch && num >= parseFloat(plusMatch[1])) {
        return option;
      }
      const singleMatch = text.match(/\b(\d+(?:\.\d+)?)\b/);
      if (singleMatch && parseFloat(singleMatch[1]) === num) {
        return option;
      }
    }
    return null;
  }

  function findSelectMatch(candidates, target) {
    const normalized = target.trim().toLowerCase();
    if (!normalized) return null;

    const exact = candidates.find(
      (option) =>
        option.value.trim().toLowerCase() === normalized ||
        option.textContent.trim().toLowerCase() === normalized
    );
    if (exact) return exact;

    const containsMatches = candidates
      .filter((option) => {
        const optText = option.textContent.trim().toLowerCase();
        const optValue = option.value.trim().toLowerCase();
        return (
          optText.includes(normalized) ||
          optValue.includes(normalized) ||
          (optText.length >= 3 && normalized.includes(optText))
        );
      })
      .sort((a, b) => a.textContent.trim().length - b.textContent.trim().length);

    return containsMatches[0] || null;
  }

  function fillSelect(element, value, key) {
    const candidates = [...element.options].filter(
      (option, index) => !isPlaceholderOption(option, index)
    );
    if (!candidates.length) return false;

    let match = findSelectMatch(candidates, value);

    if (!match && key === "countryCode") {
      const digits = value.replace(/\D/g, "");
      if (digits) {
        match =
          candidates.find((option) => {
            const optText = option.textContent.trim();
            return new RegExp(`(?:\\+|\\b)${digits}\\b`).test(optText) || option.value.trim() === digits;
          }) || null;
      }
      if (!match && stateCache.profile?.country) {
        match = findSelectMatch(candidates, stateCache.profile.country);
      }
    }

    if (!match && (key === "currentCtc" || key === "expectedCtc")) {
      const parsed = parseCtcValues(stateCache.profile?.[key] || value);
      if (parsed) {
        match =
          findSelectMatch(candidates, parsed.lakhs) ||
          findSelectMatch(candidates, parsed.rupees) ||
          matchRangeOption(candidates, parseFloat(parsed.lakhs)) ||
          matchRangeOption(candidates, parseFloat(parsed.rupees));
      }
    }

    if (!match && (key === "experience" || key === "noticePeriod")) {
      const numMatch = value.replace(/(\d),(?=\d)/g, "$1").match(/\d+(?:\.\d+)?/);
      if (numMatch) {
        match = matchRangeOption(candidates, parseFloat(numMatch[0]));
      }
    }

    if (!match) return false;
    setValue(element, match.value);
    return true;
  }

  function showToast(message) {
    try {
      if (!document?.body || typeof document.createElement !== "function") return;
      const existing = document.querySelector('[data-autofill-toast="true"]');
      if (existing) existing.remove();

      const toast = document.createElement("div");
      toast.setAttribute("data-autofill-toast", "true");
      toast.textContent = message;
      Object.assign(toast.style, {
        position: "fixed",
        right: "16px",
        bottom: "16px",
        zIndex: "2147483647",
        maxWidth: "320px",
        padding: "8px 12px",
        borderRadius: "8px",
        background: "#202a42",
        color: "#ffffff",
        fontFamily: 'Inter, "Segoe UI", sans-serif',
        fontSize: "12px",
        fontWeight: "600",
        boxShadow: "0 6px 20px rgba(0,0,0,0.2)",
        pointerEvents: "none",
        opacity: "0.95"
      });
      document.body.appendChild(toast);
      window.setTimeout(() => {
        toast.remove?.();
      }, 2600);
    } catch {
      // Ignore in non-DOM test environments.
    }
  }

  function applyResolvedValue(element, value, key = null) {
    if (getTagName(element) === "SELECT") {
      return fillSelect(element, value, key);
    }
    if (getTagName(element) === "INPUT") {
      const type = (element.type || "text").toLowerCase();
      if (type === "number") {
        const numeric = value.replace(/(\d),(?=\d)/g, "$1").match(/\d+(?:\.\d+)?/)?.[0];
        if (!numeric) return false;
        setValue(element, numeric);
        return true;
      }
    }
    setValue(element, value);
    return true;
  }

  function isEligibleForLearning(element, descriptions, questionText = "") {
    if (!isControlEditable(element)) return false;
    if (getTagName(element) === "INPUT" && (element.type || "").toLowerCase() === "password") {
      return false;
    }
    if (element.getAttribute("role") === "searchbox" || element.closest?.('[role="search"]')) {
      return false;
    }
    // One-time codes are handled only by the Gmail OTP module (otp-content.js).
    if ((element.getAttribute("autocomplete") || "").toLowerCase().includes("one-time-code")) {
      return false;
    }
    const text = `${descriptions.labels} ${descriptions.direct} ${descriptions.contextual} ${questionText}`.trim();
    if (!text || NON_AUTOFILL_PATTERN.test(text)) return false;
    return true;
  }

  function fillSync(element) {
    if (!isSiteEnabled()) return { filled: false, status: "disabled" };
    if (!isControlEditable(element)) return { filled: false, status: "ineligible" };
    if (!isFieldEmpty(element)) return { filled: false, status: "nonempty" };

    const descriptions = getFieldDescriptions(element);
    const questionText = getBestQuestionText(element, descriptions);
    const now = Date.now();
    const lastFill = recentFillTimestamps.get(element);
    if (lastFill && now - lastFill < 150) return { filled: false, status: "debounced" };

    const key = profileKey(element, descriptions);
    if (key) {
      if (key === "password" && !stateCache.profile?.autofillPassword) {
        return { filled: false, status: "password_disabled" };
      }
      const fieldQuestion = questionText || normalizeText(key);
      const value = resolveProfileValue(stateCache.profile, key, element, descriptions);
      if (!value) {
        return { filled: false, status: "empty_profile_value", key, questionText: fieldQuestion, descriptions };
      }

      const ok = applyResolvedValue(element, value, key);
      if (ok) recentFillTimestamps.set(element, now);
      return {
        filled: ok,
        status: ok ? "profile" : "select_no_match",
        key,
        questionText: fieldQuestion,
        descriptions
      };
    }

    if (!questionText || !isEligibleForLearning(element, descriptions, questionText)) {
      return { filled: false, status: "no_question" };
    }

    const kbMatch = findKnowledgeMatch(questionText);
    if (kbMatch) {
      const ok = applyResolvedValue(element, kbMatch.answer, null);
      if (ok) recentFillTimestamps.set(element, now);
      return {
        filled: ok,
        status: ok ? "kb" : "kb_no_match",
        questionText,
        descriptions
      };
    }

    return { filled: false, status: "unknown", questionText, descriptions };
  }

  async function queryGroqForElement(element, questionText, descriptions) {
    if (!isEligibleForLearning(element, descriptions, questionText)) return false;
    if (inFlightGroq.has(element)) return false;

    const now = Date.now();
    const lastFill = recentFillTimestamps.get(element);
    if (lastFill && now - lastFill < 400) return false;
    recentFillTimestamps.set(element, now);

    if (!stateCache.groqEnabled) {
      pendingLearning.set(element, questionText);
      return false;
    }

    inFlightGroq.add(element);
    try {
      const options =
        getTagName(element) === "SELECT"
          ? [...element.options]
              .filter((opt, idx) => !isPlaceholderOption(opt, idx))
              .map((opt) => ({
                label: (opt.textContent || "").trim(),
                value: (opt.value || "").trim()
              }))
              .filter((option) => option.label || option.value)
          : [];

      const response = await chrome.runtime.sendMessage({
        type: "askGroq",
        payload: {
          question: questionText,
          tag: getTagName(element).toLowerCase(),
          type: (element.type || "").toLowerCase(),
          placeholder: element.getAttribute("placeholder") || "",
          options,
          pageTitle: document.title || "",
          pageHost: location.hostname || ""
        }
      });

      if (!isFieldEmpty(element)) return false;

      if (response?.known && response.answer) {
        const applied = applyResolvedValue(element, response.answer, null);
        if (applied) {
          aiFilledElements.set(element, { question: questionText, answer: response.answer });
          return true;
        }
      }

      pendingLearning.set(element, questionText);
      if (!response?.reason) {
        showToast("AutoFill: Answer this question to save it to Knowledge Base");
      }
      return false;
    } catch {
      pendingLearning.set(element, questionText);
      return false;
    } finally {
      inFlightGroq.delete(element);
    }
  }

  async function fill(element) {
    if (!element) return false;
    if (!stateCache.loaded) {
      await ensureStateLoaded();
    }
    const result = fillSync(element);
    if (result.filled) return true;
    if (shouldAskGroq(result)) {
      return queryGroqForElement(element, result.questionText, result.descriptions);
    }
    return false;
  }

  function shouldAskGroq(result) {
    return (
      ["unknown", "empty_profile_value", "select_no_match", "kb_no_match"].includes(result.status) &&
      Boolean(result.questionText)
    );
  }

  async function recordUserAnswer(element) {
    await ensureStateLoaded();
    if (!isSiteEnabled()) return;
    if (!isControlEditable(element)) return;

    const descriptions = getFieldDescriptions(element);
    if (!isEligibleForLearning(element, descriptions)) return;

    let questionText = pendingLearning.get(element);
    const aiInfo = aiFilledElements.get(element);
    const currentValue = readControlValue(element);

    if (!currentValue) return;

    if (aiInfo) {
      if (currentValue === aiInfo.answer) return;
      questionText = aiInfo.question;
    }

    if (!questionText) return;

    const norm = normalizeQuestion(questionText);
    const existing = stateCache.knowledgeBase.find(
      (item) => item.normalizedQuestion === norm
    );
    if (existing && existing.answer === currentValue) return;

    const newEntry = {
      id: existing?.id || `kb_${Date.now()}`,
      question: questionText,
      normalizedQuestion: norm,
      answer: currentValue,
      source: "user",
      updatedAt: Date.now()
    };

    const nextList = existing
      ? stateCache.knowledgeBase.map((item) => (item.normalizedQuestion === norm ? newEntry : item))
      : [newEntry, ...stateCache.knowledgeBase];
    stateCache.knowledgeBase = nextList;

    if (aiInfo) {
      aiFilledElements.set(element, { question: questionText, answer: currentValue });
    }

    try {
      await chrome.runtime.sendMessage({
        type: "saveKnowledge",
        payload: { question: questionText, answer: currentValue, source: "user" }
      });
      showToast("Saved answer to AutoFill Knowledge Base");
    } catch {
      try {
        await chrome.storage.local.set({ knowledgeBase: nextList });
        showToast("Saved answer to AutoFill Knowledge Base");
      } catch {
        // Ignore storage errors.
      }
    }
  }

  function collectControls(root, result = []) {
    if (!root || typeof root.querySelectorAll !== "function") return result;
    const controls = root.querySelectorAll(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""]'
    );
    for (const control of controls) {
      result.push(control);
    }
    for (const node of root.querySelectorAll("*")) {
      if (node.shadowRoot) {
        collectControls(node.shadowRoot, result);
      }
    }
    return result;
  }

  async function fillAllOnPage() {
    await ensureStateLoaded();
    if (!isSiteEnabled()) return { filledCount: 0, siteDisabled: true };

    const controls = collectControls(document);
    let filledCount = 0;
    const unknownControls = [];

    for (const control of controls) {
      if (!isElementVisible(control)) continue;
      const result = fillSync(control);
      if (result.filled) {
        filledCount += 1;
      } else if (shouldAskGroq(result)) {
        unknownControls.push({ control, questionText: result.questionText, descriptions: result.descriptions });
      }
    }

    if (unknownControls.length && stateCache.groqEnabled) {
      const batch = unknownControls.slice(0, 10);
      const aiResults = await Promise.all(
        batch.map(({ control, questionText, descriptions }) =>
          queryGroqForElement(control, questionText, descriptions)
        )
      );
      filledCount += aiResults.filter(Boolean).length;
    }

    return { filledCount, siteDisabled: false };
  }

  function resolveEventTarget(event) {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    for (const node of path) {
      if (!node || node.nodeType !== 1) continue;
      if (isFormControl(node)) return node;
      if (getTagName(node) === "LABEL" && node.control) return node.control;
    }
    return null;
  }

  function resolveInteractionControl(event) {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    for (const node of path) {
      if (isFormControl(node)) return node;
    }
    return null;
  }

  document.addEventListener(
    "focusin",
    (event) => {
      const target = resolveInteractionControl(event);
      if (target) void fill(target);
    },
    true
  );

  document.addEventListener(
    "click",
    (event) => {
      const target = resolveInteractionControl(event);
      if (target) void fill(target);
    },
    true
  );

  document.addEventListener(
    "change",
    (event) => {
      const target = resolveEventTarget(event);
      if (target) void recordUserAnswer(target);
    },
    true
  );

  document.addEventListener(
    "focusout",
    (event) => {
      const target = resolveEventTarget(event);
      if (target) void recordUserAnswer(target);
    },
    true
  );

  window.__jobApplicationAutofillFillPage = fillAllOnPage;

  try {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === "fillPage") {
        fillAllOnPage()
          .then((result) => sendResponse(result))
          .catch(() => sendResponse({ filledCount: 0 }));
        return true;
      }
    });
  } catch {
    // Ignore if runtime messaging is unavailable.
  }
})();
