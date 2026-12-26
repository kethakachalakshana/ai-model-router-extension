document.addEventListener("DOMContentLoaded", () => {
  const autoCb = document.getElementById("popup-auto-cb");
  const keyInput = document.getElementById("groq-key-input");
  const saveKeyBtn = document.getElementById("save-key-btn");
  const keyStatus = document.getElementById("key-status");
  const aiModePill = document.getElementById("ai-mode-pill");

  const toggleHudBtn = document.getElementById("toggle-hud-btn");
  const rescanBtn = document.getElementById("rescan-btn");
  const resetBtn = document.getElementById("reset-stats-btn");
  const syncUsageBtn = document.getElementById("sync-usage-btn");

  const totalEl = document.getElementById("total-count");
  const simpleEl = document.getElementById("stat-simple");
  const mediumEl = document.getElementById("stat-medium");
  const highEl = document.getElementById("stat-high");
  const usageBody = document.getElementById("usage-body");

  function colorForPct(pct) {
    return pct >= 85 ? "#ef4444" : pct >= 60 ? "#f59e0b" : "#10b981";
  }

  function renderKeyStatus(key) {
    if (key && key.trim()) {
      keyStatus.textContent = "✓ Custom Groq Key Active";
      keyStatus.style.color = "#60a5fa";
      if (aiModePill) {
        aiModePill.textContent = "🔑 Custom Key";
        aiModePill.style.color = "#60a5fa";
        aiModePill.style.background = "rgba(96, 165, 250, 0.14)";
      }
    } else {
      keyStatus.textContent = "Using Zero-Setup Cloud AI";
      keyStatus.style.color = "#34d399";
      if (aiModePill) {
        aiModePill.textContent = "⚡ Cloud AI Active";
        aiModePill.style.color = "#34d399";
        aiModePill.style.background = "rgba(52, 211, 153, 0.14)";
      }
    }
  }

  function renderRealUsage(u) {
    if (!u || u.unsupported || typeof u.currentPct !== "number") {
      usageBody.innerHTML = `<span style="color:#9ca3af;">${
        u?.unsupported ? "Free Gemini plan (no usage meter)." : "Open Gemini to sync usage."
      }</span>`;
      return;
    }

    const currColor = colorForPct(u.currentPct);
    const hasWeekly = typeof u.weeklyPct === "number";
    const weekColor = hasWeekly ? colorForPct(u.weeklyPct) : "#10b981";
    const mins = Math.max(0, Math.floor((Date.now() - (u.updatedAt || Date.now())) / 60000));
    const syncedStr = mins === 0 ? "just now" : `${mins}m ago`;

    usageBody.innerHTML = `
      <div class="usage-line">
        <span>Current usage</span>
        <b style="color:${currColor};">${u.currentPct}%</b>
      </div>
      <div class="mini-track">
        <div class="mini-fill" style="width:${Math.min(100, u.currentPct)}%; background:${currColor};"></div>
      </div>
      ${u.currentReset ? `<div class="usage-sub">${u.currentReset}</div>` : ""}
      ${
        hasWeekly
          ? `
        <div class="usage-line" style="margin-top:7px;">
          <span>Weekly limit</span>
          <b style="color:${weekColor};">${u.weeklyPct}%</b>
        </div>
        <div class="mini-track">
          <div class="mini-fill" style="width:${Math.min(100, u.weeklyPct)}%; background:${weekColor};"></div>
        </div>
        ${u.weeklyReset ? `<div class="usage-sub">${u.weeklyReset}</div>` : ""}
      `
          : ""
      }
      <div class="usage-sub" style="margin-top:5px;">Synced: ${syncedStr}</div>
    `;
  }

  function renderStats(stats) {
    const s = stats || { total: 0, simple: 0, medium: 0, high: 0 };
    totalEl.textContent = `${s.total || 0} prompts`;
    simpleEl.textContent = s.simple || 0;
    mediumEl.textContent = s.medium || 0;
    highEl.textContent = s.high || 0;
  }

  function updateHudButton(visible) {
    toggleHudBtn.textContent = visible ? "Hide HUD" : "Show HUD";
    toggleHudBtn.className = visible ? "btn-muted" : "btn-primary";
  }

  function sendToActiveTab(payload) {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      if (!tabId) return;
      chrome.tabs.sendMessage(tabId, payload, () => {
        void chrome.runtime.lastError;
      });
    });
  }

  chrome.storage.local.get(["autoSwitch", "hudVisible", "stats", "realGeminiUsage", "groqApiKey"], (res) => {
    autoCb.checked = res.autoSwitch !== false;
    if (res.groqApiKey) keyInput.value = res.groqApiKey;
    renderKeyStatus(res.groqApiKey);
    updateHudButton(res.hudVisible !== false);
    renderStats(res.stats);
    renderRealUsage(res.realGeminiUsage);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.realGeminiUsage) {
      renderRealUsage(changes.realGeminiUsage.newValue);
    }
  });

  saveKeyBtn.addEventListener("click", () => {
    const val = keyInput.value.trim();
    chrome.storage.local.set({ groqApiKey: val }, () => {
      renderKeyStatus(val);
      saveKeyBtn.textContent = val ? "Saved!" : "Cloud AI!";
      setTimeout(() => {
        saveKeyBtn.textContent = "Save";
      }, 1000);
    });
  });

  autoCb.addEventListener("change", (e) => {
    chrome.storage.local.set({ autoSwitch: e.target.checked });
  });

  syncUsageBtn.addEventListener("click", () => {
    syncUsageBtn.textContent = "...";
    chrome.storage.local.get(["realGeminiUsage"], (res) => {
      const url = res.realGeminiUsage?.usageUrl || "https://gemini.google.com/usage";
      chrome.runtime.sendMessage({ action: "syncGeminiUsage", url }, () => {
        void chrome.runtime.lastError;
        setTimeout(() => {
          syncUsageBtn.textContent = "↻ Sync";
        }, 1500);
      });
    });
  });

  toggleHudBtn.addEventListener("click", () => {
    chrome.storage.local.get(["hudVisible"], (res) => {
      const nextVisible = !(res.hudVisible !== false);
      chrome.storage.local.set({ hudVisible: nextVisible, hudMinimized: false });
      updateHudButton(nextVisible);
      sendToActiveTab({ action: "setHudVisible", visible: nextVisible });
    });
  });

  rescanBtn.addEventListener("click", () => {
    sendToActiveTab({ action: "triggerRescan" });
    rescanBtn.textContent = "Scanning...";
    setTimeout(() => {
      rescanBtn.textContent = "↻ Scan";
    }, 1000);
  });

  resetBtn.addEventListener("click", () => {
    const emptyStats = { total: 0, simple: 0, medium: 0, high: 0 };
    chrome.storage.local.set({ stats: emptyStats }, () => renderStats(emptyStats));
  });
});