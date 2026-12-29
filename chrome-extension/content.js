(() => {
  const ROUTER_VERSION = "v2.5.2";
  const HOST = window.location.hostname;
  const PLATFORM = HOST.includes("gemini") ? "Gemini" : "ChatGPT";
  const STORAGE_KEY = `routerDynamicV52_${PLATFORM}`;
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
    capabilities: {},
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
    if (!fillEl) return;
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

  function normalize(str) {
    return (str || "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  function stripParens(str) {
    return normalize(str).replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
  }

  function saveDynamicState() {
    chrome.storage?.local?.set({ [STORAGE_KEY]: dynamicState });
  }

  function getTierIndex(tier, length) {
    if (length <= 1) return 0;
    if (tier === "SIMPLE") return 0;
    if (tier === "HIGH") return length - 1;
    return Math.floor(length / 2);
  }

  function sanitizeMapping(mapping, models = [], subOptions = []) {
    if (!mapping) return mapping;
    const hasDiscoveredSubs = Array.isArray(subOptions) && subOptions.length > 0;
    const cleaned = {};

    for (const tier of ["SIMPLE", "MEDIUM", "HIGH"]) {
      const entry = mapping[tier];
      if (!entry) continue;

      let resolvedModel = entry.model;
      let resolvedParent = entry.parent_menu || null;

      if (resolvedModel && models.length > 0) {
        const rawNorm = normalize(resolvedModel);
        const strippedNorm = stripParens(resolvedModel);
        const match =
          models.find((m) => normalize(m.name) === rawNorm) ||
          models.find((m) => normalize(m.name) === strippedNorm) ||
          models.find((m) => strippedNorm && normalize(m.name).startsWith(strippedNorm)) ||
          models.find((m) => rawNorm.startsWith(normalize(m.name)));
        if (match) {
          resolvedModel = match.name;
          if (!resolvedParent && match.parent_menu) {
            resolvedParent = match.parent_menu;
          }
        }
      }

      let subGroup = null;
      let subOption = null;

      if (hasDiscoveredSubs && entry.sub_group && entry.sub_option) {
        const groupMatch = subOptions.find(
          (g) => normalize(g.group) === normalize(entry.sub_group)
        );
        if (groupMatch && Array.isArray(groupMatch.options)) {
          const optMatch = groupMatch.options.find(
            (o) => normalize(o.name) === normalize(entry.sub_option)
          );
          if (optMatch) {
            subGroup = groupMatch.group;
            subOption = optMatch.name;
          }
        }
      }

      cleaned[tier] = {
        ...entry,
        model: resolvedModel,
        parent_menu: resolvedParent,
        sub_group: subGroup,
        sub_option: subOption
      };
    }

    return cleaned;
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
          dynamicState = {
            capabilities: {},
            ...res[STORAGE_KEY],
            mapping: sanitizeMapping(
              res[STORAGE_KEY].mapping,
              res[STORAGE_KEY].models || [],
              res[STORAGE_KEY].subOptions || []
            )
          };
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
      dynamicState.capabilities = {};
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

    const aria = el.getAttribute?.("aria-label") || "";
    const ariaMatch = aria.match(/open\s+mode\s+picker,\s*currently\s+(.+)$/i);
    if (ariaMatch && ariaMatch[1]) {
      return normalize(ariaMatch[1]);
    }

    const primary = el.querySelector?.(".picker-primary-text");
    const secondary = el.querySelector?.(".picker-secondary-text");
    if (primary) {
      const parts = [primary.textContent || "", secondary?.textContent || ""]
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length > 0) return normalize(parts.join(" "));
    }

    const clone = el.cloneNode(true);
    clone.querySelectorAll("mat-icon, gem-icon, svg, [fonticon], .mat-icon, .google-symbols").forEach((n) => n.remove());
    clone.querySelectorAll("span, div").forEach((n) => {
      if (n.childElementCount === 0 && n.textContent) {
        n.textContent = ` ${n.textContent} `;
      }
    });
    return normalize(clone.textContent || "")
      .replace(/\b(keyboard_arrow_down|expand_more|expand_less|arrow_drop_down|chevron_right|settings)\b/g, "")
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
      const n = stripParens(str);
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
        <button id="router-rescan-btn" type="button" title="Re-detect available models & sub-options">↻</button>
        <span id="router-tier-badge" class="router-badge tier-IDLE">IDLE</span>
        <button id="router-min-btn" type="button" title="Minimize to pill">–</button>
      </div>
      <div class="router-meta" id="router-meta-text">
        Detecting ${PLATFORM} models...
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
      dynamicState.capabilities = {};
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

      if (!dynamicState.mapping) await discoverAndMapModels(false);

      if (text) {
        setStatus("Analyzing intent...");
        const result = await classifyWithAI(text);
        applyResultToHUD(result);
        attemptModelSwitch(result.tier, null);
        return;
      }

      if (lastTier && lastTier !== "IDLE") {
        attemptModelSwitch(lastTier, null);
        return;
      }

      setStatus("Type a prompt first");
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
        "gem-menu[data-test-id='gem-mode-menu'], .mat-mdc-menu-panel, [role='menu'], [role='listbox'], [data-radix-popper-content-wrapper]"
      )
    ).filter((node) => {
      if (node.closest("#ai-router-hud")) return false;
      if (!isElementVisible(node, silent)) return false;
      const r = node.getBoundingClientRect();
      if (r.width < 60 || r.height < 36) return false;
      return Boolean(
        node.querySelector(
          "gem-menu-item, button, [role='menuitem'], [role='menuitemradio'], [role='option'], mat-option, .mat-mdc-menu-item, [mat-menu-item]"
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
          "gem-menu-item, button, [role='menuitem'], [role='menuitemradio'], [role='option'], mat-option, .mat-mdc-menu-item, [mat-menu-item]"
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
      txt === "auto" ||
      txt.includes("fast") ||
      txt.includes("flash") ||
      txt.includes("pro") ||
      txt.includes("thinking") ||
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

    const isClickableBtn = (btn) => {
      if (!btn || btn.closest("#ai-router-hud") || isInsideSidebar(btn)) return false;
      if (btn.disabled || btn.getAttribute("aria-disabled") === "true") return false;
      return isElementVisible(btn);
    };

    const isUsablePickerBtn = (btn) => {
      if (!isClickableBtn(btn)) return false;
      const r = btn.getBoundingClientRect();
      if (r.width < 24 || r.height < 18 || r.width > 280 || r.height > 75) return false;
      const txt = getCleanButtonText(btn);
      if (!txt || txt.length < 2 || txt.length > 35) return false;
      if (ignoredLabels.some((w) => txt === w || txt.startsWith(w + " "))) return false;
      return true;
    };

    if (PLATFORM === "Gemini") {
      const geminiDirect = [
        "button[aria-label*='Open mode picker' i]",
        "button[data-test-id='bard-mode-menu-button']",
        "bard-mode-switcher button",
        "input-area-v2 bard-mode-switcher button"
      ];
      for (const sel of geminiDirect) {
        const candidates = Array.from(document.querySelectorAll(sel));
        const visible = candidates.find(isClickableBtn);
        if (visible) return visible;
      }

      const pillContainers = Array.from(
        document.querySelectorAll("[data-test-id='logo-pill-label-container'], .logo-pill-label-container")
      );
      for (const pill of pillContainers) {
        const btn = pill.closest("button, [role='button']");
        if (isClickableBtn(btn)) return btn;
      }

      const composer = getPromptComposerContainer();
      if (composer) {
        const composerBtns = Array.from(composer.querySelectorAll("button, [role='button']")).filter(isUsablePickerBtn);

        if (dynamicState.models?.length > 0) {
          const cachedHit = composerBtns.find((b) =>
            dynamicState.models.some((m) => modelMatchesPickerText(m, getCleanButtonText(b)))
          );
          if (cachedHit) return cachedHit;
        }

        const keywordHit = composerBtns.find((b) => looksLikeModelLabel(getCleanButtonText(b)));
        if (keywordHit) return keywordHit;

        const dropdownHit = composerBtns.find((b) => {
          const hasMenu =
            b.getAttribute("aria-haspopup") === "menu" ||
            b.getAttribute("aria-haspopup") === "listbox" ||
            b.hasAttribute("aria-expanded");
          const hasIcon = Boolean(b.querySelector("mat-icon, gem-icon, svg, [fonticon*='arrow'], [fonticon*='expand']"));
          return hasMenu || hasIcon;
        });
        if (dropdownHit) return dropdownHit;
      }

      const allBtns = Array.from(document.querySelectorAll("button, [role='button']")).filter(isUsablePickerBtn);
      if (dynamicState.models?.length > 0) {
        const pageCachedHit = allBtns.find((b) =>
          dynamicState.models.some((m) => modelMatchesPickerText(m, getCleanButtonText(b)))
        );
        if (pageCachedHit) return pageCachedHit;
      }

      return allBtns.find((b) => looksLikeModelLabel(getCleanButtonText(b))) || null;
    }

    // ChatGPT model switcher
    const chatgptDirect = [
      "button[data-testid='model-switcher-dropdown-button']",
      "button[data-testid*='model-switcher']"
    ];
    for (const sel of chatgptDirect) {
      const candidates = Array.from(document.querySelectorAll(sel));
      const visible = candidates.find(isClickableBtn);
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
    const targets = [el];
    const inner = el?.querySelector?.(":scope > gem-menu-item-content");
    if (inner) targets.push(inner);
    for (const t of targets) {
      t.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true, pointerType: "mouse" }));
      t.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
      t.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
      t.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      t.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    }
  }

  async function clickMenuOption(el) {
    try {
      el.scrollIntoView({ block: "nearest" });
    } catch (_) {}
    el.click();
    await wait(200);
    if (!document.contains(el) || !isElementVisible(el)) return;
    if (el.getAttribute("aria-checked") === "true" || el.classList.contains("selected")) return;
    const inner = el.querySelector?.(":scope > gem-menu-item-content");
    if (inner) {
      inner.click();
      await wait(200);
      if (!document.contains(el) || !isElementVisible(el) || el.getAttribute("aria-checked") === "true") return;
    }
    simulateClick(inner || el);
    await wait(200);
  }

  async function waitForMenuClosed(maxMs = 600) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      if (getOpenMenuContainers().length === 0) return true;
      await wait(50);
    }
    return getOpenMenuContainers().length === 0;
  }

  async function waitForPickerModelUpdate(targetModelName, maxMs = 950) {
    const targetModelObj =
      (dynamicState.models || []).find((m) => stripParens(m.name) === stripParens(targetModelName)) || {
        name: targetModelName
      };
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      const btn = findModelPickerButton();
      if (btn && modelMatchesPickerText(targetModelObj, getCleanButtonText(btn))) {
        return true;
      }
      await wait(60);
    }
    return false;
  }

  function isInlineExpandable(el) {
    if (!el) return false;
    const hasPopup = el.getAttribute?.("aria-haspopup");
    if (hasPopup === "true" || hasPopup === "menu" || hasPopup === "listbox") {
      return false;
    }
    if (el.classList?.contains("expandable")) return true;
    if (el.querySelector?.(".expand-content")) return true;
    const expandIcon = el.querySelector?.(
      "mat-icon[fonticon='expand_more'], mat-icon[fonticon='expand_less'], [data-mat-icon-name='expand_more'], [data-mat-icon-name='expand_less']"
    );
    return Boolean(expandIcon);
  }

  function getInlineChildItems(parentEl) {
    if (!parentEl) return [];
    const scope = parentEl.querySelector?.(".expand-content") || parentEl;
    const nodes = Array.from(
      scope.querySelectorAll(
        "gem-menu-item, [role='menuitemradio'], [role='menuitem'], [role='option'], button"
      )
    ).filter((el) => {
      if (el === parentEl || el.closest("#ai-router-hud")) return false;
      if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
      return true;
    });

    const parentLabel = normalize(
      (parentEl.querySelector?.(":scope > gem-menu-item-content .label")?.textContent || "").trim()
    );
    const seen = new Set();
    const out = [];

    for (const el of nodes) {
      const content = el.querySelector?.(":scope > gem-menu-item-content") || el;
      const labelEl = content.querySelector?.(".label");
      const subEl = content.querySelector?.(".sublabel");
      const name = (labelEl?.textContent || el.innerText || "")
        .split("\n")[0]
        .replace(/\s+/g, " ")
        .trim();
      const desc = (subEl?.textContent || "").replace(/\s+/g, " ").trim();
      const lowerName = normalize(name);
      if (!lowerName || (parentLabel && lowerName === parentLabel) || seen.has(lowerName)) continue;
      seen.add(lowerName);
      out.push({
        el,
        name,
        desc,
        lowerName,
        lowerFull: normalize(`${name} ${desc}`)
      });
    }
    return out;
  }

  function isInlineExpanded(el) {
    if (!el) return false;
    const ariaExp = el.getAttribute?.("aria-expanded");
    if (ariaExp === "false") return false;

    const children = getInlineChildItems(el);
    if (children.length === 0) return false;

    if (ariaExp === "true" || el.classList?.contains("expanded")) {
      return true;
    }

    const box = el.querySelector?.(".expand-content");
    if (box && box.getBoundingClientRect().height >= 24) return true;
    return false;
  }

  async function waitForInlineChildrenVisible(triggerEl, maxMs = 700) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      if (isInlineExpanded(triggerEl)) {
        await wait(140);
        return true;
      }
      await wait(50);
    }
    return isInlineExpanded(triggerEl);
  }

  async function ensureInlineExpanded(triggerEl) {
    if (isInlineExpanded(triggerEl)) return true;

    triggerEl.click();
    if (await waitForInlineChildrenVisible(triggerEl, 700)) return true;

    const contentEl = triggerEl.querySelector?.(":scope > gem-menu-item-content");
    if (contentEl && triggerEl.getAttribute?.("aria-expanded") !== "true") {
      contentEl.click();
      if (await waitForInlineChildrenVisible(triggerEl, 700)) return true;
    }

    if (triggerEl.getAttribute?.("aria-expanded") !== "true") {
      simulateClick(contentEl || triggerEl);
      return await waitForInlineChildrenVisible(triggerEl, 700);
    }

    return isInlineExpanded(triggerEl);
  }

  async function clickInlineRadioOption(el, expectedSubNorm) {
    try {
      el.scrollIntoView({ block: "nearest" });
    } catch (_) {}

    const isApplied = () => {
      if (!document.contains(el)) return true;
      if (el.getAttribute("aria-checked") === "true" || el.classList.contains("selected")) return true;
      const btn = findModelPickerButton();
      if (btn && expectedSubNorm && getCleanButtonText(btn).split(/\s+/).includes(expectedSubNorm)) {
        return true;
      }
      return false;
    };

    el.click();
    await wait(250);
    if (isApplied()) return true;

    const contentEl = el.querySelector?.(":scope > gem-menu-item-content");
    if (contentEl) {
      contentEl.click();
      await wait(250);
      if (isApplied()) return true;
    }

    simulateClick(contentEl || el);
    await wait(250);
    return isApplied();
  }

  function containerHasExpectedItem(containers, pickerBtn, expectedName) {
    const items = extractMenuItemsFromContainers(containers, pickerBtn);
    if (items.length === 0) return false;
    if (expectedName) {
      const exp = stripParens(expectedName);
      if (items.some((i) => i.lowerName === exp || i.lowerName.includes(exp) || i.lowerFull.includes(exp))) {
        return true;
      }
    }
    if (dynamicState.models?.length > 0) {
      const knownNames = dynamicState.models.map((m) => stripParens(m.name));
      if (items.some((i) => knownNames.some((kn) => kn && (i.lowerName === kn || i.lowerName.includes(kn))))) {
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

    const waitForNewMenu = async (maxMs = 1000) => {
      const start = Date.now();
      while (Date.now() - start < maxMs) {
        const current = getOpenMenuContainers();
        const fresh = current.filter((c) => !existingSet.has(c));
        if (fresh.length > 0 && extractMenuItemsFromContainers(fresh, pickerBtn).length > 0) {
          await wait(200);
          return true;
        }
        if (current.length > 0 && containerHasExpectedItem(current, pickerBtn, expectedName)) {
          await wait(200);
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
    if (await waitForNewMenu(1000)) return true;

    simulateClick(pickerBtn);
    if (await waitForNewMenu(1000)) return true;

    pickerBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
    if (await waitForNewMenu(700)) return true;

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

  function hasSubmenuIndicator(el) {
    if (isInlineExpandable(el)) return true;

    const hasPopup = el.getAttribute("aria-haspopup");
    if (
      hasPopup === "true" ||
      hasPopup === "menu" ||
      hasPopup === "listbox" ||
      el.hasAttribute("aria-expanded") ||
      el.classList.contains("mat-mdc-menu-trigger") ||
      el.classList.contains("mat-menu-trigger") ||
      (el.hasAttribute("data-radix-collection-item") && hasPopup && hasPopup !== "false")
    ) {
      return true;
    }

    const matIcons = Array.from(el.querySelectorAll("mat-icon, gem-icon, [fonticon]"));
    for (const ic of matIcons) {
      const iconName = normalize((ic.getAttribute("fonticon") || "") + " " + (ic.textContent || ""));
      if (
        iconName.includes("chevron_right") ||
        iconName.includes("arrow_right") ||
        iconName.includes("navigate_next") ||
        iconName.includes("keyboard_arrow_right") ||
        iconName.includes("expand_more") ||
        iconName.includes("expand_less")
      ) {
        return true;
      }
    }

    return false;
  }

  function extractItemLabelAndDesc(el, ignoredTokens) {
    const headerScope = el.querySelector?.(":scope > gem-menu-item-content") || el;
    const labelEl = headerScope.querySelector?.(".label");
    if (labelEl) {
      const name = (labelEl.textContent || "").replace(/\s+/g, " ").trim();
      const subEl = headerScope.querySelector?.(".sublabel");
      const desc = (subEl?.textContent || "").replace(/\s+/g, " ").trim();
      if (name) {
        return { name, desc, cleanLines: desc ? [name, desc] : [name] };
      }
    }

    const rawLines = (headerScope.innerText || "")
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean);

    const cleanLines = rawLines.filter((l) => !ignoredTokens.has(normalize(l)));
    if (cleanLines.length === 0) return null;

    return {
      name: cleanLines[0],
      desc: cleanLines.slice(1).join(" - "),
      cleanLines
    };
  }

  function extractMenuItemsFromContainers(containers, pickerBtn, excludeNamesSet = null, options = {}) {
    const includeExpandContent = Boolean(options.includeExpandContent);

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
      "keyboard_arrow_right", "expand_more", "expand_less", "keyboard_arrow_down"
    ]);

    const seen = new Set();
    const extracted = [];

    for (const root of containers) {
      const items = Array.from(
        root.querySelectorAll(
          "gem-menu-item, button, [role='menuitem'], [role='menuitemradio'], [role='option'], mat-option, .mat-mdc-menu-item, [mat-menu-item]"
        )
      );

      for (const el of items) {
        if (el === pickerBtn || el.closest("#ai-router-hud")) continue;
        if (!includeExpandContent && el.closest(".expand-content")) continue;

        const expandable = isInlineExpandable(el);
        if (!expandable && el.querySelector("[role='menuitem'], [role='menuitemradio'], [role='option']")) {
          continue;
        }

        const r = el.getBoundingClientRect();
        if (r.width < 24 || r.height < 16 || (!expandable && r.height > 150)) continue;

        const isDisabled =
          el.disabled ||
          el.getAttribute("aria-disabled") === "true" ||
          el.classList.contains("mat-mdc-menu-item-disabled");
        if (isDisabled) continue;

        const parsed = extractItemLabelAndDesc(el, ignoredTokens);
        if (!parsed) continue;

        const { name, desc, cleanLines } = parsed;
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
            isSubmenuTrigger: expandable || hasSubmenuIndicator(el)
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

  async function openPopupSubmenuContainers(triggerEl, beforeContainersSet) {
    const getFresh = () => getOpenMenuContainers().filter((c) => !beforeContainersSet.has(c));

    simulateHover(triggerEl);
    await wait(320);
    let fresh = getFresh();
    if (fresh.length > 0) return fresh;

    triggerEl.click();
    await wait(320);
    fresh = getFresh();
    if (fresh.length > 0) return fresh;

    const inner = triggerEl.querySelector?.(":scope > gem-menu-item-content");
    if (inner) {
      inner.click();
      await wait(300);
      fresh = getFresh();
      if (fresh.length > 0) return fresh;
    }

    simulateClick(inner || triggerEl);
    await wait(300);
    return getFresh();
  }

  async function openSubmenuAndCaptureNewItems(triggerEl, parentNamesSet, pickerBtn) {
    if (isInlineExpandable(triggerEl)) {
      await ensureInlineExpanded(triggerEl);
      return getInlineChildItems(triggerEl).filter(
        (c) => !parentNamesSet || !parentNamesSet.has(c.lowerName)
      );
    }

    const beforeContainers = new Set(getOpenMenuContainers());
    const newContainers = await openPopupSubmenuContainers(triggerEl, beforeContainers);

    if (newContainers.length > 0) {
      return extractMenuItemsFromContainers(newContainers, pickerBtn, parentNamesSet);
    }
    return extractMenuItemsFromContainers(getOpenMenuContainers(), pickerBtn, parentNamesSet);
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
    const primarySub = subOptions && subOptions.length > 0 && subOptions[0].options?.length ? subOptions[0] : null;

    const pickSub = (tier) => {
      if (!primarySub) return { sub_group: null, sub_option: null };
      const opts = primarySub.options;
      const idx = getTierIndex(tier, opts.length);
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
      return {
        mapping: sanitizeMapping(resp.mapping, models, subOptions),
        source: resp.source || "llm"
      };
    }
    return {
      mapping: buildLocalFallbackMapping(models, subOptions),
      source: "offline"
    };
  }

  function formatEntryLabel(entry) {
    if (!entry?.model) return "-";
    const cap = dynamicState.capabilities?.[stripParens(entry.model)];
    if (cap && cap.hasSub === false) return entry.model;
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
          capabilities: {},
          source: "local",
          updatedAt: Date.now()
        };
        setStatus("Ready (Think toggle mode) ✓");
        showDetectedSummary();
        return;
      }
      setStatus("Model picker not found (click ↻)");
      return;
    }

    console.log(`[AI Router ${ROUTER_VERSION}] Model picker detected: "${getCleanButtonText(pickerBtn)}"`);

    if (!force && dynamicState.mapping && dynamicState.models.length > 0) {
      const age = Date.now() - (dynamicState.updatedAt || 0);
      const currentTxt = getCleanButtonText(pickerBtn);
      const pickerStillKnown = dynamicState.models.some((m) => modelMatchesPickerText(m, currentTxt));
      if (age < CACHE_TTL_MS && pickerStillKnown) {
        const subCount = (dynamicState.subOptions || []).reduce((a, g) => a + (g.options?.length || 0), 0);
        setStatus(`Ready (${dynamicState.models.length} models${subCount ? `, ${subCount} sub-opts` : ""}) ✓`);
        showDetectedSummary();
        return;
      }
    }

    isScanning = true;
    setStatus(`Scanning ${PLATFORM} models...`);

    let scraped = { models: [], subOptions: [] };
    try {
      document.documentElement.classList.add("ai-router-silent-scan");
      scraped = await scrapeFullMenuHierarchy(pickerBtn);
    } finally {
      await closeAllMenus(pickerBtn);
      await wait(60);
      document.documentElement.classList.remove("ai-router-silent-scan");
    }

    console.log(`[AI Router ${ROUTER_VERSION}] Scraped ${PLATFORM}:`, scraped);

    if (scraped.models.length === 0) {
      isScanning = false;
      setStatus("Could not read models (click ↻)");
      return;
    }

    const subCount = scraped.subOptions.reduce((a, g) => a + g.options.length, 0);
    setStatus(`AI mapping ${scraped.models.length} models${subCount ? ` & ${subCount} sub-opts` : ""}...`);
    const { mapping, source } = await mapModelsWithAI(scraped.models, scraped.subOptions);

    if (mapping) {
      dynamicState = {
        mapping: sanitizeMapping(mapping, scraped.models, scraped.subOptions),
        models: scraped.models,
        subOptions: scraped.subOptions,
        capabilities: {},
        source,
        updatedAt: Date.now()
      };
      saveDynamicState();

      const tag = source === "llm" ? "AI" : "Local";
      setStatus(`Mapped ${scraped.models.length} models${subCount ? ` + ${subCount} sub-opts` : ""} (${tag}) ✓`);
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
      const modelKey = stripParens(entry.model);
      const cap = dynamicState.capabilities?.[modelKey];
      const allowSub = !(cap && cap.hasSub === false);
      const subGroup = allowSub ? entry.sub_group || cap?.group || null : null;
      const subOption = allowSub ? entry.sub_option || null : null;
      return {
        modelName: entry.model,
        parentMenu: entry.parent_menu || null,
        subGroup,
        subOption,
        label: formatEntryLabel({ model: entry.model, sub_option: subOption })
      };
    }

    return {
      modelName: "",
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
    if (!target.modelName) return false;

    const currentLabel = getCleanButtonText(pickerBtn);
    const targetNorm = stripParens(target.modelName);

    const detectedCurrent = detectCurrentModelFromPicker(currentLabel);
    if (detectedCurrent) {
      return stripParens(detectedCurrent) !== targetNorm;
    }
    return !currentLabel.includes(targetNorm);
  }

  function needsSubOptionSwitch(tier) {
    checkRouteChange();
    const target = getTierTargets(tier);
    if (!target.modelName) return false;

    const modelKey = stripParens(target.modelName);
    const cap = dynamicState.capabilities?.[modelKey];
    if (cap && cap.hasSub === false) return false;

    const expectedTierKey = `${modelKey}::${tier}`;
    if (lastAppliedSubKey === expectedTierKey && !needsModelSwitch(tier)) return false;

    if (target.subOption) {
      const pickerBtn = findModelPickerButton();
      const currentLabel = getCleanButtonText(pickerBtn);
      const targetSubNorm = normalize(target.subOption);
      const labelWords = currentLabel.split(/\s+/);
      if (labelWords.includes(targetSubNorm) && !needsModelSwitch(tier)) return false;
    }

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

  function matchSingleCandidate(targetNorm, items, siblingNames = []) {
    if (!targetNorm) return null;

    const longerSiblings = siblingNames
      .map((s) => stripParens(s))
      .filter((s) => s && s !== targetNorm && s.includes(targetNorm));

    const exact = items.find((i) => i.lowerName === targetNorm || stripParens(i.name) === targetNorm);
    if (exact) return exact.el;

    const starts = items.find(
      (i) =>
        (i.lowerName.startsWith(targetNorm) || stripParens(i.name).startsWith(targetNorm)) &&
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
        !longerSiblings.some((other) => i.lowerName.includes(other))
    );
    return fullMatch ? fullMatch.el : null;
  }

  function matchItemFromList(targetName, items, siblingNames = []) {
    const rawNorm = normalize(targetName);
    const hit = matchSingleCandidate(rawNorm, items, siblingNames);
    if (hit) return hit;

    const baseNorm = stripParens(targetName);
    if (baseNorm && baseNorm !== rawNorm) {
      return matchSingleCandidate(baseNorm, items, siblingNames);
    }
    return null;
  }

  function findOptionElementByName(targetName, containers, pickerBtn, siblingNames = [], options = {}) {
    const items = extractMenuItemsFromContainers(containers, pickerBtn, null, options);
    const hit = matchItemFromList(targetName, items, siblingNames);
    if (hit) return hit;

    const cdkRoot = document.querySelector(".cdk-overlay-container");
    if (cdkRoot) {
      const fallbackItems = extractMenuItemsFromContainers([cdkRoot], pickerBtn, null, options);
      const fallbackHit = matchItemFromList(targetName, fallbackItems, siblingNames);
      if (fallbackHit) return fallbackHit;
    }

    return null;
  }

  async function selectFromNestedMenu(parentMenuName, childName, pickerBtn, siblingNames) {
    const livePicker = findModelPickerButton() || pickerBtn;
    const opened = await openModelMenu(livePicker, parentMenuName);
    if (!opened) return { ok: false, supported: true };

    const rootContainers = getOpenMenuContainers();
    const parentEl = findOptionElementByName(parentMenuName, rootContainers, livePicker);

    if (!parentEl) {
      await closeAllMenus(livePicker);
      return { ok: false, supported: false };
    }

    // Inline accordion submenu
    if (isInlineExpandable(parentEl)) {
      const expanded = await ensureInlineExpanded(parentEl);
      if (!expanded) {
        await closeAllMenus(livePicker);
        return { ok: false, supported: false };
      }

      const childItems = getInlineChildItems(parentEl);
      if (childItems.length === 0) {
        await closeAllMenus(livePicker);
        return { ok: false, supported: false };
      }

      const childEl = matchItemFromList(childName, childItems, siblingNames);
      if (childEl) {
        if (childEl.getAttribute("aria-checked") === "true" || childEl.classList.contains("selected")) {
          await closeAllMenus(livePicker);
          return { ok: true, supported: true, chosenName: childName, groupName: parentMenuName };
        }
        const ok = await clickInlineRadioOption(childEl, normalize(childName));
        await wait(160);
        await closeAllMenus(findModelPickerButton() || livePicker);
        return { ok, supported: true, chosenName: childName, groupName: parentMenuName };
      }

      await closeAllMenus(livePicker);
      return { ok: false, supported: true };
    }

    // Standard hover / popup submenu
    const beforeContainers = new Set(rootContainers);
    const subContainers = await openPopupSubmenuContainers(parentEl, beforeContainers);
    const searchContainers = subContainers.length > 0 ? subContainers : getOpenMenuContainers();
    const childEl = findOptionElementByName(childName, searchContainers, livePicker, siblingNames);

    if (childEl) {
      if (childEl.getAttribute("aria-checked") === "true" || childEl.classList.contains("selected")) {
        await closeAllMenus(livePicker);
        return { ok: true, supported: true, chosenName: childName, groupName: parentMenuName };
      }
      await clickMenuOption(childEl);
      await wait(160);
      await closeAllMenus(findModelPickerButton() || livePicker);
      return { ok: true, supported: true, chosenName: childName, groupName: parentMenuName };
    }

    await closeAllMenus(livePicker);
    return { ok: false, supported: true };
  }

  async function selectDynamicSubOptionByTier(tier, pickerBtn) {
    const livePicker = findModelPickerButton() || pickerBtn;
    const opened = await openModelMenu(livePicker);
    if (!opened) return { ok: false, supported: true };
    await wait(160);

    const rootContainers = getOpenMenuContainers();
    const rootItems = extractMenuItemsFromContainers(rootContainers, livePicker);
    const rootNamesSet = new Set(rootItems.map((i) => i.lowerName));
    const triggers = rootItems.filter((i) => i.isSubmenuTrigger);

    if (triggers.length === 0) {
      await closeAllMenus(livePicker);
      return { ok: false, supported: false };
    }

    for (const trig of triggers) {
      const childItems = await openSubmenuAndCaptureNewItems(trig.el, rootNamesSet, livePicker);
      if (childItems.length === 0) continue;

      if (!isEffortOrSettingSubmenu(trig.name, childItems) && !isInlineExpandable(trig.el)) {
        continue;
      }

      const idx = getTierIndex(tier, childItems.length);
      const chosen = childItems[idx];
      if (!chosen) continue;

      let ok = false;
      if (chosen.el.getAttribute("aria-checked") === "true" || chosen.el.classList.contains("selected")) {
        ok = true;
      } else if (isInlineExpandable(trig.el)) {
        ok = await clickInlineRadioOption(chosen.el, normalize(chosen.name));
      } else {
        await clickMenuOption(chosen.el);
        ok = true;
      }

      await wait(160);
      await closeAllMenus(findModelPickerButton() || livePicker);

      return {
        ok,
        supported: true,
        groupName: trig.name,
        chosenName: chosen.name,
        allOptions: childItems.map((c) => ({ name: c.name, desc: c.desc }))
      };
    }

    await closeAllMenus(livePicker);
    return { ok: false, supported: false };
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

    if (!target.modelName) {
      setStatus("Models not mapped yet (click ↻)");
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
    console.log(`[AI Router ${ROUTER_VERSION}] Switching from "${getCleanButtonText(pickerBtn)}" -> "${target.label}"`);

    const allModelNames = (dynamicState.models || []).map((m) => m.name);
    let failReason = "";

    try {
      let modelSwitchedOk = !needsModelSwitch(tier);

      if (needsModelSwitch(tier)) {
        if (target.parentMenu) {
          const nestedRes = await selectFromNestedMenu(
            target.parentMenu,
            target.modelName,
            pickerBtn,
            allModelNames
          );
          modelSwitchedOk = nestedRes.ok;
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

        if (modelSwitchedOk) {
          await waitForMenuClosed(550);
          await waitForPickerModelUpdate(target.modelName, 950);
          await wait(180);
          console.log(
            `[AI Router ${ROUTER_VERSION}] Main model switched -> picker now: "${getCleanButtonText(findModelPickerButton())}"`
          );
        }
      }

      if (modelSwitchedOk && needsSubOptionSwitch(tier)) {
        const refreshedPicker = findModelPickerButton() || pickerBtn;
        let subRes = null;

        if (target.subGroup && target.subOption) {
          const groupObj = (dynamicState.subOptions || []).find(
            (g) => normalize(g.group) === normalize(target.subGroup)
          );
          const siblingOpts = groupObj ? groupObj.options.map((o) => o.name) : [];
          subRes = await selectFromNestedMenu(
            target.subGroup,
            target.subOption,
            refreshedPicker,
            siblingOpts
          );
        }

        if (!subRes || !subRes.ok) {
          subRes = await selectDynamicSubOptionByTier(tier, refreshedPicker);
        }

        const modelKey = stripParens(target.modelName);
        if (!dynamicState.capabilities) dynamicState.capabilities = {};

        if (!subRes.supported) {
          dynamicState.capabilities[modelKey] = { hasSub: false };
          saveDynamicState();
          setStatus(`Switched to ${target.modelName} ✓`);
        } else if (subRes.ok) {
          dynamicState.capabilities[modelKey] = {
            hasSub: true,
            group: subRes.groupName || target.subGroup || null
          };
          if (subRes.allOptions?.length && subRes.groupName) {
            const exists = (dynamicState.subOptions || []).some(
              (g) => normalize(g.group) === normalize(subRes.groupName)
            );
            if (!exists) {
              dynamicState.subOptions = [
                ...(dynamicState.subOptions || []),
                { group: subRes.groupName, options: subRes.allOptions }
              ];
            }
          }
          saveDynamicState();
          lastAppliedSubKey = `${modelKey}::${tier}`;
          console.log(
            `[AI Router ${ROUTER_VERSION}] Dynamic sub-option -> "${subRes.chosenName}" (tier=${tier}), picker: "${getCleanButtonText(findModelPickerButton())}"`
          );
          setStatus(`Switched to ${target.modelName} • ${subRes.chosenName} ✓`);
        } else {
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

      const finished = sawActivity && !generating && stableTicks >= 2;
      const fallbackDone = !sawActivity && elapsed >= 20000;
      const maxReached = elapsed >= 90000;

      if (finished || fallbackDone || maxReached) {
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
      const rawText = getPromptText(root).trim();
      const effectiveText = rawText || (hasAttachedMedia() ? "Check this attached screenshot" : "");
      if (!effectiveText) return;

      if (autoSwitchEnabled) {
        e.preventDefault();
        e.stopImmediatePropagation();
        await handleAutoSend(root, effectiveText);
      } else {
        updateUI(effectiveText);
        recordSubmission(lastTier, effectiveText);
      }
    }
  }, true);

  document.addEventListener("click", async (e) => {
    if (Date.now() < bypassUntil || isSwitching || isScanning) return;
    const sendBtn = e.target.closest(
      "button[data-testid='send-button'], button.send-button, button[aria-label*='Send' i], button[aria-label*='Submit' i]"
    );
    if (!sendBtn || sendBtn.closest("#ai-router-hud")) return;

    const inputEl = findActiveInput();
    const rawText = getPromptText(inputEl).trim();
    const effectiveText = rawText || (hasAttachedMedia() ? "Check this attached screenshot" : "");
    if (!effectiveText) return;

    if (autoSwitchEnabled) {
      e.preventDefault();
      e.stopImmediatePropagation();
      await handleAutoSend(inputEl, effectiveText);
    } else {
      updateUI(effectiveText);
      recordSubmission(lastTier, effectiveText);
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