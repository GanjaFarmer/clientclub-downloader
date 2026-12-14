// site-config.js
// Centralized configuration for ClientClub extension: brand colors and service endpoints

(function () {
  const SiteConfig = {
    SITE_NAME: "ClientClub",
    POPUP_TITLE: "ClientClub Video Downloader",
    activationHeading: "Get started in seconds",
    activationTitle: "Activate ClientClub Video Downloader",
    // Auth (SERP OTP + entitlements via https://auth.serp.co)
    AUTH: {
      baseUrl: "https://auth.serp.co",
      entitlement: "clientclub-downloader",
      storagePrefix: "clientclub-downloader",
      requiresCode: true
    },
    // Service/config values
    WORKER_URL: "https://ghl-check-license-worker-v2.farleythecoder.workers.dev",
    GUMROAD_PRODUCT_ID: "DZSfWhkbzpWRm8Rbtt5qMg==",
    GH_LICENSE_ID: "JDgGQZJ2U0Grs6br5XRn",
    // Public product page for "Buy Product Key" link
    PRODUCT_URL: "https://serp.ly/clientclub-downloader?utm_source=extension&utm_medium=in_app&utm_campaign=clientclub-downloader",
    // Popup update notifier (GitHub releases)
    UPDATE_CHECK: {
      enabled: true,
      provider: "serp-store",
      productSlug: "clientclub-downloader",
      repoOwner: "serpapps",
      repoName: "clientclub-downloader",
      checkIntervalMs: 6 * 60 * 60 * 1000,
      requestTimeoutMs: 8000,
      releaseApiUrl: "https://serp.store/api/extensions/latest/clientclub-downloader",
      releasePageUrl: "https://serp.store/account/products",
      fallbackApiUrl: "https://api.github.com/repos/serpapps/clientclub-downloader/releases/latest",
      fallbackPageUrl: "https://github.com/serpapps/clientclub-downloader/releases/latest"
    },
    // Logging level: 'none' | 'error' | 'warn' | 'log' | 'debug'
    LOG_LEVEL: "debug",
    // Mirror content/popup logs into background console
    LOG_MIRROR_TO_BG: true,
    // Entitlement aliases accepted for activation
    AUTH_ENTITLEMENT_ALIASES: [],
    // Brand colors used across popup and in-page UI
    COLORS: {
      brandAccent: "#0E55ED",
      brandAccentHover: "#205bd8ff",
      bgDark: "#1b1b1b",
      bgDarker: "#2a2a2a",
      borderDark: "#333",
      inputBorder: "#555",
      textPrimary: "#ffffff",
      textMuted: "#999999",
      textSubtle: "#cccccc",
      success: "#4caf50",
      error: "#f44336",
      info: "#2196f3",
      lightBg: "#ffffff",
      lightBorder: "#e9ecef",
      lightMutedText: "#6c757d",
      lightPanelBg: "#f8f9fa",
      lightMutedText2: "#95a5a6",
      darkTextStrong: "#2c3e50"
    },
  };

  function toCssVarName(colorKey = "") {
    return String(colorKey)
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .replace(/_/g, "-")
      .toLowerCase();
  }

  function applyThemeVariables(doc = typeof document !== "undefined" ? document : null, colors = SiteConfig.COLORS, styleId = "site-theme-vars") {
    if (!doc) return;
    try {
      if (doc.getElementById(styleId)) return;
      const styleElement = doc.createElement("style");
      styleElement.id = styleId;
      const cssVars = Object.entries(colors || {})
        .filter(([, value]) => value !== undefined && value !== null && String(value) !== "")
        .map(([key, value]) => `--${toCssVarName(key)}:${String(value)};`)
        .join("\n        ");
      styleElement.textContent = `:root{\n        ${cssVars}\n      }`;
      (doc.head || doc.documentElement).appendChild(styleElement);
    } catch {}
  }

  try { globalThis.SiteConfig = SiteConfig; } catch {}

  // Compatibility for auth/* scripts (used by auth.js + auth-ui.js)
  try {
    SiteConfig.AUTH_BASE_URL = SiteConfig.AUTH && SiteConfig.AUTH.baseUrl;
    SiteConfig.AUTH_ENTITLEMENT = SiteConfig.AUTH && SiteConfig.AUTH.entitlement;
    SiteConfig.AUTH_STORAGE_PREFIX = SiteConfig.AUTH && SiteConfig.AUTH.storagePrefix;
    SiteConfig.AUTH_ENTITLEMENT_ALIASES = Array.isArray(SiteConfig.AUTH_ENTITLEMENT_ALIASES)
      ? [...new Set(SiteConfig.AUTH_ENTITLEMENT_ALIASES.map((item) => String(item).trim()).filter(Boolean))]
      : [];
  } catch {}

  try { if (typeof document !== "undefined") applyThemeVariables(document, SiteConfig.COLORS, "serp-auth-theme-vars"); } catch {}
  try { globalThis.applySiteThemeVariables = applyThemeVariables; } catch {}
  try { globalThis.applySkoolThemeVariables = applyThemeVariables; } catch {}
  try { applyThemeVariables(); } catch {}
})();
