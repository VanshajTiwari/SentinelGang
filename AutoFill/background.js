// Gmail OTP modules (separate namespaces; they register their own message handlers).
importScripts("otp/config.js", "otp/otp-engine.js", "otp/gmail-client.js", "otp/otp-session.js");

const DEFAULT_GROQ_CONFIG = {
  enabled: true,
  apiKey: "",
  model: "openai/gpt-oss-20b"
};

const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const LEGACY_GROQ_MODEL = "llama-3.1-8b-instant";

function normalizeQuestionText(text) {
  return (text || "")
    .toLowerCase()
    .replace(/[*?:()[\]{}"'`]/g, " ")
    .replace(/\brequired\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function getGroqConfig() {
  const stored = await chrome.storage.local.get(["groqConfig"]);
  const savedConfig = stored.groqConfig || {};
  return {
    ...DEFAULT_GROQ_CONFIG,
    ...savedConfig,
    model: !savedConfig.model || savedConfig.model === LEGACY_GROQ_MODEL
      ? DEFAULT_GROQ_CONFIG.model
      : savedConfig.model
  };
}

async function saveKnowledgeEntry({ question, answer, source = "user" }) {
  const cleanQuestion = (question || "").replace(/\s+/g, " ").trim();
  const cleanAnswer = (answer || "").trim();
  const normalizedQuestion = normalizeQuestionText(cleanQuestion);
  if (!cleanQuestion || !normalizedQuestion || !cleanAnswer) {
    return { saved: false };
  }

  const stored = await chrome.storage.local.get(["knowledgeBase"]);
  const list = Array.isArray(stored.knowledgeBase) ? [...stored.knowledgeBase] : [];
  const existingIndex = list.findIndex((item) => item.normalizedQuestion === normalizedQuestion);

  const entry = {
    id: existingIndex >= 0 ? list[existingIndex].id : `kb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    question: cleanQuestion,
    normalizedQuestion,
    answer: cleanAnswer,
    source,
    updatedAt: Date.now()
  };

  if (existingIndex >= 0) {
    list[existingIndex] = entry;
  } else {
    list.unshift(entry);
  }

  await chrome.storage.local.set({ knowledgeBase: list });
  return { saved: true, entry, knowledgeBase: list };
}

function parseGroqJson(content) {
  const trimmed = (content || "").trim();
  if (!trimmed) return { known: false, answer: "" };
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        return { known: false, answer: "" };
      }
    }
  }
  return { known: false, answer: "" };
}

async function askGroqQuestion(payload) {
  const config = await getGroqConfig();
  if (!config.enabled || !config.apiKey) {
    return {
      known: false,
      answer: "",
      reason: !config.enabled ? "disabled" : "no_api_key"
    };
  }

  const stored = await chrome.storage.local.get(["profile", "knowledgeBase", "resumeText"]);
  const rawProfile = stored.profile || {};
  const { password, autofillPassword, ...safeProfile } = rawProfile;
  const knowledgeBase = Array.isArray(stored.knowledgeBase) ? stored.knowledgeBase : [];
  const resumeText = typeof stored.resumeText === "string" ? stored.resumeText.trim() : "";

  const kbContext = knowledgeBase.slice(0, 60).map((item) => ({
    q: item.question,
    a: item.answer
  }));

  const systemPrompt = [
    "You are an accurate job-application autofill assistant.",
    "Given the applicant's profile, full resume, previously learned Q&A knowledge base, and a form field question, decide if the answer is reliably known.",
    "Rules:",
    "1. Answer ONLY if supported by the profile, resume, knowledge base, or straightforward formatting/unit conversion (e.g. CTC in lakhs vs full rupees, notice period days to months, picking the matching option from provided dropdown options).",
    "2. Use the resume for skills, work history, projects, GitHub URL, education, degree, university, graduation year, certifications, achievements, and concise answers to open-ended experience questions.",
    "3. If the field asks for CTC/salary in lakhs/LPA, output just the number in lakhs (e.g. '8' or '8.5'); if it does not specify lakhs/LPA, output straight rupees with zeroes (e.g. '800000').",
    "4. If options are provided, first determine the factual answer from the profile, resume, or knowledge base, then choose the single most suitable listed option. Return 'answer' exactly as that option's label, or its value if it has no label. Never return free-form text when options are available. If no option is supported by the known facts, return {\"known\": false, \"answer\": \"\"}.",
    "5. If the answer is NOT known from the profile, resume, or knowledge base (for example: visa status, relocation preference, demographic questions, company-specific questions, or missing info), MUST return {\"known\": false, \"answer\": \"\"}. Never guess or invent facts.",
    "6. Keep 'answer' concise and directly usable as the field value (for short inputs, give just the value; for textarea questions, give 2-4 crisp sentences grounded in the resume).",
    "Respond strictly as JSON: {\"known\": boolean, \"answer\": string}"
  ].join("\n");

  const userPrompt = JSON.stringify({
    profile: safeProfile,
    resume: resumeText.slice(0, 10000),
    knowledgeBase: kbContext,
    field: {
      question: payload.question,
      tag: payload.tag,
      type: payload.type,
      placeholder: payload.placeholder || "",
      options: Array.isArray(payload.options) ? payload.options.slice(0, 50) : [],
      pageTitle: payload.pageTitle || "",
      pageHost: payload.pageHost || ""
    }
  });

  try {
    const response = await fetch(GROQ_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model || DEFAULT_GROQ_CONFIG.model,
        temperature: 0.1,
        max_tokens: 320,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt }
        ]
      })
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      let detail = errorText;
      try {
        detail = JSON.parse(errorText)?.error?.message || errorText;
      } catch {
        // Keep the provider's plain-text error response.
      }
      return { known: false, answer: "", error: `HTTP ${response.status}: ${detail.slice(0, 200)}` };
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content || "";
    const parsed = parseGroqJson(content);
    const answer = typeof parsed?.answer === "string" ? parsed.answer.trim() : "";
    const known = Boolean(parsed?.known && answer && !/^(unknown|n\/a|not\s+known|unsure)$/i.test(answer));

    return { known, answer: known ? answer : "" };
  } catch (error) {
    return { known: false, answer: "", error: error.message };
  }
}

async function testGroqConnection() {
  const config = await getGroqConfig();
  if (!config.apiKey) {
    return { ok: false, error: "Groq API key is missing." };
  }
  try {
    const response = await fetch(GROQ_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model || DEFAULT_GROQ_CONFIG.model,
        temperature: 0,
        max_tokens: 16,
        messages: [{ role: "user", content: "Reply with OK." }]
      })
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      let detail = errText;
      try {
        detail = JSON.parse(errText)?.error?.message || errText;
      } catch {
        // Keep the provider's plain-text error response.
      }
      return { ok: false, error: `HTTP ${response.status}: ${detail.slice(0, 200)}` };
    }
    return { ok: true, model: config.model || DEFAULT_GROQ_CONFIG.model };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "getTabOrigin") {
    let tabOrigin = null;
    try {
      if (sender.tab?.url) {
        const parsed = new URL(sender.tab.url);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          tabOrigin = parsed.origin;
        }
      }
    } catch {
      tabOrigin = null;
    }
    sendResponse({ tabOrigin });
    return false;
  }

  if (message?.type === "askGroq") {
    askGroqQuestion(message.payload || {})
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ known: false, answer: "", error: error.message }));
    return true;
  }

  if (message?.type === "saveKnowledge") {
    saveKnowledgeEntry(message.payload || {})
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ saved: false, error: error.message }));
    return true;
  }

  if (message?.type === "testGroq") {
    testGroqConnection()
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
});
