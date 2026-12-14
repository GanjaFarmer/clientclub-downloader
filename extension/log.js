const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 90 };
const MAP = { none: 'silent', error: 'error', warn: 'warn', log: 'info', info: 'info', debug: 'debug' };

function resolveLevel() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.sLogger && typeof globalThis.sLogger.getLevel === 'function') {
      const lvl = globalThis.sLogger.getLevel();
      if (lvl) return String(lvl).toLowerCase();
    }
  } catch (_) {}

  try {
    if (typeof globalThis !== 'undefined' && globalThis.SiteConfig && globalThis.SiteConfig.LOG_LEVEL) {
      const lvl = MAP[String(globalThis.SiteConfig.LOG_LEVEL).toLowerCase()];
      if (lvl) return lvl;
    }
  } catch (_) {}

  try {
    if (typeof globalThis !== 'undefined' && globalThis.SERP_LOG_LEVEL) {
      const lvl = String(globalThis.SERP_LOG_LEVEL).toLowerCase();
      if (lvl in LEVELS) return lvl;
    }
  } catch (_) {}

  return 'error';
}

function isDebugEnabled() {
  return resolveLevel() === 'debug';
}

export function logDebug(...args) {
  if (!isDebugEnabled()) return;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.sLogger && typeof globalThis.sLogger.debug === 'function') {
      globalThis.sLogger.debug(...args);
      return;
    }
  } catch (_) {}

  try {
    console.debug(...args);
  } catch (_) {}
}

export { isDebugEnabled };
