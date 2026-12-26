(() => {
  const HOST = window.location.hostname;
  const PLATFORM = HOST.includes("gemini") ? "Gemini" : "ChatGPT";
  const STORAGE_KEY = `routerDynamicV4_${PLATFORM}`;
  const CACHE_TTL_MS = 12 * 60 * 60 * 1000;

  let autoSwitchEnabled = false;
  let hudVisible = true;
  let hudMinimized = false;
  let lastTier = "IDLE";
  let isSwitching = false;
  let isScanning = false;
  let bypassUntil = 0;
  let lastInputEl = null;
  let uiTimer = null;
  let lastPromptLogged = "";
  let lastPromptLoggedAt = 0;
  let lastUrl = window.location.href;
  let lastAppliedSubKey = "";
  let lastScrapeSignature = "";

  let dynamicState = {
    mapping: null,
    models: [],
    subOptions: [],
    source: "default",
    updatedAt: 0
  };

  let realGeminiUsage = null;
  let todayPromptCount = 0;

  function sendRuntimeMessage(payload) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: "Reload tab" });
            return;
          }
          resolve(resp || null);
        });
      } catch (_) {
        resolve({ ok: false, error: "Reload tab" });
      }
    });
  }

  function getTodayKey() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function getDefaultGeminiUsageUrl() {
    const match = window.location.pathname.match(/^\/u\/(\d+)\//);
    if (match) {
      return `https://gemini.google.com/u/${match[1]}/usage`;
    }
    return "https://gemini.google.com/usage";
  }

  function isDedicatedUsageUrl(url) {
    if (!url || !url.startsWith("https://gemini.google.com/")) return false;
    return /\/usage(\/|\?|$)/i.test(url) || /limit|setting|subscription|plan/i.test(url);
  }

  function applyUsageBarColor(fillEl, pctEl, pct) {
    fillEl.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    fillEl.classList.remove("usage-green", "usage-amber", "usage-red");

    let colorHex = "#34d399";
    if (pct >= 85) {
      fillEl.classList.add("usage-red");
      colorHex = "#f87171";
    } else if (pct >= 60) {
      fillEl.classList.add("usage-amber");
      colorHex = "#fbbf24";
    } else {
      fillEl.classList.add("usage-green");
    }

    if (pctEl) pctEl.style.color = colorHex;
  }

  function renderRealUsageBar() {
    const wrap = document.getElementById("router-usage-wrap");
    if (!wrap) return;

    if (PLATFORM !== "Gemini") {
      wrap.innerHTML = `
        <div class="router-usage-row" style="margin-bottom:0;">
          <span>Today: ${todayPromptCount} prompts</span>
          <span style="color:#6b7280;">ChatGPT</span>
        </div>
      `;
      return;
    }

    if (realGeminiUsage?.unsupported) {
      wrap.innerHTML = `
        <div class="router-usage-row" style="margin-bottom:0;">
          <span>Today: ${todayPromptCount} prompts</span>
          <span class="router-usage-right">
            <span style="color:#6b7280;">Free</span>
            <button id="router-usage-sync-btn" type="button" title="Retry syncing Gemini usage">↻</button>
          </span>
        </div>
      `;
      bindUsageSyncButton();
      return;
    }

    if (!realGeminiUsage || typeof realGeminiUsage.currentPct !== "number") {
      wrap.innerHTML = `
        <div class="router-usage-row" style="margin-bottom:0;">
          <span>Syncing usage...</span>
          <button id="router-usage-sync-btn" type="button" title="Sync Gemini usage now">↻</button>
        </div>
      `;
      bindUsageSyncButton();
      return;
    }

    const currPct = realGeminiUsage.currentPct;
    const currResetShort = (realGeminiUsage.currentReset || "").replace(/^Resets\s+/i, "");
    const hasWeekly = typeof realGeminiUsage.weeklyPct === "number";
    const weekPct = hasWeekly ? realGeminiUsage.weeklyPct : 0;
    const weekReset = realGeminiUsage.weeklyReset || "";
    const ageMins = Math.max(0, Math.floor((Date.now() - (realGeminiUsage.updatedAt || Date.now())) / 60000));
    const ageLabel = ageMins === 0 ? "just now" : `${ageMins}m ago`;

    wrap.title = `Current: ${currPct}% (${realGeminiUsage.currentReset || "active"})${
      hasWeekly ? `\nWeekly: ${weekPct}% (${weekReset})` : ""
    }\nSynced: ${ageLabel}`;

    wrap.innerHTML = `
      <div class="router-usage-row">
        <span>Usage${currResetShort ? ` · ${currResetShort}` : ""}</span>
        <span class="router-usage-right">
          <b id="router-curr-pct">${currPct}%</b>
          <button id="router-usage-sync-btn" type="button" title="Sync real Gemini usage">↻</button>
        </span>
      </div>
      <div class="router-usage-track">
        <div id="router-curr-fill" class="router-usage-fill"></div>
      </div>
      ${
        hasWeekly
          ? `
        <div class="router-usage-row" style="margin-top:4px; margin-bottom:2px;">
          <span>Weekly${weekReset ? ` · ${weekReset.replace(/^Resets\s+/i, "")}` : ""}</span>
          <b id="router-week-pct">${weekPct}%</b>
        </div>
        <div class="router-usage-track weekly-track">
          <div id="router-week-fill" class="router-usage-fill"></div>
        </div>
      `
          : ""
      }
    `;

    applyUsageBarColor(
      document.getElementById("router-curr-fill"),
      document.getElementById("router-curr-pct"),
      currPct
    );
    if (hasWeekly) {
      applyUsageBarColor(
        document.getElementById("router-week-fill"),
        document.getElementById("router-week-pct"),
        weekPct
      );
    }

    bindUsageSyncButton();
  }

  function requestBackgroundUsageSync(manual = false) {
    if (PLATFORM !== "Gemini") return;
    const targetUrl = getDefaultGeminiUsageUrl();

    chrome.storage?.local?.set({ lastUsageSyncAttemptAt: Date.now() });
    if (manual) setStatus("Syncing real Gemini usage...");

    chrome.runtime?.sendMessage(
      { action: "syncGeminiUsage", url: targetUrl },
      (resp) => {
        void chrome.runtime.lastError;
        if (manual && resp && !resp.ok) {
          setStatus("Could not sync usage");
        }
      }
    );
  }

  function maybeAutoSyncGeminiUsage() {
    if (PLATFORM !== "Gemini" || isDedicatedUsageUrl(window.location.href)) return;
    if (!chrome?.storage?.local) return;

    chrome.storage.local.get(["realGeminiUsage", "lastUsageSyncAttemptAt"], (res) => {
      const now = Date.now();
      const lastAttempt = Number(res.lastUsageSyncAttemptAt) || 0;
      const usage = res.realGeminiUsage;

      if (now - lastAttempt < 2 * 60 * 1000) return;

      if (usage?.unsupported && now - (usage.updatedAt || 0) < 6 * 60 * 60 * 1000) {
        return;
      }

      const isStale =
        !usage ||
        typeof usage.currentPct !== "number" ||
        now - (usage.updatedAt || 0) > 15 * 60 * 1000;

      if (isStale) {
        requestBackgroundUsageSync(false);
      }
    });
  }

  function bindUsageSyncButton() {
    const btn = document.getElementById("router-usage-sync-btn");
    if (!btn) return;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const scrapedNow = scrapeAndSaveGeminiUsage();
      if (scrapedNow) {
        setStatus("Real usage synced ✓");
      } else {
        requestBackgroundUsageSync(true);
      }
    });
  }

  function getPageTextWithoutHUD() {
    let text = "";
    if (!document.body) return text;
    for (const child of document.body.children) {
      if (child.id === "ai-router-hud") continue;
      text += (child.innerText || "") + "\n";
    }
    return text;
  }

  function parseGeminiUsageFromText(pageText) {
    if (!/Current\s+usage/i.test(pageText) || !/\d{1,3}%\s*used/i.test(pageText)) {
      return null;
    }

    const currIdx = pageText.search(/Current\s+usage/i);
    if (currIdx === -1) return null;

    const weekIdx = pageText.search(/Weekly\s+limit/i);
    const currEnd = weekIdx > currIdx ? weekIdx : currIdx + 280;
    const currSection = pageText.slice(currIdx, currEnd);

    const currPctMatch = currSection.match(/(\d{1,3})%\s*used/i);
    if (!currPctMatch) return null;

    const currResetMatch = currSection.match(/(Resets\s+[^\n\r]{3,45})/i);
    const currReset = currResetMatch
      ? currResetMatch[1].replace(/\d{1,3}%\s*used.*$/i, "").trim()
      : "";

    let weeklyPct = null;
    let weeklyReset = "";
    if (weekIdx !== -1) {
      const weekSection = pageText.slice(weekIdx, weekIdx + 280);
      const weekPctMatch = weekSection.match(/(\d{1,3})%\s*used/i);
      const weekResetMatch = weekSection.match(/(Resets\s+[^\n\r]{3,45})/i);
      if (weekPctMatch) {
        weeklyPct = Math.min(100, Math.max(0, parseInt(weekPctMatch[1], 10)));
      }
      if (weekResetMatch) {
        weeklyReset = weekResetMatch[1].replace(/\d{1,3}%\s*used.*$/i, "").trim();
      }
    }

    return {
      currentPct: Math.min(100, Math.max(0, parseInt(currPctMatch[1], 10))),
      currentReset: currReset,
      weeklyPct,
      weeklyReset,
      usageUrl: window.location.href,
      unsupported: false,
      updatedAt: Date.now()
    };
  }

  function scrapeAndSaveGeminiUsage() {
    if (PLATFORM !== "Gemini") return false;
    const parsed = parseGeminiUsageFromText(getPageTextWithoutHUD());
    if (!parsed) return false;

    const sig = `${parsed.currentPct}|${parsed.currentReset}|${parsed.weeklyPct}|${parsed.weeklyReset}|${parsed.usageUrl}`;
    realGeminiUsage = parsed;
    renderRealUsageBar();

    if (sig !== lastScrapeSignature) {
      lastScrapeSignature = sig;
      chrome.storage?.local?.set({ realGeminiUsage: parsed });
    }

    chrome.runtime?.sendMessage({ action: "geminiUsageScraped", data: parsed }, () => {
      void chrome.runtime.lastError;
    });
    return true;
  }

  function startGeminiUsageWatcher() {
    if (PLATFORM !== "Gemini") return;
    const onUsagePage = isDedicatedUsageUrl(window.location.href);
    const startedAt = Date.now();

    const poll = setInterval(() => {
      if (scrapeAndSaveGeminiUsage()) {
        clearInterval(poll);
        return;
      }
      if (Date.now() - startedAt >= 20000) {
        clearInterval(poll);
        if (onUsagePage) {
          chrome.storage?.local?.get(["realGeminiUsage"], (res) => {
            const prev = res?.realGeminiUsage;
            if (prev && typeof prev.currentPct === "number") {
              chrome.runtime?.sendMessage({ action: "geminiUsageScraped", data: prev }, () => {
                void chrome.runtime.lastError;
              });
              return;
            }
            const fallbackData = {
              unsupported: true,
              usageUrl: window.location.href,
              updatedAt: Date.now()
            };
            realGeminiUsage = fallbackData;
            chrome.storage?.local?.set({ realGeminiUsage: fallbackData });
            chrome.runtime?.sendMessage({ action: "geminiUsageScraped", data: fallbackData }, () => {
              void chrome.runtime.lastError;
            });
          });
        }
      }
    }, 600);

    let obsTimer = null;
    const observer = new MutationObserver(() => {
      clearTimeout(obsTimer);
      obsTimer = setTimeout(() => {
        scrapeAndSaveGeminiUsage();
      }, 450);
    });

    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
  }

  function applyHudVisibility() {
    const hud = document.getElementById("ai-router-hud");
    if (!hud) return;
    hud.classList.toggle("hud-hidden", !hudVisible);
    hud.classList.toggle("hud-minimized", hudMinimized);
  }

  if (chrome?.storage?.local) {
    chrome.storage.local.get(
      ["autoSwitch", "hudVisible", "hudMinimized", "realGeminiUsage", "dailyCounts", STORAGE_KEY],
      (res) => {
        autoSwitchEnabled = Boolean(res.autoSwitch);
        if (typeof res.hudVisible === "boolean") hudVisible = res.hudVisible;
        if (typeof res.hudMinimized === "boolean") hudMinimized = res.hudMinimized;

        const cb = document.getElementById("router-auto-cb");
        if (cb) cb.checked = autoSwitchEnabled;

        if (res[STORAGE_KEY]?.mapping) {
          dynamicState = res[STORAGE_KEY];
        }
        if (res.realGeminiUsage) {
          realGeminiUsage = res.realGeminiUsage;
        }
        if (res.dailyCounts?.date === getTodayKey()) {
          todayPromptCount = Number(res.dailyCounts[PLATFORM]) || 0;
        }

        applyHudVisibility();
        renderRealUsageBar();
      }
    );

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.autoSwitch) {
        autoSwitchEnabled = Boolean(changes.autoSwitch.newValue);
        const cb = document.getElementById("router-auto-cb");
        if (cb) cb.checked = autoSwitchEnabled;
        setStatus(autoSwitchEnabled ? "Auto-Switch ON (AI intent on Send)" : "Suggest-Only mode");
      }
      if (changes.hudVisible) {
        hudVisible = changes.hudVisible.newValue !== false;
        applyHudVisibility();
      }
      if (changes.hudMinimized) {
        hudMinimized = Boolean(changes.hudMinimized.newValue);
        applyHudVisibility();
      }
      if (changes.realGeminiUsage) {
        realGeminiUsage = changes.realGeminiUsage.newValue || null;
        renderRealUsageBar();
        if (PLATFORM === "Gemini" && typeof realGeminiUsage?.currentPct === "number") {
          setStatus(`Usage synced: ${realGeminiUsage.currentPct}% ✓`);
        }
      }
      if (changes.dailyCounts) {
        const dc = changes.dailyCounts.newValue;
        todayPromptCount = dc?.date === getTodayKey() ? Number(dc[PLATFORM]) || 0 : 0;
        if (PLATFORM !== "Gemini" || realGeminiUsage?.unsupported) renderRealUsageBar();
      }
    });
  }

  chrome.runtime?.onMessage?.addListener((msg) => {
    if (msg?.action === "setHudVisible") {
      hudVisible = Boolean(msg.visible);
      if (hudVisible) hudMinimized = false;
      applyHudVisibility();
    } else if (msg?.action === "triggerRescan") {
      lastAppliedSubKey = "";
      discoverAndMapModels(true);
    } else if (msg?.action === "triggerUsageSync") {
      if (!scrapeAndSaveGeminiUsage()) {
        requestBackgroundUsageSync(true);
      }
    }
  });

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function normalize(str) {
    return (str || "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  function isElementVisible(el, ignoreOpacity = false) {
    if (!el || !document.contains(el)) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    if (!ignoreOpacity && parseFloat(style.opacity || "1") < 0.05) return false;
    return true;
  }

  function getCleanButtonText(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    clone.querySelectorAll("mat-icon, svg, [fonticon], .mat-icon, .google-symbols").forEach((n) => n.remove());
    return normalize(clone.textContent || "")
      .replace(/\b(keyboard_arrow_down|expand_more|arrow_drop_down|chevron_right|settings)\b/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isInsideSidebar(el) {
    if (!el || !el.closest) return false;
    return Boolean(el.closest("nav, aside, [role='navigation'], mat-sidenav, side-navigation-content"));
  }

  function checkRouteChange() {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      lastAppliedSubKey = "";
      if (PLATFORM === "Gemini") {
        setTimeout(() => scrapeAndSaveGeminiUsage(), 700);
      }
    }
  }

  function extractRecentContext() {
    let nodes = [];
    if (PLATFORM === "Gemini") {
      nodes = Array.from(
        document.querySelectorAll("model-response, .model-response-text, message-content")
      ).filter((el) => !el.closest("#ai-router-hud"));
    } else {
      nodes = Array.from(
        document.querySelectorAll(
          "[data-message-author-role='assistant'], [data-message-author-role='user']"
        )
      ).filter((el) => !el.closest("#ai-router-hud"));
    }

    if (nodes.length === 0) return "";

    const lastNode = nodes[nodes.length - 1];
    const hasCode = Boolean(lastNode.querySelector("pre, code"));
    const rawText = (lastNode.innerText || "").replace(/\s+/g, " ").trim();
    if (!rawText) return "";

    let snippet = rawText;
    if (rawText.length > 500) {
      snippet = `${rawText.slice(0, 220)} ... ${rawText.slice(-260)}`;
    }

    return hasCode ? `[Contains code blocks] ${snippet}` : snippet;
  }

  function hasAttachedMedia() {
    const composer =
      getPromptComposerContainer() ||
      document.querySelector(
        "input-area-v2, .input-area-container, form, [data-testid='composer-background']"
      );
    if (!composer) return false;
    return Boolean(
      composer.querySelector(
        "img[src^='blob:'], img[src^='data:'], uploader-file-preview, [data-testid*='attachment' i], [data-test-id*='file-preview' i], .file-preview, button[aria-label*='Remove file' i], button[aria-label*='Remove image' i]"
      )
    );
  }

  function getModelPickerTokens(modelObj) {
    const tokens = [];
    const add = (str) => {
      const n = normalize(str);
      if (n.length >= 2 && n.length <= 30 && !tokens.includes(n)) {
        tokens.push(n);
      }
    };
    if (modelObj?.name) add(modelObj.name);
    if (modelObj?.desc) {
      for (const part of modelObj.desc.split(" - ")) {
        add(part);
      }
    }
    return tokens;
  }

  function modelMatchesPickerText(modelObj, pickerText) {
    const normPicker = normalize(pickerText);
    if (!normPicker) return false;
    return getModelPickerTokens(modelObj).some((tok) => normPicker.includes(tok));
  }

  function injectHelperStyles() {
    if (document.getElementById("ai-router-helper-style")) return;
    const style = document.createElement("style");
    style.id = "ai-router-helper-style";
    style.textContent = `
      html.ai-router-silent-scan .cdk-overlay-pane,
      html.ai-router-silent-scan .cdk-overlay-backdrop,
      html.ai-router-silent-scan [role="menu"],
      html.ai-router-silent-scan [role="listbox"],
      html.ai-router-silent-scan [data-radix-popper-content-wrapper] {
        opacity: 0 !important;
        transition: none !important;
      }
    `;
    document.head.appendChild(style);
  }

  function createHUD() {
    injectHelperStyles();
    if (document.getElementById("ai-router-hud")) {
      applyHudVisibility();
      renderRealUsageBar();
      return;
    }

    const hud = document.createElement("div");
    hud.id = "ai-router-hud";
    hud.innerHTML = `
      <div class="router-header">
        <span class="router-title">⚡ ${PLATFORM}</span>
        <button id="router-rescan-btn" type="button" title="Re-detect main models & sub-models">↻</button>
        <span id="router-tier-badge" class="router-badge tier-IDLE">IDLE</span>
        <button id="router-min-btn" type="button" title="Minimize to pill">–</button>
      </div>
      <div class="router-meta" id="router-meta-text">
        Detecting ${PLATFORM} models & sub-models...
      </div>
      <div class="router-actions">
        <label class="router-toggle">
          <input type="checkbox" id="router-auto-cb" />
          Auto-Switch
        </label>
        <button id="router-switch-btn" type="button">Switch Model</button>
      </div>
      <div class="router-status" id="router-status-text">Initializing...</div>
      <div class="router-usage-wrap" id="router-usage-wrap"></div>
    `;
    document.body.appendChild(hud);

    const cb = document.getElementById("router-auto-cb");
    cb.checked = autoSwitchEnabled;
    cb.addEventListener("change", (e) => {
      autoSwitchEnabled = e.target.checked;
      chrome.storage?.local?.set({ autoSwitch: autoSwitchEnabled });
      setStatus(autoSwitchEnabled ? "Auto-Switch ON (AI intent on Send)" : "Suggest-Only mode");
    });

    document.getElementById("router-rescan-btn").addEventListener("click", async (e) => {
      e.stopPropagation();
      lastAppliedSubKey = "";
      await discoverAndMapModels(true);
    });

    document.getElementById("router-min-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      hudMinimized = true;
      chrome.storage?.local?.set({ hudMinimized: true });
      applyHudVisibility();
    });

    hud.addEventListener("click", () => {
      if (hudMinimized) {
        hudMinimized = false;
        chrome.storage?.local?.set({ hudMinimized: false });
        applyHudVisibility();
      }
    });

    document.getElementById("router-switch-btn").addEventListener("click", async () => {
      const activeEl = findActiveInput();
      const text = getPromptText(activeEl).trim();
      if (!text) {
        setStatus("Type a prompt first");
        return;
      }
      setStatus("Analyzing intent...");
      if (!dynamicState.mapping) await discoverAndMapModels(false);
      const result = await classifyWithAI(text);
      applyResultToHUD(result);
      attemptModelSwitch(result.tier, null);
    });

    applyHudVisibility();
    renderRealUsageBar();
  }

  function setStatus(msg) {
    const el = document.getElementById("router-status-text");
    if (el) el.textContent = msg;
  }

  function getPromptInputRoot(el) {
    if (!el || !el.closest) return null;
    if (el.id === "prompt-textarea" || el.tagName === "TEXTAREA") return el;
    return (
      el.closest(".ql-editor") ||
      el.closest("#prompt-textarea") ||
      el.closest("[role='textbox'][contenteditable='true']") ||
      el.closest("rich-textarea [contenteditable='true']")
    );
  }

  function getPromptText(target) {
    if (!target) return "";
    if (target.tagName === "TEXTAREA" || target.tagName === "INPUT") {
      return target.value || "";
    }
    if (target.isContentEditable) {
      return target.innerText || target.textContent || "";
    }
    return "";
  }

  function findActiveInput() {
    if (lastInputEl && document.contains(lastInputEl)) return lastInputEl;
    return (
      document.querySelector(".ql-editor[contenteditable='true']") ||
      document.querySelector("#prompt-textarea") ||
      document.querySelector("[role='textbox'][contenteditable='true']") ||
      document.querySelector("textarea")
    );
  }

  function getPromptComposerContainer() {
    const inputEl = findActiveInput();
    if (!inputEl) return null;

    const known = inputEl.closest("input-area-v2, input-container, .input-area-container, form");
    if (known) return known;

    let node = inputEl.parentElement;
    let best = null;
    for (let i = 0; i < 8 && node && node !== document.body; i++) {
      const r = node.getBoundingClientRect();
      if (r.height > 0 && r.height <= 320 && r.width > 200 && r.width <= window.innerWidth * 0.9) {
        best = node;
      }
      node = node.parentElement;
    }
    return best;
  }

  function findSendButton() {
    const selectors = [
      "button[data-testid='send-button']",
      "button.send-button",
      "button[aria-label*='Send' i]",
      "button[aria-label*='Submit' i]"
    ];
    for (const sel of selectors) {
      const candidates = Array.from(document.querySelectorAll(sel));
      for (const btn of candidates) {
        if (!btn.disabled && !btn.closest("#ai-router-hud") && isElementVisible(btn)) {
          return btn;
        }
      }
    }
    return null;
  }

  function getOpenMenuContainers() {
    const silent = document.documentElement.classList.contains("ai-router-silent-scan");
    const primary = Array.from(
      document.querySelectorAll(
        ".mat-mdc-menu-panel, [role='menu'], [role='listbox'], [data-radix-popper-content-wrapper]"
      )
    ).filter((node) => {
      if (node.closest("#ai-router-hud")) return false;
      if (!isElementVisible(node, silent)) return false;
      const r = node.getBoundingClientRect();
      if (r.width < 60 || r.height < 36) return false;
      return Boolean(
        node.querySelector(
          "button, [role='menuitem'], [role='menuitemradio'], [role='option'], mat-option, .mat-mdc-menu-item, [mat-menu-item]"
        )
      );
    });

    if (primary.length > 0) return primary;

    return Array.from(document.querySelectorAll(".cdk-overlay-pane")).filter((node) => {
      if (node.closest("#ai-router-hud")) return false;
      if (!isElementVisible(node, silent)) return false;
      const r = node.getBoundingClientRect();
      if (r.width < 60 || r.height < 36) return false;
      return Boolean(
        node.querySelector(
          "button, [role='menuitem'], [role='menuitemradio'], [role='option'], mat-option, .mat-mdc-menu-item, [mat-menu-item]"
        )
      );
    });
  }

  function findChatGPTThinkButton() {
    if (PLATFORM !== "ChatGPT") return null;
    const buttons = Array.from(document.querySelectorAll("button, [role='button']"));
    return (
      buttons.find((btn) => {
        if (btn.closest("#ai-router-hud") || isInsideSidebar(btn) || !isElementVisible(btn)) return false;
        const txt = getCleanButtonText(btn);
        const aria = normalize(btn.getAttribute("aria-label") || "");
        return txt === "think" || txt === "reason" || aria === "think" || aria.includes("think");
      }) || null
    );
  }

  function isThinkButtonActive(btn) {
    if (!btn) return false;
    if (btn.getAttribute("aria-pressed") === "true") return true;
    if (btn.getAttribute("data-state") === "on" || btn.getAttribute("data-state") === "checked") {
      return true;
    }
    const cls = normalize(btn.className || "");
    if (cls.includes("active") || cls.includes("selected")) return true;
    const style = window.getComputedStyle(btn);
    const color = style.color || "";
    const bg = style.backgroundColor || "";
    return (
      color.includes("rgb(7") ||
      color.includes("rgb(1") ||
      bg.includes("rgba(59, 130, 246") ||
      bg.includes("rgb(37, 99, 235")
    );
  }

  function looksLikeModelLabel(txt) {
    if (!txt || txt.length < 2 || txt.length > 35) return false;
    return (
      txt.includes("neon") ||
      txt.includes("helium") ||
      txt === "auto" ||
      txt.includes("fast") ||
      txt.includes("flash") ||
      txt.includes("pro") ||
      txt.includes("thinking") ||
      txt.includes("deeper") ||
      txt.includes("everyday") ||
      txt.includes("chatgpt") ||
      txt.includes("gpt") ||
      txt.includes("gemini")
    );
  }

  function findModelPickerButton() {
    const ignoredLabels = [
      "tools", "add", "upload", "send", "stop", "voice", "microphone", "dictate",
      "share", "new chat", "search", "canvas", "deep research", "create",
      "image", "video", "attach", "temporary", "plus", "upgrade", "sign in",
      "log in", "settings", "more", "help", "library", "customise", "customize"
    ];

    const isUsablePickerBtn = (btn) => {
      if (!btn || btn.closest("#ai-router-hud") || isInsideSidebar(btn)) return false;
      if (!isElementVisible(btn)) return false;
      const r = btn.getBoundingClientRect();
      if (r.width < 24 || r.height < 18 || r.width > 280 || r.height > 75) return false;
      const txt = getCleanButtonText(btn);
      if (!txt || txt.length < 2 || txt.length > 35) return false;
      if (ignoredLabels.some((w) => txt === w || txt.startsWith(w + " "))) return false;
      return true;
    };

    if (PLATFORM === "Gemini") {
      // 1) Check ALL matching direct Gemini selectors and pick the one that is ACTUALLY VISIBLE
      const geminiDirect = [
        "button[data-test-id='bard-mode-menu-button']",
        "bard-mode-switcher button",
        "input-area-v2 bard-mode-switcher button"
      ];
      for (const sel of geminiDirect) {
        const candidates = Array.from(document.querySelectorAll(sel));
        const visible = candidates.find(
          (el) => !el.closest("#ai-router-hud") && !isInsideSidebar(el) && isElementVisible(el)
        );
        if (visible) return visible;
      }

      // 2) Search inside the prompt composer box
      const composer = getPromptComposerContainer();
      if (composer) {
        const composerBtns = Array.from(composer.querySelectorAll("button, [role='button']")).filter(isUsablePickerBtn);

        const keywordHit = composerBtns.find((b) => looksLikeModelLabel(getCleanButtonText(b)));
        if (keywordHit) return keywordHit;

        if (dynamicState.models?.length > 0) {
          const cachedHit = composerBtns.find((b) =>
            dynamicState.models.some((m) => modelMatchesPickerText(m, getCleanButtonText(b)))
          );
          if (cachedHit) return cachedHit;
        }

        const dropdownHit = composerBtns.find((b) => {
          const hasMenu =
            b.getAttribute("aria-haspopup") === "menu" ||
            b.getAttribute("aria-haspopup") === "listbox" ||
            b.hasAttribute("aria-expanded");
          const hasIcon = Boolean(b.querySelector("mat-icon, svg, [fonticon*='arrow'], [fonticon*='expand']"));
          return hasMenu || hasIcon;
        });
        if (dropdownHit) return dropdownHit;
      }

      // 3) Fallback: anywhere visible on main page (covers narrow-screen top-left header too)
      const allBtns = Array.from(document.querySelectorAll("button, [role='button']")).filter(isUsablePickerBtn);

      const pageKeywordHit = allBtns.find((b) => looksLikeModelLabel(getCleanButtonText(b)));
      if (pageKeywordHit) return pageKeywordHit;

      if (dynamicState.models?.length > 0) {
        const pageCachedHit = allBtns.find((b) =>
          dynamicState.models.some((m) => modelMatchesPickerText(m, getCleanButtonText(b)))
        );
        if (pageCachedHit) return pageCachedHit;
      }

      return null;
    }

    // ChatGPT model switcher
    const chatgptDirect = [
      "button[data-testid='model-switcher-dropdown-button']",
      "button[data-testid*='model-switcher']"
    ];
    for (const sel of chatgptDirect) {
      const candidates = Array.from(document.querySelectorAll(sel));
      const visible = candidates.find(
        (el) => !el.closest("#ai-router-hud") && !isInsideSidebar(el) && isElementVisible(el)
      );
      if (visible) return visible;
    }

    const buttons = Array.from(document.querySelectorAll("button, [role='button']")).filter(isUsablePickerBtn);
    return (
      buttons.find((btn) => {
        const rect = btn.getBoundingClientRect();
        const txt = getCleanButtonText(btn);
        const hasMenuAttr = btn.getAttribute("aria-haspopup") === "menu" || btn.hasAttribute("aria-expanded");
        return rect.top < 110 && rect.left < window.innerWidth * 0.6 && (hasMenuAttr || looksLikeModelLabel(txt));
      }) || null
    );
  }

  function simulateClick(el) {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
    el.click();
  }

  function simulateHover(el) {
    el.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true, pointerType: "mouse" }));
    el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    el.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    el.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  }

  async function clickMenuOption(el) {
    try {
      el.scrollIntoView({ block: "nearest" });
    } catch (_) {}
    el.click();
    await wait(160);
    if (document.contains(el) && isElementVisible(el)) {
      simulateClick(el);
      await wait(160);
    }
  }

  function containerHasExpectedItem(containers, pickerBtn, expectedName) {
    const items = extractMenuItemsFromContainers(containers, pickerBtn);
    if (items.length === 0) return false;
    if (expectedName) {
      const exp = normalize(expectedName);
      if (items.some((i) => i.lowerName === exp || i.lowerName.includes(exp) || i.lowerFull.includes(exp))) {
        return true;
      }
    }
    if (dynamicState.models?.length > 0) {
      const knownNames = dynamicState.models.map((m) => normalize(m.name));
      if (items.some((i) => knownNames.some((kn) => i.lowerName === kn || i.lowerName.includes(kn)))) {
        return true;
      }
    }
    return false;
  }

  async function openModelMenu(pickerBtn, expectedName = null) {
    const initialContainers = getOpenMenuContainers();
    if (initialContainers.length > 0 && containerHasExpectedItem(initialContainers, pickerBtn, expectedName)) {
      return true;
    }

    const existingSet = new Set(initialContainers);

    const waitForNewMenu = async (maxMs = 900) => {
      const start = Date.now();
      while (Date.now() - start < maxMs) {
        const current = getOpenMenuContainers();
        const fresh = current.filter((c) => !existingSet.has(c));
        if (fresh.length > 0 && extractMenuItemsFromContainers(fresh, pickerBtn).length > 0) {
          await wait(180);
          return true;
        }
        if (current.length > 0 && containerHasExpectedItem(current, pickerBtn, expectedName)) {
          await wait(180);
          return true;
        }
        await wait(60);
      }
      return false;
    };

    try {
      pickerBtn.focus({ preventScroll: true });
    } catch (_) {}
    pickerBtn.click();
    if (await waitForNewMenu(900)) return true;

    simulateClick(pickerBtn);
    if (await waitForNewMenu(900)) return true;

    return false;
  }

  async function closeAllMenus(pickerBtn) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (getOpenMenuContainers().length === 0) break;
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
      if (document.activeElement) {
        document.activeElement.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true })
        );
      }
      const backdrop = document.querySelector(".cdk-overlay-backdrop-showing, .cdk-overlay-backdrop");
      if (backdrop) backdrop.click();
      await wait(120);
    }

    if (getOpenMenuContainers().length > 0 && pickerBtn && isElementVisible(pickerBtn)) {
      pickerBtn.click();
      await wait(120);
    }
  }

  function hasSubmenuIndicator(el, lowerName) {
    const knownSubmenuNames = [
      "thinking level", "reasoning effort", "effort", "thinking depth",
      "more models", "legacy models", "other models", "additional models", "older models"
    ];
    if (knownSubmenuNames.some((k) => lowerName === k || lowerName.includes(k))) {
      return true;
    }

    if (
      el.getAttribute("aria-haspopup") === "menu" ||
      el.getAttribute("aria-haspopup") === "listbox" ||
      el.hasAttribute("aria-expanded") ||
      el.classList.contains("mat-mdc-menu-trigger") ||
      el.classList.contains("mat-menu-trigger") ||
      (el.hasAttribute("data-radix-collection-item") && el.getAttribute("aria-haspopup"))
    ) {
      return true;
    }

    const matIcons = Array.from(el.querySelectorAll("mat-icon, [fonticon]"));
    for (const ic of matIcons) {
      const iconName = normalize((ic.getAttribute("fonticon") || "") + " " + (ic.textContent || ""));
      if (
        iconName.includes("chevron_right") ||
        iconName.includes("arrow_right") ||
        iconName.includes("navigate_next") ||
        iconName.includes("keyboard_arrow_right")
      ) {
        return true;
      }
    }

    return false;
  }

  function extractMenuItemsFromContainers(containers, pickerBtn, excludeNamesSet = null) {
    const skipExactOrPrefix = [
      "upgrade", "get plus", "get pro", "get go", "subscribe", "sign up",
      "temporary chat", "share", "settings", "help", "feedback",
      "log out", "choose your model", "switch model", "learn more",
      "gemini history", "activity", "theme", "dark theme", "light theme",
      "extensions", "public links", "saved info", "keyboard shortcuts", "usage limits"
    ];

    const ignoredTokens = new Set([
      "check", "done", "✓", "▸", "›", ">",
      "chevron_right", "arrow_right", "navigate_next",
      "keyboard_arrow_right", "expand_more", "keyboard_arrow_down"
    ]);

    const seen = new Set();
    const extracted = [];

    for (const root of containers) {
      const items = Array.from(
        root.querySelectorAll(
          "button, [role='menuitem'], [role='menuitemradio'], [role='option'], mat-option, .mat-mdc-menu-item, [mat-menu-item]"
        )
      );

      for (const el of items) {
        if (el === pickerBtn || el.closest("#ai-router-hud")) continue;
        if (el.querySelector("[role='menuitem'], [role='menuitemradio'], [role='option']")) continue;

        const r = el.getBoundingClientRect();
        if (r.width < 24 || r.height < 16 || r.height > 150) continue;

        const isDisabled =
          el.disabled ||
          el.getAttribute("aria-disabled") === "true" ||
          el.classList.contains("mat-mdc-menu-item-disabled");
        if (isDisabled) continue;

        const rawLines = (el.innerText || "")
          .split("\n")
          .map((l) => l.replace(/\s+/g, " ").trim())
          .filter(Boolean);

        if (rawLines.length === 0) continue;

        const cleanLines = rawLines.filter((l) => !ignoredTokens.has(normalize(l)));
        if (cleanLines.length === 0) continue;

        const name = cleanLines[0];
        const desc = cleanLines.slice(1).join(" - ");
        const lowerName = normalize(name);
        const lowerFull = normalize(cleanLines.join(" "));

        if (!lowerName || lowerName.length > 48 || lowerFull.length > 260) continue;
        if (skipExactOrPrefix.some((s) => lowerName === s || lowerName.startsWith(s))) continue;
        if (lowerFull.includes("upgrade to") || lowerFull.includes("unlock with")) continue;
        if (excludeNamesSet && excludeNamesSet.has(lowerName)) continue;

        if (!seen.has(lowerName)) {
          seen.add(lowerName);
          extracted.push({
            el,
            name,
            desc,
            lowerName,
            lowerFull,
            isSubmenuTrigger: hasSubmenuIndicator(el, lowerName)
          });
        }
      }
    }

    return extracted;
  }

  function isEffortOrSettingSubmenu(triggerName, childItems) {
    const trig = normalize(triggerName);
    const settingWords = ["thinking", "effort", "level", "depth", "speed", "intensity", "budget"];
    if (settingWords.some((w) => trig.includes(w))) return true;

    const levelWords = [
      "low", "medium", "high", "minimal", "light", "standard",
      "balanced", "extended", "heavy", "thorough", "max", "off"
    ];
    let matches = 0;
    for (const c of childItems) {
      if (levelWords.some((w) => c.lowerName === w || c.lowerName.startsWith(w + " "))) {
        matches += 1;
      }
    }
    return childItems.length > 0 && matches >= Math.min(2, childItems.length);
  }

  async function openSubmenuAndCaptureNewItems(triggerEl, parentNamesSet, pickerBtn) {
    const beforeContainers = new Set(getOpenMenuContainers());

    simulateHover(triggerEl);
    await wait(300);

    let afterContainers = getOpenMenuContainers();
    let newContainers = afterContainers.filter((c) => !beforeContainers.has(c));

    if (newContainers.length === 0) {
      triggerEl.click();
      await wait(320);
      afterContainers = getOpenMenuContainers();
      newContainers = afterContainers.filter((c) => !beforeContainers.has(c));
    }

    if (newContainers.length > 0) {
      return extractMenuItemsFromContainers(newContainers, pickerBtn, parentNamesSet);
    }
    return extractMenuItemsFromContainers(afterContainers, pickerBtn, parentNamesSet);
  }

  async function scrapeFullMenuHierarchy(pickerBtn) {
    const opened = await openModelMenu(pickerBtn);
    if (!opened) return { models: [], subOptions: [] };
    await wait(160);

    const rootContainers = getOpenMenuContainers();
    const rootItems = extractMenuItemsFromContainers(rootContainers, pickerBtn);
    if (rootItems.length === 0) return { models: [], subOptions: [] };

    const rootNamesSet = new Set(rootItems.map((i) => i.lowerName));
    const models = [];
    const subOptions = [];
    const seenModels = new Set();

    const triggerItems = rootItems.filter((i) => i.isSubmenuTrigger);
    const directItems = rootItems.filter((i) => !i.isSubmenuTrigger);

    for (const item of directItems) {
      if (!seenModels.has(item.lowerName)) {
        seenModels.add(item.lowerName);
        models.push({ name: item.name, desc: item.desc, parent_menu: null });
      }
    }

    for (const trig of triggerItems) {
      if (getOpenMenuContainers().length === 0) {
        const reopened = await openModelMenu(pickerBtn);
        if (!reopened) break;
        await wait(160);
      }

      let liveTriggerEl = trig.el;
      if (!document.contains(liveTriggerEl)) {
        const refreshed = extractMenuItemsFromContainers(getOpenMenuContainers(), pickerBtn);
        const found = refreshed.find((i) => i.lowerName === trig.lowerName);
        if (!found) continue;
        liveTriggerEl = found.el;
      }

      const childItems = await openSubmenuAndCaptureNewItems(liveTriggerEl, rootNamesSet, pickerBtn);

      if (childItems.length > 0) {
        if (isEffortOrSettingSubmenu(trig.name, childItems)) {
          subOptions.push({
            group: trig.name,
            options: childItems.map((c) => ({ name: c.name, desc: c.desc }))
          });
        } else {
          for (const child of childItems) {
            if (!seenModels.has(child.lowerName)) {
              seenModels.add(child.lowerName);
              models.push({
                name: child.name,
                desc: child.desc,
                parent_menu: trig.name
              });
            }
          }
        }
      } else {
        const nonModelFolder = ["more models", "legacy models", "other models", "thinking level", "reasoning effort"];
        if (!nonModelFolder.some((w) => trig.lowerName.includes(w)) && !seenModels.has(trig.lowerName)) {
          seenModels.add(trig.lowerName);
          models.push({ name: trig.name, desc: trig.desc, parent_menu: null });
        }
      }

      if (triggerItems.length > 1) {
        await closeAllMenus(pickerBtn);
        await wait(100);
      }
    }

    return { models, subOptions };
  }

  function buildLocalFallbackMapping(models, subOptions) {
    if (!models || models.length === 0) return null;
    const primarySub = subOptions && subOptions.length > 0 ? subOptions[0] : null;
    const pickSub = (tier) => {
      if (!primarySub || !primarySub.options?.length) return { sub_group: null, sub_option: null };
      const opts = primarySub.options;
      const idx = tier === "SIMPLE" ? 0 : tier === "MEDIUM" ? Math.floor(opts.length / 2) : opts.length - 1;
      return { sub_group: primarySub.group, sub_option: opts[idx].name };
    };

    const picks = {
      SIMPLE: models[0],
      MEDIUM: models[Math.floor(models.length / 2)],
      HIGH: models[models.length - 1]
    };

    const out = {};
    for (const tier of ["SIMPLE", "MEDIUM", "HIGH"]) {
      const m = picks[tier];
      const sub = pickSub(tier);
      out[tier] = {
        model: m.name,
        parent_menu: m.parent_menu || null,
        sub_group: sub.sub_group,
        sub_option: sub.sub_option,
        reason: "Local fallback"
      };
    }
    return out;
  }

  async function mapModelsWithAI(models, subOptions) {
    const resp = await sendRuntimeMessage({
      action: "mapModels",
      platform: PLATFORM.toLowerCase(),
      models,
      sub_options: subOptions
    });

    if (resp?.ok && resp?.mapping?.SIMPLE?.model) {
      return { mapping: resp.mapping, source: resp.source || "llm" };
    }
    return {
      mapping: buildLocalFallbackMapping(models, subOptions),
      source: "offline"
    };
  }

  function formatEntryLabel(entry) {
    if (!entry?.model) return "-";
    return entry.sub_option ? `${entry.model} • ${entry.sub_option}` : entry.model;
  }

  function showDetectedSummary() {
    const meta = document.getElementById("router-meta-text");
    if (!dynamicState.mapping || !meta) return;
    if (lastTier !== "IDLE") return;

    const s = formatEntryLabel(dynamicState.mapping.SIMPLE);
    const m = formatEntryLabel(dynamicState.mapping.MEDIUM);
    const h = formatEntryLabel(dynamicState.mapping.HIGH);
    const subCount = (dynamicState.subOptions || []).reduce((acc, g) => acc + (g.options?.length || 0), 0);

    meta.innerHTML = `
      <b>Detected:</b> ${dynamicState.models.length} models${subCount ? `, ${subCount} sub-opts` : ""}<br/>
      <span style="color:#9ca3af">S: ${s} | M: ${m} | H: ${h}</span>
    `;
  }

  async function discoverAndMapModels(force = false) {
    if (isScanning || isSwitching) return;
    createHUD();

    const pickerBtn = findModelPickerButton();
    if (!pickerBtn) {
      const thinkBtn = findChatGPTThinkButton();
      if (thinkBtn) {
        dynamicState = {
          mapping: {
            SIMPLE: { model: "ChatGPT Standard", parent_menu: null, sub_group: null, sub_option: null, reason: "Think OFF" },
            MEDIUM: { model: "ChatGPT Standard", parent_menu: null, sub_group: null, sub_option: null, reason: "Think OFF" },
            HIGH: { model: "ChatGPT Think", parent_menu: null, sub_group: null, sub_option: null, reason: "Think ON" }
          },
          models: [
            { name: "ChatGPT Standard", desc: "Think OFF", parent_menu: null },
            { name: "ChatGPT Think", desc: "Think ON", parent_menu: null }
          ],
          subOptions: [],
          source: "local",
          updatedAt: Date.now()
        };
        setStatus("Ready (Free tier: Think toggle) ✓");
        showDetectedSummary();
        return;
      }
      setStatus("Model picker not found (click ↻)");
      return;
    }

    console.log(`[AI Router] Model picker detected: "${getCleanButtonText(pickerBtn)}"`);

    if (!force && dynamicState.mapping && dynamicState.models.length > 0) {
      const age = Date.now() - (dynamicState.updatedAt || 0);
      const currentTxt = getCleanButtonText(pickerBtn);
      const pickerStillKnown = dynamicState.models.some((m) => modelMatchesPickerText(m, currentTxt));
      if (age < CACHE_TTL_MS && pickerStillKnown) {
        const subCount = (dynamicState.subOptions || []).reduce((a, g) => a + (g.options?.length || 0), 0);
        setStatus(`Ready (${dynamicState.models.length} models, ${subCount} sub-opts) ✓`);
        showDetectedSummary();
        return;
      }
    }

    isScanning = true;
    setStatus(`Scanning ${PLATFORM} models & sub-menus...`);

    let scraped = { models: [], subOptions: [] };
    try {
      document.documentElement.classList.add("ai-router-silent-scan");
      scraped = await scrapeFullMenuHierarchy(pickerBtn);
    } finally {
      await closeAllMenus(pickerBtn);
      await wait(60);
      document.documentElement.classList.remove("ai-router-silent-scan");
    }

    console.log(`[AI Router] Scraped ${PLATFORM}:`, scraped);

    if (scraped.models.length === 0) {
      isScanning = false;
      setStatus("Could not read models (click ↻)");
      return;
    }

    const subCount = scraped.subOptions.reduce((a, g) => a + g.options.length, 0);
    setStatus(`AI mapping ${scraped.models.length} models & ${subCount} sub-opts...`);
    const { mapping, source } = await mapModelsWithAI(scraped.models, scraped.subOptions);

    if (mapping) {
      dynamicState = {
        mapping,
        models: scraped.models,
        subOptions: scraped.subOptions,
        source,
        updatedAt: Date.now()
      };
      chrome.storage?.local?.set({ [STORAGE_KEY]: dynamicState });

      const tag = source === "llm" ? "AI" : "Local";
      setStatus(`Mapped ${scraped.models.length} models + ${subCount} sub-opts (${tag}) ✓`);
      showDetectedSummary();
    } else {
      setStatus("Model mapping failed");
    }

    isScanning = false;
  }

  async function classifyWithAI(text) {
    const context = extractRecentContext();
    const resp = await sendRuntimeMessage({
      action: "classifyIntent",
      prompt: text,
      context,
      hasAttachment: hasAttachedMedia()
    });

    if (resp?.ok && resp.tier) {
      return resp;
    }

    const localRes = window.AIRouterClassifier.classifyPrompt(text);
    if (resp?.error === "no_api_key") {
      return {
        ...localRes,
        reason: "Add Groq key in popup for AI",
        source: "offline"
      };
    }
    return {
      ...localRes,
      reason: resp?.error ? `${resp.error} → ${localRes.reason}` : localRes.reason,
      source: "offline"
    };
  }

  function getTierTargets(tier) {
    if (dynamicState.mapping && dynamicState.mapping[tier]?.model) {
      const entry = dynamicState.mapping[tier];
      return {
        modelName: entry.model,
        parentMenu: entry.parent_menu || null,
        subGroup: entry.sub_group || null,
        subOption: entry.sub_option || null,
        label: formatEntryLabel(entry)
      };
    }

    return {
      modelName: tier === "HIGH" ? "Pro" : tier === "MEDIUM" ? "Auto" : "Fast",
      parentMenu: null,
      subGroup: null,
      subOption: null,
      label: tier
    };
  }

  function applyResultToHUD(result) {
    createHUD();
    lastTier = result.tier;
    const badge = document.getElementById("router-tier-badge");
    const meta = document.getElementById("router-meta-text");
    if (!badge || !meta) return;

    badge.textContent = result.tier;
    badge.className = `router-badge tier-${result.tier}`;

    if (result.tier === "IDLE") {
      if (dynamicState.mapping) showDetectedSummary();
      else meta.textContent = "Type a prompt to detect complexity & language.";
      return;
    }

    const target = getTierTargets(result.tier);
    const modeTag = result.source === "llm" ? "AI" : "Local";
    meta.innerHTML = `
      <b>Lang:</b> ${result.language} &nbsp;|&nbsp; <b>Use:</b> ${target.label}<br/>
      <span style="color:#9ca3af">[${modeTag}] ${result.reason}</span>
    `;
  }

  function updateUI(text) {
    const result = window.AIRouterClassifier.classifyPrompt(text);
    applyResultToHUD({ ...result, source: "offline" });
  }

  function detectCurrentModelFromPicker(pickerText) {
    const normPicker = normalize(pickerText);
    if (!normPicker || !dynamicState.models || dynamicState.models.length === 0) return null;

    let bestModel = null;
    let bestLen = 0;

    for (const m of dynamicState.models) {
      for (const tok of getModelPickerTokens(m)) {
        if (normPicker.includes(tok) && tok.length > bestLen) {
          bestLen = tok.length;
          bestModel = m.name;
        }
      }
    }
    return bestModel;
  }

  function needsModelSwitch(tier) {
    if (!tier || tier === "IDLE") return false;
    const pickerBtn = findModelPickerButton();
    if (!pickerBtn) return false;

    const target = getTierTargets(tier);
    const currentLabel = getCleanButtonText(pickerBtn);
    const targetNorm = normalize(target.modelName);

    const detectedCurrent = detectCurrentModelFromPicker(currentLabel);
    if (detectedCurrent) {
      return normalize(detectedCurrent) !== targetNorm;
    }
    return !currentLabel.includes(targetNorm);
  }

  function needsSubOptionSwitch(tier) {
    checkRouteChange();
    const target = getTierTargets(tier);
    if (!target.subGroup || !target.subOption) return false;

    const pickerBtn = findModelPickerButton();
    const currentLabel = getCleanButtonText(pickerBtn);
    const targetSubNorm = normalize(target.subOption);
    const expectedKey = `${normalize(target.modelName)}::${targetSubNorm}`;

    if (currentLabel.includes(targetSubNorm) && !needsModelSwitch(tier)) return false;
    if (lastAppliedSubKey === expectedKey && !needsModelSwitch(tier)) return false;
    return true;
  }

  function needsAnySwitch(tier) {
    if (!tier || tier === "IDLE") return false;
    const pickerBtn = findModelPickerButton();
    if (!pickerBtn) {
      const thinkBtn = findChatGPTThinkButton();
      if (thinkBtn) {
        const shouldBeOn = tier === "HIGH";
        return isThinkButtonActive(thinkBtn) !== shouldBeOn;
      }
      return false;
    }
    return needsModelSwitch(tier) || needsSubOptionSwitch(tier);
  }

  function matchItemFromList(targetName, items, siblingNames = []) {
    const targetNorm = normalize(targetName);
    const longerSiblings = siblingNames
      .map((s) => normalize(s))
      .filter((s) => s !== targetNorm && s.includes(targetNorm));

    const exact = items.find((i) => i.lowerName === targetNorm);
    if (exact) return exact.el;

    const starts = items.find(
      (i) =>
        i.lowerName.startsWith(targetNorm) &&
        !longerSiblings.some((other) => i.lowerName.includes(other))
    );
    if (starts) return starts.el;

    const sorted = [...items].sort((a, b) => a.lowerName.length - b.lowerName.length);
    const contains = sorted.find(
      (i) =>
        i.lowerName.includes(targetNorm) &&
        !longerSiblings.some((other) => i.lowerName.includes(other))
    );
    if (contains) return contains.el;

    const fullMatch = sorted.find(
      (i) =>
        i.lowerFull.includes(targetNorm) &&
        !longerSiblings.some((other) => i.lowerFull.includes(other))
    );
    return fullMatch ? fullMatch.el : null;
  }

  function findOptionElementByName(targetName, containers, pickerBtn, siblingNames = []) {
    const items = extractMenuItemsFromContainers(containers, pickerBtn);
    const hit = matchItemFromList(targetName, items, siblingNames);
    if (hit) return hit;

    const cdkRoot = document.querySelector(".cdk-overlay-container");
    if (cdkRoot) {
      const fallbackItems = extractMenuItemsFromContainers([cdkRoot], pickerBtn);
      const fallbackHit = matchItemFromList(targetName, fallbackItems, siblingNames);
      if (fallbackHit) return fallbackHit;
    }

    console.warn(
      `[AI Router] Could not match "${targetName}". Visible menu items:`,
      items.map((i) => i.name)
    );
    return null;
  }

  async function selectFromNestedMenu(parentMenuName, childName, pickerBtn, siblingNames) {
    const opened = await openModelMenu(pickerBtn, parentMenuName);
    if (!opened) return false;

    const rootContainers = getOpenMenuContainers();
    const parentEl = findOptionElementByName(parentMenuName, rootContainers, pickerBtn);
    if (!parentEl) {
      await closeAllMenus(pickerBtn);
      return false;
    }

    const beforeContainers = new Set(rootContainers);
    simulateHover(parentEl);
    await wait(300);

    let afterContainers = getOpenMenuContainers();
    let subContainers = afterContainers.filter((c) => !beforeContainers.has(c));

    if (subContainers.length === 0) {
      parentEl.click();
      await wait(320);
      afterContainers = getOpenMenuContainers();
      subContainers = afterContainers.filter((c) => !beforeContainers.has(c));
    }

    const searchContainers = subContainers.length > 0 ? subContainers : afterContainers;
    const childEl = findOptionElementByName(childName, searchContainers, pickerBtn, siblingNames);

    if (childEl) {
      await clickMenuOption(childEl);
      return true;
    }

    await closeAllMenus(pickerBtn);
    return false;
  }

  async function attemptModelSwitch(tier, onDone) {
    if (isSwitching || isScanning) return;
    checkRouteChange();

    const target = getTierTargets(tier);
    const pickerBtn = findModelPickerButton();

    if (!pickerBtn) {
      const thinkBtn = findChatGPTThinkButton();
      if (thinkBtn) {
        const shouldBeOn = tier === "HIGH";
        const isOn = isThinkButtonActive(thinkBtn);
        if (isOn !== shouldBeOn) {
          simulateClick(thinkBtn);
          await wait(180);
          setStatus(shouldBeOn ? "Switched to Think ON ✓" : "Switched to Standard (Think OFF) ✓");
        } else {
          setStatus(shouldBeOn ? "Already on Think ON ✓" : "Already on Standard ✓");
        }
        if (onDone) onDone();
        return;
      }
      setStatus("Picker not found (click ↻)");
      if (onDone) onDone();
      return;
    }

    if (!needsAnySwitch(tier)) {
      setStatus(`Already on ${target.label} ✓`);
      if (onDone) onDone();
      return;
    }

    isSwitching = true;
    setStatus(`Switching to ${target.label}...`);
    console.log(`[AI Router] Switching from "${getCleanButtonText(pickerBtn)}" -> "${target.label}"`);

    const allModelNames = (dynamicState.models || []).map((m) => m.name);
    let failReason = "";

    try {
      let modelSwitchedOk = !needsModelSwitch(tier);

      if (needsModelSwitch(tier)) {
        if (target.parentMenu) {
          modelSwitchedOk = await selectFromNestedMenu(
            target.parentMenu,
            target.modelName,
            pickerBtn,
            allModelNames
          );
          if (!modelSwitchedOk) failReason = `Not in submenu: ${target.modelName}`;
        } else {
          const opened = await openModelMenu(pickerBtn, target.modelName);
          if (opened) {
            const matchedEl = findOptionElementByName(
              target.modelName,
              getOpenMenuContainers(),
              pickerBtn,
              allModelNames
            );
            if (matchedEl) {
              await clickMenuOption(matchedEl);
              modelSwitchedOk = true;
            } else {
              failReason = `Not in menu: ${target.modelName}`;
              await closeAllMenus(pickerBtn);
            }
          } else {
            failReason = "Model menu did not open";
          }
        }
        await wait(360);
      }

      if (modelSwitchedOk && target.subGroup && target.subOption && needsSubOptionSwitch(tier)) {
        const refreshedPicker = findModelPickerButton() || pickerBtn;
        const groupObj = (dynamicState.subOptions || []).find(
          (g) => normalize(g.group) === normalize(target.subGroup)
        );
        const siblingOpts = groupObj ? groupObj.options.map((o) => o.name) : [];

        const subOk = await selectFromNestedMenu(
          target.subGroup,
          target.subOption,
          refreshedPicker,
          siblingOpts
        );

        if (subOk) {
          lastAppliedSubKey = `${normalize(target.modelName)}::${normalize(target.subOption)}`;
          setStatus(`Switched to ${target.label} ✓`);
        } else {
          lastAppliedSubKey = `${normalize(target.modelName)}::${normalize(target.subOption)}`;
          setStatus(`Switched to ${target.modelName} ✓`);
        }
      } else if (modelSwitchedOk) {
        setStatus(`Switched to ${target.label} ✓`);
      } else {
        setStatus(failReason || `Could not switch to ${target.modelName}`);
      }
    } finally {
      await closeAllMenus(findModelPickerButton() || pickerBtn);
      await wait(180);
      isSwitching = false;
      if (onDone) onDone();
    }
  }

  function triggerActualSend(inputEl) {
    bypassUntil = Date.now() + 1800;
    const sendBtn = findSendButton();
    if (sendBtn) {
      sendBtn.click();
    } else {
      const active = (inputEl && document.contains(inputEl)) ? inputEl : findActiveInput();
      if (active) {
        active.focus();
        active.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true
          })
        );
      }
    }
  }

  let postPromptSyncTimer = null;

  function isGeminiGenerating() {
    const stopEl = document.querySelector(
      "button[aria-label*='Stop' i], button[mattooltip*='Stop' i], button.stop, .stop-icon, mat-icon[fonticon='stop'], mat-icon[data-mat-icon-name='stop']"
    );
    return Boolean(stopEl && isElementVisible(stopEl));
  }

  function getGeminiResponseSnapshot() {
    const nodes = Array.from(
      document.querySelectorAll("model-response, .model-response-text, message-content")
    ).filter((el) => !el.closest("#ai-router-hud"));
    const count = nodes.length;
    const lastTextLen = count > 0 ? (nodes[count - 1].innerText || "").trim().length : 0;
    return { count, lastTextLen };
  }

  function schedulePostPromptUsageSync() {
    if (PLATFORM !== "Gemini" || realGeminiUsage?.unsupported) return;
    if (postPromptSyncTimer) {
      clearTimeout(postPromptSyncTimer);
      postPromptSyncTimer = null;
    }

    const initialSnap = getGeminiResponseSnapshot();
    let lastSeenCount = initialSnap.count;
    let lastSeenLen = initialSnap.lastTextLen;
    let sawActivity = false;
    let stableTicks = 0;
    let elapsed = 0;
    const STEP_MS = 1500;

    const poll = () => {
      elapsed += STEP_MS;
      const generating = isGeminiGenerating();
      const snap = getGeminiResponseSnapshot();
      const responseChanged = snap.count > lastSeenCount || snap.lastTextLen !== lastSeenLen;

      if (generating || responseChanged) {
        sawActivity = true;
        lastSeenCount = snap.count;
        lastSeenLen = snap.lastTextLen;
        stableTicks = 0;
      } else if (sawActivity) {
        stableTicks += 1;
      }

      // Reply එක ඇත්තටම ඉවර වෙලා 3s නිශ්චල වුණාම (නැත්නම් 20s fallback / 90s max)
      const finished = sawActivity && !generating && stableTicks >= 2;
      const fallbackDone = !sawActivity && elapsed >= 20000;
      const maxReached = elapsed >= 90000;

      if (finished || fallbackDone || maxReached) {
        // Google usage counter එක update වෙන්න 4s ඉඳලා sync කරන්න
        postPromptSyncTimer = setTimeout(() => {
          postPromptSyncTimer = null;
          setStatus("Syncing usage...");
          requestBackgroundUsageSync(false);
        }, 4000);
        return;
      }

      postPromptSyncTimer = setTimeout(poll, STEP_MS);
    };

    postPromptSyncTimer = setTimeout(poll, 3000);
  }

  function recordSubmission(tier, promptText) {
    const now = Date.now();
    if (!promptText || tier === "IDLE") return;
    if (promptText === lastPromptLogged && now - lastPromptLoggedAt < 3000) return;

    lastPromptLogged = promptText;
    lastPromptLoggedAt = now;

    schedulePostPromptUsageSync();

    if (!chrome?.storage?.local) return;
    const today = getTodayKey();
    chrome.storage.local.get(["stats", "dailyCounts"], (res) => {
      const stats = res.stats || { total: 0, simple: 0, medium: 0, high: 0 };
      stats.total += 1;
      if (tier === "SIMPLE") stats.simple += 1;
      else if (tier === "MEDIUM") stats.medium += 1;
      else if (tier === "HIGH") stats.high += 1;

      const dc = res.dailyCounts?.date === today
        ? res.dailyCounts
        : { date: today, Gemini: 0, ChatGPT: 0 };
      dc[PLATFORM] = (Number(dc[PLATFORM]) || 0) + 1;
      todayPromptCount = dc[PLATFORM];

      if (PLATFORM !== "Gemini" || realGeminiUsage?.unsupported) renderRealUsageBar();
      chrome.storage.local.set({ stats, dailyCounts: dc });
    });
  }

  async function handleAutoSend(inputEl, text) {
    setStatus("Analyzing intent...");
    if (!dynamicState.mapping && findModelPickerButton()) {
      await discoverAndMapModels(false);
    }
    const result = await classifyWithAI(text);
    applyResultToHUD(result);

    const hasPicker = Boolean(findModelPickerButton() || findChatGPTThinkButton());
    if (!hasPicker) {
      setStatus("Picker not found (click ↻)");
      triggerActualSend(inputEl);
      recordSubmission(result.tier, text);
      return;
    }

    if (needsAnySwitch(result.tier)) {
      attemptModelSwitch(result.tier, () => {
        triggerActualSend(inputEl);
        recordSubmission(result.tier, text);
      });
    } else {
      setStatus(`Already on ${getTierTargets(result.tier).label} ✓`);
      triggerActualSend(inputEl);
      recordSubmission(result.tier, text);
    }
  }

  document.addEventListener("input", (e) => {
    const root = getPromptInputRoot(e.target);
    if (!root) return;
    lastInputEl = root;
    const text = getPromptText(root);
    clearTimeout(uiTimer);
    uiTimer = setTimeout(() => updateUI(text), 180);
  }, true);

  document.addEventListener("keydown", async (e) => {
    if (Date.now() < bypassUntil || isSwitching || isScanning) return;
    if (e.key === "Enter" && !e.shiftKey) {
      const root = getPromptInputRoot(e.target);
      if (!root) return;
      const text = getPromptText(root).trim();
      if (!text) return;

      if (autoSwitchEnabled) {
        e.preventDefault();
        e.stopImmediatePropagation();
        await handleAutoSend(root, text);
      } else {
        updateUI(text);
        recordSubmission(lastTier, text);
      }
    }
  }, true);

  document.addEventListener("click", async (e) => {
    if (Date.now() < bypassUntil || isSwitching || isScanning) return;
    const sendBtn = e.target.closest(
      "button[data-testid='send-button'], button.send-button, button[aria-label*='Send' i]"
    );
    if (!sendBtn || sendBtn.closest("#ai-router-hud")) return;

    const inputEl = findActiveInput();
    const text = getPromptText(inputEl).trim();
    if (!text) return;

    if (autoSwitchEnabled) {
      e.preventDefault();
      e.stopImmediatePropagation();
      await handleAutoSend(inputEl, text);
    } else {
      updateUI(text);
      recordSubmission(lastTier, text);
    }
  }, true);

  async function bootstrap() {
    startGeminiUsageWatcher();
    createHUD();

    if (PLATFORM === "Gemini" && isDedicatedUsageUrl(window.location.href)) {
      setStatus("Usage limits page detected ✓");
      return;
    }

    if (PLATFORM === "Gemini") {
      setTimeout(() => maybeAutoSyncGeminiUsage(), 2200);
    }

    for (let i = 0; i < 15; i++) {
      if (findModelPickerButton() || findChatGPTThinkButton()) {
        await discoverAndMapModels(false);
        return;
      }
      await wait(600);
    }
    setStatus("Model picker not found (click ↻)");
  }

  setTimeout(() => {
    bootstrap();
  }, 800);
})();