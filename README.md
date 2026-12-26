# ⚡ AI Model Router — Smart Auto-Switcher

A **zero-setup Chrome extension** that automatically routes your **Gemini** and **ChatGPT** prompts to the right AI model tier (**SIMPLE**, **MEDIUM**, or **HIGH**) in real time — supporting **English, Sinhala, and Singlish**.

![Version](https://img.shields.io/badge/version-2.4.0-blue)
![Manifest](https://img.shields.io/badge/Manifest-V3-green)
![Cloudflare Workers](https://img.shields.io/badge/Proxy-Cloudflare%20Workers-orange)
![License](https://img.shields.io/badge/License-MIT-lightgrey)

![AI Model Router HUD](assets/hud-demo.png)

## ✨ Features

- **⚡ Zero-Setup Cloud AI:** Works out of the box via a Cloudflare Worker proxy — no API key required.
- **🌐 Multilingual Intent Routing:** Understands prompt complexity in **English**, **Sinhala (සිංහල)**, and **Singlish**.
- **🤖 Auto-Switch on Send:** Maps available models into 3 tiers:
  - `SIMPLE` — Greetings, casual chat, quick facts
  - `MEDIUM` — Explanations, comparisons, summaries, emails
  - `HIGH` — Code generation, debugging, math, system design
- **📊 Live Gemini Usage Meter:** Displays current and weekly Gemini usage limits inside the popup and HUD.
- **🔑 Optional Custom API Key:** Power users can enter their own free [Groq API key](https://console.groq.com/keys) under **Advanced** settings.
- **🛡️ Graceful Fallback:** Falls back smoothly to local classification if API rate limits are reached.

## 🏗️ Architecture

    Chrome Extension (HUD & Model Switcher)
            │
            ▼
    Cloudflare Worker Proxy (Zero-Setup API)
            │
            ▼
    Groq LLM Classifier  ──(Fallback)──►  Local Rule Classifier

*(Users who add a custom Groq key bypass the proxy and call the Groq API directly.)*

## 📦 Installation (Load Unpacked)

1. Download **`AI-Model-Router-v2.4.0.zip`** from the [Releases](../../releases) page (or clone this repo and use the `chrome-extension/` folder).
2. Extract the `.zip` file to a folder.
3. Open Chrome and navigate to `chrome://extensions`.
4. Enable **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select the extracted folder (containing `manifest.json`).
6. Open [Gemini](https://gemini.google.com) or [ChatGPT](https://chatgpt.com) and start chatting — **Auto-Switch** is enabled by default.

## ⚙️ Optional: Custom Groq API Key

1. Click the **⚡ AI Model Router** icon in the Chrome toolbar.
2. Expand **⚙ Advanced: Use your own Groq key (Optional)**.
3. Paste your `gsk_...` key and click **Save**.
4. Leave the field empty and click **Save** anytime to switch back to **Zero-Setup Cloud AI**.

## 📁 Project Structure

    multilingual-ai-router/
    ├── chrome-extension/
    │   ├── manifest.json       # Manifest V3 config
    │   ├── background.js       # Cloud proxy & Groq router service worker
    │   ├── classifier.js       # Local fallback intent classifier
    │   ├── content.js          # HUD overlay, prompt watcher & UI switcher
    │   ├── popup.html          # Extension popup interface
    │   ├── popup.js            # Popup controls, stats & usage meter
    │   ├── styles.css          # HUD styling
    │   └── icons/              # 16px, 48px, 128px extension icons
    ├── app/                    # Python backend router & utilities
    ├── dashboard/              # Monitoring / dashboard files
    ├── assets/                 # README preview screenshots
    ├── .env.example            # Environment variable template
    ├── .gitignore              # Git ignore rules
    ├── LICENSE                 # MIT License
    ├── README.md               # Project documentation
    └── requirements.txt        # Python dependencies

## 🔒 Privacy & Security

- No prompt history or API keys are hardcoded in the extension.
- Custom Groq keys (if provided) are stored locally in `chrome.storage.local`.
- Prompts are only sent to the classifier proxy to determine the complexity tier (`SIMPLE` / `MEDIUM` / `HIGH`).

## 📄 License

This project is licensed under the [MIT License](LICENSE).

## 👨‍💻 Author

**Kethaka Chalakshana**  
Built with JavaScript (Chrome Manifest V3), Cloudflare Workers, and Groq API.