const DEFAULT_JOB_SOURCE = "LinkedIn";
const DEFAULT_GROQ_CONFIG = {
  enabled: true,
  apiKey: "",
  model: "openai/gpt-oss-20b"
};
const LEGACY_GROQ_MODEL = "llama-3.1-8b-instant";

const form = document.getElementById("profile-form");
const resumeForm = document.getElementById("resume-form");
const resumeTextEl = document.getElementById("resume-text");
const resumeFileEl = document.getElementById("resume-file");
const resumeMetaEl = document.getElementById("resume-meta");
const resumeStatus = document.getElementById("resume-status");
const extractProfileBtn = document.getElementById("extract-profile");
const kbForm = document.getElementById("kb-form");
const groqForm = document.getElementById("groq-form");
const clearDataBtn = document.getElementById("clear-data");
const allSitesToggle = document.getElementById("all-sites-toggle");
const siteToggle = document.getElementById("site-toggle");
const fillPageButton = document.getElementById("fill-page");
const siteStatus = document.getElementById("site-status");
const saveStatus = document.getElementById("save-status");
const groqStatus = document.getElementById("groq-status");
const testGroqButton = document.getElementById("test-groq");
const kbListEl = document.getElementById("kb-list");
const kbCountEl = document.getElementById("kb-count");
const kbSearchEl = document.getElementById("kb-search");
const tabButtons = document.querySelectorAll(".tab-button");
const tabPanels = document.querySelectorAll(".tab-panel");

let activeTab;
let currentOrigin;
let currentHostname;
let enableAllSites = true;
let enabledOrigins = [];
let disabledOrigins = [];
let knowledgeBase = [];
let clearArmed = false;

function switchTab(name) {
  for (const btn of tabButtons) {
    btn.classList.toggle("active", btn.dataset.tab === name);
  }
  for (const panel of tabPanels) {
    panel.classList.toggle("active", panel.id === `tab-${name}`);
  }
}

for (const btn of tabButtons) {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
}

function readForm() {
  const data = new FormData(form);
  return {
    fullName: (data.get("fullName") || "").trim(),
    email: (data.get("email") || "").trim(),
    countryCode: (data.get("countryCode") || "").trim(),
    phone: (data.get("phone") || "").trim(),
    city: (data.get("city") || "").trim(),
    state: (data.get("state") || "").trim(),
    country: (data.get("country") || "").trim(),
    postalCode: (data.get("postalCode") || "").trim(),
    location: (data.get("location") || "").trim(),
    company: (data.get("company") || "").trim(),
    jobTitle: (data.get("jobTitle") || "").trim(),
    noticePeriod: (data.get("noticePeriod") || "").trim(),
    experience: (data.get("experience") || "").trim(),
    currentCtc: (data.get("currentCtc") || "").trim(),
    expectedCtc: (data.get("expectedCtc") || "").trim(),
    linkedin: (data.get("linkedin") || "").trim(),
    jobSource: (data.get("jobSource") ?? DEFAULT_JOB_SOURCE).trim(),
    password: data.get("password") || "",
    autofillPassword: form.elements.autofillPassword.checked
  };
}

function populateForm(profile) {
  const merged = {
    jobSource: DEFAULT_JOB_SOURCE,
    ...(profile || {})
  };
  for (const [key, value] of Object.entries(merged)) {
    const field = form.elements.namedItem(key);
    if (!field) continue;
    if (field.type === "checkbox") field.checked = Boolean(value);
    else field.value = value ?? "";
  }
}

function populateGroqForm(groqConfig) {
  const merged = {
    ...DEFAULT_GROQ_CONFIG,
    ...(groqConfig || {})
  };
  if (!merged.model || merged.model === LEGACY_GROQ_MODEL) {
    merged.model = DEFAULT_GROQ_CONFIG.model;
  }
  groqForm.elements.groqEnabled.checked = merged.enabled !== false;
  groqForm.elements.groqApiKey.value = merged.apiKey || "";
  groqForm.elements.groqModel.value = merged.model || DEFAULT_GROQ_CONFIG.model;
}

function readGroqForm() {
  return {
    enabled: groqForm.elements.groqEnabled.checked,
    apiKey: (groqForm.elements.groqApiKey.value || "").trim(),
    model: (groqForm.elements.groqModel.value || "").trim() || DEFAULT_GROQ_CONFIG.model
  };
}

function updateResumeMeta(meta, text) {
  const length = (text || "").length;
  if (meta?.fileName) {
    resumeMetaEl.textContent = `Loaded ${meta.fileName} (${meta.format || "TEXT"}, ${length.toLocaleString()} chars)`;
  } else if (length) {
    resumeMetaEl.textContent = `Saved resume text (${length.toLocaleString()} chars)`;
  } else {
    resumeMetaEl.textContent = "No resume loaded yet.";
  }
}

async function applyExtractedProfileFromText(text) {
  if (!globalThis.ResumeParser?.extractProfileFromResume) return 0;
  const extracted = globalThis.ResumeParser.extractProfileFromResume(text);
  const current = readForm();
  let updatedCount = 0;

  for (const [key, value] of Object.entries(extracted)) {
    if (!value) continue;
    if (!current[key]) {
      current[key] = value;
      updatedCount += 1;
    }
  }

  if (updatedCount > 0) {
    populateForm(current);
    await chrome.storage.local.set({ profile: current });
  }
  return updatedCount;
}

function renderKnowledgeBase() {
  kbCountEl.textContent = String(knowledgeBase.length);
  const query = (kbSearchEl.value || "").trim().toLowerCase();
  const filtered = query
    ? knowledgeBase.filter(
        (item) =>
          item.question.toLowerCase().includes(query) ||
          item.answer.toLowerCase().includes(query)
      )
    : knowledgeBase;

  kbListEl.textContent = "";
  if (!filtered.length) {
    const empty = document.createElement("div");
    empty.className = "kb-empty";
    empty.textContent = knowledgeBase.length
      ? "No matching questions found."
      : "No learned questions yet. Answers you enter for unknown questions will appear here.";
    kbListEl.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const row = document.createElement("div");
    row.className = "kb-item";

    const body = document.createElement("div");
    body.className = "kb-item-body";

    const qEl = document.createElement("div");
    qEl.className = "kb-q";
    qEl.textContent = item.question;

    const aEl = document.createElement("div");
    aEl.className = "kb-a";
    aEl.textContent = item.answer;

    body.appendChild(qEl);
    body.appendChild(aEl);

    const delBtn = document.createElement("button");
    delBtn.className = "kb-delete";
    delBtn.type = "button";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", async () => {
      knowledgeBase = knowledgeBase.filter((entry) => entry.id !== item.id);
      await chrome.storage.local.set({ knowledgeBase });
      renderKnowledgeBase();
    });

    row.appendChild(body);
    row.appendChild(delBtn);
    kbListEl.appendChild(row);
  }
}

async function saveProfile() {
  await chrome.storage.local.set({ profile: readForm() });
}

function isCurrentSiteEnabled() {
  if (!currentOrigin) return false;
  if (enableAllSites) {
    return !disabledOrigins.includes(currentOrigin);
  }
  return enabledOrigins.includes(currentOrigin);
}

function updateSiteControls() {
  allSitesToggle.checked = enableAllSites;
  const enabled = isCurrentSiteEnabled();
  siteToggle.disabled = !currentOrigin;
  fillPageButton.disabled = !currentOrigin || !enabled;

  if (!currentOrigin) {
    siteToggle.textContent = "Enable on this site";
    siteToggle.classList.remove("enabled");
    return;
  }

  siteToggle.textContent = enabled ? "Disable on this site" : "Enable on this site";
  siteToggle.classList.toggle("enabled", enabled);
}

async function injectContentScriptIfNeeded() {
  if (!activeTab?.id || !currentOrigin) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: activeTab.id, allFrames: true },
      files: ["content.js"]
    });
  } catch {
    // Some restricted frames or pages disallow script injection.
  }
}

function showStatus(el, text, isError = false) {
  el.textContent = text;
  el.classList.toggle("error", isError);
  window.setTimeout(() => {
    if (el.textContent === text) {
      el.textContent = "";
      el.classList.remove("error");
    }
  }, 3500);
}

async function initialize() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;
  try {
    const parsed = new URL(tab?.url || "");
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      currentOrigin = parsed.origin;
      currentHostname = parsed.hostname;
    }
  } catch {
    currentOrigin = null;
    currentHostname = null;
  }

  const stored = await chrome.storage.local.get([
    "profile",
    "enabledOrigins",
    "disabledOrigins",
    "enableAllSites",
    "knowledgeBase",
    "groqConfig",
    "resumeText",
    "resumeMeta"
  ]);
  populateForm(stored.profile);
  populateGroqForm(stored.groqConfig);
  resumeTextEl.value = typeof stored.resumeText === "string" ? stored.resumeText : "";
  updateResumeMeta(stored.resumeMeta, resumeTextEl.value);

  enabledOrigins = Array.isArray(stored.enabledOrigins) ? stored.enabledOrigins : [];
  disabledOrigins = Array.isArray(stored.disabledOrigins) ? stored.disabledOrigins : [];
  enableAllSites = stored.enableAllSites !== false;
  knowledgeBase = Array.isArray(stored.knowledgeBase) ? stored.knowledgeBase : [];
  renderKnowledgeBase();

  if (currentOrigin) {
    const active = isCurrentSiteEnabled();
    siteStatus.textContent = active
      ? `Active on ${currentHostname} (click any empty field to fill).`
      : `Paused on ${currentHostname}.`;
  } else {
    siteStatus.textContent = "Open a regular HTTP/HTTPS website to use autofill.";
  }

  updateSiteControls();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  await saveProfile();
  showStatus(saveStatus, "Profile saved in this browser.");
});

resumeForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = resumeTextEl.value.trim();
  const meta = { fileName: null, format: "TEXT", updatedAt: Date.now() };
  await chrome.storage.local.set({ resumeText: text, resumeMeta: meta });
  updateResumeMeta(meta, text);
  showStatus(resumeStatus, "Original resume text saved.");
});

resumeFileEl.addEventListener("change", async () => {
  const file = resumeFileEl.files?.[0];
  if (!file) return;

  showStatus(resumeStatus, `Parsing ${file.name}…`);
  try {
    const parsed = await globalThis.ResumeParser.parseResumeFile(file);
    resumeTextEl.value = parsed.text;
    const meta = {
      fileName: parsed.fileName,
      format: parsed.format,
      updatedAt: Date.now()
    };
    await chrome.storage.local.set({ resumeText: parsed.text, resumeMeta: meta });
    updateResumeMeta(meta, parsed.text);

    const filledCount = await applyExtractedProfileFromText(parsed.text);
    const suffix = filledCount ? ` Filled ${filledCount} empty profile field(s).` : "";
    showStatus(resumeStatus, `Parsed ${parsed.fileName} (${parsed.format}).${suffix}`);
  } catch (error) {
    showStatus(resumeStatus, error.message || "Failed to parse resume file.", true);
  } finally {
    resumeFileEl.value = "";
  }
});

extractProfileBtn.addEventListener("click", async () => {
  const text = resumeTextEl.value.trim();
  if (!text) {
    showStatus(resumeStatus, "Upload or paste a resume first.", true);
    return;
  }
  const filledCount = await applyExtractedProfileFromText(text);
  showStatus(
    resumeStatus,
    filledCount
      ? `Populated ${filledCount} empty profile field(s) from resume.`
      : "All matching profile fields are already filled."
  );
});

kbForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const question = (kbForm.elements.kbQuestion.value || "").trim();
  const answer = (kbForm.elements.kbAnswer.value || "").trim();
  if (!question || !answer) return;

  try {
    const response = await chrome.runtime.sendMessage({
      type: "saveKnowledge",
      payload: { question, answer, source: "user" }
    });
    if (Array.isArray(response?.knowledgeBase)) {
      knowledgeBase = response.knowledgeBase;
      renderKnowledgeBase();
    }
    kbForm.reset();
  } catch (error) {
    showStatus(saveStatus, `Unable to save Q&A: ${error.message}`, true);
  }
});

kbSearchEl.addEventListener("input", renderKnowledgeBase);

groqForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  await chrome.storage.local.set({ groqConfig: readGroqForm() });
  showStatus(groqStatus, "Groq AI settings saved.");
});

testGroqButton.addEventListener("click", async () => {
  await chrome.storage.local.set({ groqConfig: readGroqForm() });
  showStatus(groqStatus, "Testing Groq connection…");
  try {
    const result = await chrome.runtime.sendMessage({ type: "testGroq" });
    if (result?.ok) {
      showStatus(groqStatus, `Connected to ${result.model}.`);
    } else {
      showStatus(groqStatus, `Connection failed: ${result?.error || "Unknown error"}`, true);
    }
  } catch (error) {
    showStatus(groqStatus, `Connection failed: ${error.message}`, true);
  }
});

clearDataBtn.addEventListener("click", async () => {
  if (!clearArmed) {
    clearArmed = true;
    clearDataBtn.textContent = "Click again to confirm clear";
    window.setTimeout(() => {
      clearArmed = false;
      clearDataBtn.textContent = "Clear all saved data";
    }, 3000);
    return;
  }

  clearArmed = false;
  clearDataBtn.textContent = "Clear all saved data";
  await chrome.runtime.sendMessage({ type: "otpDisconnect" }).catch(() => {});
  await chrome.storage.local.clear();
  knowledgeBase = [];
  enabledOrigins = [];
  disabledOrigins = [];
  enableAllSites = true;
  form.reset();
  populateForm({});
  populateGroqForm({});
  resumeTextEl.value = "";
  updateResumeMeta(null, "");
  renderKnowledgeBase();
  updateSiteControls();
  showStatus(groqStatus, "All local extension data cleared.");
});

allSitesToggle.addEventListener("change", async () => {
  enableAllSites = allSitesToggle.checked;
  await saveProfile();
  await chrome.storage.local.set({ enableAllSites });

  if (isCurrentSiteEnabled()) {
    await injectContentScriptIfNeeded();
  }

  updateSiteControls();
  if (currentHostname) {
    siteStatus.textContent = isCurrentSiteEnabled()
      ? `Active on ${currentHostname}.`
      : `Paused on ${currentHostname}.`;
  }
});

siteToggle.addEventListener("click", async () => {
  if (!currentOrigin) return;
  const enabling = !isCurrentSiteEnabled();

  if (enableAllSites) {
    disabledOrigins = enabling
      ? disabledOrigins.filter((origin) => origin !== currentOrigin)
      : [...new Set([...disabledOrigins, currentOrigin])];
  } else {
    enabledOrigins = enabling
      ? [...new Set([...enabledOrigins, currentOrigin])]
      : enabledOrigins.filter((origin) => origin !== currentOrigin);
  }

  await saveProfile();
  await chrome.storage.local.set({ enabledOrigins, disabledOrigins });

  if (enabling) {
    await injectContentScriptIfNeeded();
  }

  updateSiteControls();
  siteStatus.textContent = enabling
    ? `Autofill enabled for ${currentHostname}. Click an empty field to fill it.`
    : `Autofill disabled for ${currentHostname}.`;
});

fillPageButton.addEventListener("click", async () => {
  if (!activeTab?.id || !isCurrentSiteEnabled()) return;
  await saveProfile();
  await injectContentScriptIfNeeded();

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: activeTab.id, allFrames: true },
      func: () =>
        typeof window.__jobApplicationAutofillFillPage === "function"
          ? window.__jobApplicationAutofillFillPage()
          : { filledCount: 0 }
    });

    const totalFilled = results.reduce(
      (sum, entry) => sum + (entry?.result?.filledCount || 0),
      0
    );
    showStatus(
      saveStatus,
      totalFilled === 1
        ? "Filled 1 matching field on this page."
        : `Filled ${totalFilled} matching fields on this page.`
    );
  } catch (error) {
    showStatus(saveStatus, `Unable to fill this page: ${error.message}`, true);
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.knowledgeBase) {
    knowledgeBase = Array.isArray(changes.knowledgeBase.newValue)
      ? changes.knowledgeBase.newValue
      : [];
    renderKnowledgeBase();
  }
});

initialize().catch((error) => {
  siteStatus.textContent = `Unable to load profile: ${error.message}`;
});
