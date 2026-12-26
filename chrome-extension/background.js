const CLOUD_PROXY_URL = "https://ai-model-router-api.kethakachalkshna.workers.dev";
const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
const CLASSIFIER_MODELS = ["qwen/qwen3.8-27b", "llama-3.1-8b-instant"];

const ROUTER_SYSTEM_PROMPT = `You are an AI model router classifying user prompts (in English, Sinhala, or Singlish).
Decide the required reasoning complexity WITHOUT relying on exact keywords. Understand the true intent, and use "Previous chat context" ONLY when the current prompt is an ambiguous follow-up referring back to it.

Important Rules:
- Do NOT default to HIGH just because "Previous chat context" contains code or technical terms.
- Asking about the difference between two options, which setting/button to choose, or what something means (e.g., "mee deke wenasa mokakda", "mokakda denna oni", "which one should I pick") is MEDIUM (or SIMPLE if trivial), NOT HIGH — even inside a coding chat.
- If the user attached an image/screenshot and asks a simple choice, explanation, or comparison question about it, classify as MEDIUM unless they explicitly ask to write code, debug a complex error, or perform deep technical analysis.

Tiers:
- "SIMPLE": Standalone greetings, casual chat (e.g., "kohomada machan", "hi", "thanks"), quick facts, simple translations, yes/no checks, or casual remarks — ALWAYS classify standalone greetings/small talk as SIMPLE even if the previous chat context had code.
- "MEDIUM": Everyday explanations, summaries, emails, option/feature comparisons, choosing between UI/installer settings, study notes, step-by-step guides, moderately structured writing, or general questions about an attached screenshot.
- "HIGH": ANY explicit request for code generation, full/partial script writing, file editing, refactoring, debugging, error/bug fixing, math proofs, system design, architecture, complex algorithms, deep analytical reasoning, OR short action follow-ups explicitly asking to produce/modify code or technical work (e.g., "ow ehem dennko", "full code eka denna", "yes do that", "fix it") when the previous chat context involves coding, debugging, or complex technical work.

Return ONLY a single JSON object (no markdown, no explanation):
{"tier": "SIMPLE" | "MEDIUM" | "HIGH", "language": "english" | "sinhala" | "singlish" | "si-en-mixed", "reason": "short 4-8 word reason"}`;

const MAP_MODELS_SYSTEM_PROMPT = `You are an AI model and sub-model tier mapper.
You receive:
1. "Available models" scraped from a web UI (Gemini or ChatGPT), including any sub-models discovered inside nested folders.
2. Optional "Sub-options" (such as Thinking level or Reasoning effort menus and their exact option names).

Map them into 3 tiers:
- "SIMPLE": Fastest, lightest, everyday model + lowest/fastest sub-option (if sub-options exist).
- "MEDIUM": Balanced, standard, or auto model + balanced/medium sub-option (if sub-options exist).
- "HIGH": Most capable, pro, thinking, or deep-reasoning model + highest/deepest sub-option (if sub-options exist).

Strict Rules:
1. You MUST use the EXACT model name strings from the provided models list. Never invent or alter names.
2. If sub-options are provided, pick the EXACT "sub_group" and "sub_option" names from the provided sub-options list (or null if none exist).
3. If fewer than 3 models exist, reuse the best available model across tiers and differentiate via sub_option when possible.

Return ONLY a single JSON object (no markdown, no explanation):
{
  "SIMPLE": {"model": "<exact model name>", "sub_group": "<exact group or null>", "sub_option": "<exact option or null>", "reason": "<short reason>"},
  "MEDIUM": {"model": "<exact model name>", "sub_group": "<exact group or null>", "sub_option": "<exact option or null>", "reason": "<short reason>"},
  "HIGH": {"model": "<exact model name>", "sub_group": "<exact group or null>", "sub_option": "<exact option or null>", "reason": "<short reason>"}
}`;

let syncTabId = null;
let syncTimeout = null;
let lastAutoSyncAt = 0;

function cleanupSyncTab() {
  if (syncTimeout) {
    clearTimeout(syncTimeout);
    syncTimeout = null;
  }
  if (syncTabId !== null) {
    const idToClose = syncTabId;
    syncTabId = null;
    chrome.tabs.remove(idToClose, () => {
      void chrome.runtime.lastError;
    });
  }
}

function buildUsageSyncUrl(tabUrl, savedUrl) {
  try {
    const source = tabUrl || savedUrl || "https://gemini.google.com/usage";
    const parsed = new URL(source);
    const uMatch = parsed.pathname.match(/^\/u\/\d+/);
    const prefix = uMatch ? uMatch[0] : "";
    return `https://gemini.google.com${prefix}/usage?hl=en`;
  } catch (_) {
    return "https://gemini.google.com/usage?hl=en";
  }
}

function triggerBackgroundUsageSync(tabUrl, force = false) {
  const now = Date.now();
  if (!force && now - lastAutoSyncAt < 60 * 1000) return;
  if (syncTabId !== null) return;

  chrome.storage.local.get(["realGeminiUsage"], (res) => {
    const u = res?.realGeminiUsage;
    const isFresh =
      u &&
      typeof u.currentPct === "number" &&
      now - (u.updatedAt || 0) < 15 * 60 * 1000;

    if (!force && isFresh) return;

    lastAutoSyncAt = now;
    const targetUrl = buildUsageSyncUrl(tabUrl, u?.usageUrl);
    cleanupSyncTab();

    chrome.tabs.create({ url: targetUrl, active: false }, (tab) => {
      if (chrome.runtime.lastError || !tab?.id) return;
      syncTabId = tab.id;
      syncTimeout = setTimeout(() => {
        cleanupSyncTab();
      }, 25000);
    });
  });
}

function getCustomApiKey() {
  return new Promise((resolve) => {
    chrome.storage.local.get(["groqApiKey"], (res) => {
      resolve((res?.groqApiKey || "").trim());
    });
  });
}

function extractJson(text) {
  const cleaned = String(text || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {}
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (match) return JSON.parse(match[0]);
  throw new Error("Bad JSON output");
}

async function callGroqDirect(apiKey, systemPrompt, userContent, maxTokens = 512) {
  let lastErr = null;
  for (const model of CLASSIFIER_MODELS) {
    try {
      const resp = await fetch(GROQ_API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model,
          temperature: 0.0,
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userContent }
          ]
        })
      });

      if (!resp.ok) {
        const err = new Error(`HTTP ${resp.status}`);
        err.status = resp.status;
        throw err;
      }

      const data = await resp.json();
      const raw = data?.choices?.[0]?.message?.content || "";
      return extractJson(raw);
    } catch (err) {
      lastErr = err;
      if (err?.status === 401 || err?.status === 403 || err?.status === 429) {
        throw err;
      }
    }
  }
  throw lastErr || new Error("Groq error");
}

async function callCloudProxy(payload) {
  const resp = await fetch(CLOUD_PROXY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });

  const data = await resp.json().catch(() => null);
  if (!resp.ok || !data?.ok) {
    throw new Error(data?.error || `Cloud HTTP ${resp.status}`);
  }
  return data;
}

function attachParentMenus(mapping, models) {
  if (!mapping || !Array.isArray(models)) return mapping;
  const parentLookup = new Map();
  for (const m of models) {
    if (m?.name) {
      parentLookup.set(m.name.trim().toLowerCase(), m.parent_menu || null);
    }
  }
  for (const tier of ["SIMPLE", "MEDIUM", "HIGH"]) {
    if (mapping[tier]?.model) {
      const key = String(mapping[tier].model).trim().toLowerCase();
      mapping[tier].parent_menu = parentLookup.get(key) || null;
    }
  }
  return mapping;
}

async function handleClassifyIntent(msg) {
  const prompt = String(msg.prompt || "").trim();
  const context = String(msg.context || "").trim();
  const hasAttachment = Boolean(msg.hasAttachment);

  if (!prompt) {
    return { ok: true, tier: "IDLE", language: "none", reason: "Empty prompt", source: "llm" };
  }

  const customKey = await getCustomApiKey();

  try {
    if (customKey) {
      const attachmentNote = hasAttachment
        ? "Attachment: User attached an image/screenshot or file to this prompt (not visible to you).\n\n"
        : "";
      const userPayload = context
        ? `${attachmentNote}Previous chat context (most recent turn):\n${context}\n\nCurrent user prompt:\n${prompt}`
        : `${attachmentNote}Current user prompt:\n${prompt}`;

      const parsed = await callGroqDirect(customKey, ROUTER_SYSTEM_PROMPT, userPayload, 300);
      let tier = String(parsed?.tier || "MEDIUM").toUpperCase();
      if (!["SIMPLE", "MEDIUM", "HIGH"].includes(tier)) tier = "MEDIUM";

      return {
        ok: true,
        tier,
        language: parsed?.language || "unknown",
        reason: parsed?.reason || "AI intent classified",
        source: "llm"
      };
    }

    return await callCloudProxy({
      action: "classify",
      prompt,
      context,
      hasAttachment
    });
  } catch (err) {
    return { ok: false, error: err?.message || "AI unavailable" };
  }
}

async function handleMapModels(msg) {
  const platform = msg.platform || "gemini";
  const models = Array.isArray(msg.models) ? msg.models : [];
  const subOptions = Array.isArray(msg.sub_options) ? msg.sub_options : [];

  if (models.length === 0) {
    return { ok: false, error: "No models provided" };
  }

  const modelsText = models
    .map((m, i) => `${i + 1}. ${m.name}${m.desc ? ` (${m.desc})` : ""}${m.parent_menu ? ` [in: ${m.parent_menu}]` : ""}`)
    .join("\n");

  const subText =
    subOptions.length > 0
      ? "\n\nSub-options:\n" +
        subOptions
          .map((g) => `- Group "${g.group}": ${(g.options || []).map((o) => o.name).join(", ")}`)
          .join("\n")
      : "";

  const userContent = `Platform: ${platform}\n\nAvailable models:\n${modelsText}${subText}`;
  const customKey = await getCustomApiKey();

  try {
    let mapping;
    if (customKey) {
      mapping = await callGroqDirect(customKey, MAP_MODELS_SYSTEM_PROMPT, userContent, 600);
    } else {
      const cloudRes = await callCloudProxy({
        action: "map",
        userContent
      });
      mapping = cloudRes.mapping;
    }

    mapping = attachParentMenus(mapping, models);
    return { ok: true, mapping, source: "llm" };
  } catch (err) {
    return { ok: false, error: err?.message || "Mapping failed" };
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.storage.local.get(["autoSwitch", "hudVisible"], (res) => {
      const defaults = {};
      if (typeof res.autoSwitch === "undefined") defaults.autoSwitch = true;
      if (typeof res.hudVisible === "undefined") defaults.hudVisible = true;
      if (Object.keys(defaults).length > 0) {
        chrome.storage.local.set(defaults);
      }
    });
  }
});

// Gemini chat tab එක load වෙද්දී usage data නැත්නම්/පරණ නම් background එකෙන් auto-sync කරනවා
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (
    changeInfo.status === "complete" &&
    tab?.url &&
    tab.url.startsWith("https://gemini.google.com/") &&
    !tab.url.includes("/usage")
  ) {
    triggerBackgroundUsageSync(tab.url, false);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.action === "classifyIntent") {
    handleClassifyIntent(msg).then(sendResponse);
    return true;
  }

  if (msg?.action === "mapModels") {
    handleMapModels(msg).then(sendResponse);
    return true;
  }

  if (msg?.action === "maybeSyncGeminiUsage") {
    triggerBackgroundUsageSync(sender?.tab?.url, false);
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.action === "syncGeminiUsage") {
    const targetUrl = buildUsageSyncUrl(sender?.tab?.url, msg.url);
    cleanupSyncTab();

    chrome.tabs.create({ url: targetUrl, active: false }, (tab) => {
      if (chrome.runtime.lastError || !tab?.id) {
        sendResponse({ ok: false });
        return;
      }
      syncTabId = tab.id;
      syncTimeout = setTimeout(() => {
        cleanupSyncTab();
      }, 25000);
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg?.action === "geminiUsageScraped") {
    if (sender?.tab?.id && sender.tab.id === syncTabId) {
      cleanupSyncTab();
    }
    sendResponse({ ok: true });
    return false;
  }
});