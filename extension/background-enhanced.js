// =================================================================================

function stableTrialIntentValue(value) {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim();
  }
  return '';
}

function hashTrialIntentKey(input) {
  const text = String(input || 'download');
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function collectTrialIntentParts(value, parts = []) {
  if (!value || parts.length >= 8) return parts;
  if (typeof value === 'string') {
    parts.push(value);
    return parts;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 4)) collectTrialIntentParts(item, parts);
    return parts;
  }
  if (typeof value !== 'object') return parts;
  const keys = [
    'assetKey', 'downloadIntentId', 'videoId', 'id', 'postId', 'mediaId', 'itemId',
    'url', 'downloadUrl', 'videoUrl', 'src', 'permalink', 'pageUrl', 'title', 'filename', 'fileName',
  ];
  for (const key of keys) {
    const part = stableTrialIntentValue(value[key]);
    if (part) parts.push(part);
    if (parts.length >= 8) return parts;
  }
  for (const key of ['asset', 'videoInfo', 'embedInfo', 'selectedFormat', 'format', 'playlistVideo']) {
    if (value[key]) collectTrialIntentParts(value[key], parts);
    if (parts.length >= 8) return parts;
  }
  return parts;
}

// Authorization is never cached or shared between executions: every execution builds a fresh
// context (with its own downloadIntentId) and calls the auth boundary. assetKey only describes
// the asset; it must never be used as a client-side authorization grant.
function buildTrialDownloadAccessContext(...sources) {
  const parts = [];
  for (const source of sources) collectTrialIntentParts(source, parts);
  const rawKey = parts.filter(Boolean).join('|').slice(0, 1000) || ('download|' + Date.now());
  const assetKey = 'asset:' + hashTrialIntentKey(rawKey);
  return {
    downloadIntentId: 'intent:' + assetKey + ':' + Date.now().toString(36) + ':' + Math.random().toString(36).slice(2, 8),
    assetKey,
    operationType: 'download',
    metadata: { source: 'extension-background' },
    // The detector's provider name (videoInfo / embedInfo .platform) for the download funnel's source
    // field; Auth maps it to a slug and the site's own player to "native". Never sent to /trial/*.
    downloadSource:
      sources
        .map((s) => (s && typeof s === 'object' ? s.platform || s.videoInfo?.platform || s.video?.platform || s.embedInfo?.platform : null))
        .find((value) => typeof value === 'string' && value.trim()) || null,
  };
}

async function ensureTrialDownloadAccess(...sources) {
  const context = buildTrialDownloadAccessContext(...sources);
  if (globalThis.Auth?.ensureDownloadAccess) {
    return await globalThis.Auth.ensureDownloadAccess(withTrialReservation(context));
  }
  if (globalThis.Auth?.checkActivationStatus) {
    const status = await globalThis.Auth.checkActivationStatus();
    if (!status?.isActivated) throw new Error('Please sign in to continue.');
    return { ok: true, mode: status?.mode || null, remaining: status?.remaining ?? null, ...context };
  }
  throw new Error('Auth is not available.');
}
// MAIN BACKGROUND SCRIPT - REFACTORED
// =================================================================================

import './site-config.js';
import './logger.js';
import './auth.js';
try {
  if (!globalThis.__serpAuthListenerInstalled) {
    globalThis.__serpAuthListenerInstalled = true;
    globalThis.Auth?.registerAuthMessageListener?.();
  }
} catch (_) {}
const logger = globalThis.sLogger;
const sc = globalThis.SiteConfig || {};
try {
  const map = { none: 'silent', error: 'error', warn: 'warn', log: 'info', info: 'info', debug: 'debug' };
  const lvl = map[String(sc.LOG_LEVEL || '').toLowerCase()] || undefined;
  if (lvl) logger.setLevel(lvl);
} catch (_) {}
const SITE_NAME = sc.SITE_NAME || 'ClientClub';
try { logger.setPrefix(SITE_NAME.toUpperCase()); } catch (_) {}

function normalizeDownloadLabel(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function isWeakDownloadLabel(value) {
  const normalized = normalizeDownloadLabel(value).toLowerCase();
  if (!normalized) return true;
  if ([
    'unknown',
    'unknown video',
    'unknown download',
    'active download',
    'download',
    'video',
    'ghl video',
  ].includes(normalized)) {
    return true;
  }
  return normalized.startsWith('video from ');
}

function extractDownloadLabelFromStatus(status) {
  const normalized = normalizeDownloadLabel(status);
  const match = normalized.match(/^(queued|starting|completed|cancelled|canceled|failed)\s*:\s*(.+)$/i);
  return match ? normalizeDownloadLabel(match[2]) : '';
}

function chooseDownloadLabel(...candidates) {
  let fallback = '';
  for (const candidate of candidates) {
    const normalized = normalizeDownloadLabel(candidate);
    if (!normalized) continue;
    if (!fallback) fallback = normalized;
    if (!isWeakDownloadLabel(normalized)) {
      return normalized;
    }
  }
  return fallback;
}

// Track which tabs have passed the ClientClub content-script guard
const activeClientClubTabs = new Set();

try {
  chrome.tabs.onRemoved.addListener((tabId) => {
    activeClientClubTabs.delete(tabId);
  });
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'loading') {
      activeClientClubTabs.delete(tabId);
    }
  });
} catch (_) {}
import { set, get, remove } from "./indexed-db.js";
import { LoomHandler } from "./handlers/loom-handler.js";
import { VimeoHandler } from "./handlers/vimeo-handler.js";
import { GoHighLevelHandler } from "./handlers/gohighlevel-handler.js";
import { WistiaHandler } from "./handlers/wistia-handler.js";
import { YouTubeHandler } from "./handlers/youtube-handler.js";
import { CircleHandler } from "./handlers/circle-handler.js";
import { DownloadTaskRegistry, ACTIVE_DOWNLOAD_ERROR, MISSING_ASSET_KEY_ERROR } from "./download-manager/download-task-registry.js";
import { createTrialReservationTracker, withTrialReservation } from "./trial-reservation.js";

logger.info(" Universal Video Downloader Background Script Starting...");

// =================================================================================
// GLOBAL STATE & CONFIGURATION
// =================================================================================

// Blocked domains guard: prevent any runtime behavior on Skool or Circle in Kajabi extension
const BLOCKED_HOST_PATTERNS = [
  /(^|\.)skool\.com$/i,
  /(^|\.)video\.skool\.com$/i,
  /(^|\.)circle\.so$/i,
  /(^|\.)circle\.com$/i,
];

function isBlockedUrl(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return false;
    return BLOCKED_HOST_PATTERNS.some((rx) => rx.test(u.hostname));
  } catch (_) {
    return false;
  }
}

// Heuristic: determine if the current tab looks like a ClientClub/HighLevel page
async function isClientClubActiveTab(sender) {
  try {
    // Prefer explicit sender.tab when available; otherwise, query active tab
    let tab = sender && sender.tab ? sender.tab : null;
    if (!tab) {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = tabs && tabs[0] ? tabs[0] : null;
    }
    if (!tab || !tab.id || !tab.url) return { allowed: false, tab: null };

    if (activeClientClubTabs.has(tab.id)) {
      return { allowed: true, tab };
    }

    // Quick hostname allowlist (covers known deployments)
    try {
      const h = new URL(tab.url).hostname;
      if (
        /(^|\.)clientclub\.net$/i.test(h) ||
        /(^|\.)mykajabi\.com$/i.test(h) || // some ClientClub sites embed Kajabi
        /(^|\.)gohighlevel\.com$/i.test(h)
      ) {
        return { allowed: true, tab };
      }
    } catch (_) {}

    // Inspect DOM markers using executeScript (no dependency on our content script)
    try {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: false },
        func: () => {
          try {
            const hasMeta = !!document.querySelector('meta[name="x-cp-build-version"]');
            const hasId = !!document.getElementById('clientportal-siteCustomHeader');
            const hasAsset = !!document.querySelector('script[src*="clientclub.net"], link[href*="clientclub.net"]');
            return { hasMeta, hasId, hasAsset };
          } catch (e) {
            return { error: true };
          }
        },
      });
      if (result && (result.hasMeta || result.hasId || result.hasAsset)) {
        activeClientClubTabs.add(tab.id);
        return { allowed: true, tab };
      }
    } catch (_) {}

    return { allowed: false, tab };
  } catch (_) {
    return { allowed: false, tab: null };
  }
}

let offscreenCreated = false;
let offscreenProcessingQueue = []; // Queue for processing tasks
let offscreenBusy = false; // Track if offscreen is currently processing
let offscreenIdleTimer = null; // Idle timer for offscreen teardown

const OFFSCREEN_IDLE_TIMEOUT_MS = 25000; // Keep document alive just under SW idle window

// Enhanced concurrent download tracking
const maxConcurrentDownloads = 1; // ClientClub HLS hosts rate-limit aggressively; serialize jobs for reliability
const downloadTaskRegistry = new DownloadTaskRegistry({ maxConcurrent: maxConcurrentDownloads });
// Settles serp-auth trial reservations on Chrome's own download outcome (trial-reservation.js).
const trialReservationTracker = createTrialReservationTracker();
trialReservationTracker.observeRegistry(downloadTaskRegistry);
const cancelledOffscreenRequestIds = new Set();
// [YT-TRIAL-COMMIT-20261108] Offscreen request ids are the queue download id plus a step suffix
// (`<id>_merge`, `<id>_merge_hls`, `<id>_save_progressive`); the saved file belongs to <id>.
function offscreenRequestOwnerId(requestId) {
  if (!requestId || typeof requestId !== 'string') return null;
  if (downloadTaskRegistry.get(requestId)) return requestId;
  const match = requestId.match(/^(.+?)_(?:merge_hls|merge|save_progressive)$/);
  return match && downloadTaskRegistry.get(match[1]) ? match[1] : null;
}

// On startup, proactively prune stale entries from chrome.storage to avoid ghost downloads
async function pruneGlobalDownloadStateNow() {
  try {
    const state = await getPersistedDownloadState();
    const prunedDownloads = pruneDownloadEntries(state.downloads);
    const changed = Object.keys(prunedDownloads).length !== Object.keys(state.downloads || {}).length;
    if (changed) {
      await persistDownloadState({
        ...state,
        downloads: prunedDownloads
      });
      logger.info(` Pruned stale download entries from storage (kept ${Object.keys(prunedDownloads).length})`);
    }
  } catch (e) {
    logger.warn(' Failed to prune global download state on startup:', e?.message || e);
  }
}

// Run the pruning shortly after service worker starts
setTimeout(() => { pruneGlobalDownloadStateNow(); }, 500);

// MV3 can stop the service worker in the middle of a download; the job (and its reservation) is gone
// with it, but its row stays in downloadManagerGlobalState, so the side panel kept a ghost "1 active ...
// 30%" row across reloads and the on-page button never got an answer (live: SW stopped at 12 s, no file,
// no error, ghost row on every later page). A worker that just started owns no job, so every persisted
// non-terminal row it does not own is an interrupted job: tell the page (button + panel) and the popup,
// then drop the row.
const DOWNLOAD_INTERRUPTED_MESSAGE = 'Download interrupted \u2014 try again.';

async function serpFailOrphanedDownloads({ storageKey, isOwned, isTerminal, storageArea, tabsApi, runtimeApi, onOrphans = null, removeDelayMs = 3000, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const stored = await storageArea.get([storageKey]);
  const state = stored && stored[storageKey] && typeof stored[storageKey] === 'object' ? stored[storageKey] : null;
  const downloads = state && state.downloads && typeof state.downloads === 'object' ? state.downloads : {};
  const orphans = [];
  for (const [id, info] of Object.entries(downloads)) {
    if (!info || typeof info !== 'object') continue;
    if (isTerminal(info)) continue;
    if (isOwned(id)) continue;
    orphans.push({ id, info });
  }
  if (!orphans.length) return [];
  if (typeof onOrphans === 'function') { try { onOrphans(orphans.map((o) => o.id)); } catch (_) {} }

  let tabs = [];
  try { tabs = await tabsApi.query({}); } catch (_) { tabs = []; }
  const hostOf = (value) => { try { return new URL(String(value || '')).hostname; } catch (_) { return ''; } };
  for (const { id, info } of orphans) {
    const host = hostOf(info.pageUrl);
    const label = String(info.title || info.filename || 'Download');
    for (const tab of tabs) {
      if (!tab || !Number.isInteger(tab.id) || !/^https?:/i.test(String(tab.url || ''))) continue;
      if (host && hostOf(tab.url) !== host) continue;
      try {
        await Promise.resolve(tabsApi.sendMessage(tab.id, {
          action: 'showDownloadProgress',
          downloadId: id,
          filename: label,
          downloaded: 0,
          total: 0,
          progress: Number(info.progress) || 0,
          status: `Failed: ${DOWNLOAD_INTERRUPTED_MESSAGE}`,
        })).catch(() => {});
      } catch (_) {}
      if (info.ghlRequestId) {
        try {
          await Promise.resolve(tabsApi.sendMessage(tab.id, {
            action: 'ghlDownloadResult',
            requestId: String(info.ghlRequestId),
            downloadId: id,
            ok: false,
            cancelled: false,
            error: DOWNLOAD_INTERRUPTED_MESSAGE,
          })).catch(() => {});
        } catch (_) {}
      }
    }
  }
  try { await Promise.resolve(runtimeApi.sendMessage({ type: 'DOWNLOAD_ERROR', error: DOWNLOAD_INTERRUPTED_MESSAGE })).catch(() => {}); } catch (_) {}

  // Let the panel show the failure briefly, then remove the rows for good (a later start repeats this
  // if the worker is stopped again before it gets here).
  if (removeDelayMs > 0) await wait(removeDelayMs);
  const latest = await storageArea.get([storageKey]);
  const current = latest && latest[storageKey] && typeof latest[storageKey] === 'object' ? latest[storageKey] : { downloads: {} };
  const kept = { ...(current.downloads || {}) };
  for (const { id } of orphans) {
    if (!isOwned(id)) delete kept[id];
  }
  await storageArea.set({ [storageKey]: { ...current, downloads: kept, lastUpdate: Date.now() } });
  return orphans.map((o) => o.id);
}

// Outcomes of jobs this worker finished, so the page's status check can tell "finished/failed" apart
// from "this worker never heard of it" (= interrupted by a restart).
const recentDownloadOutcomes = new Map();
function rememberDownloadOutcome(downloadId, outcome) {
  if (!downloadId) return;
  recentDownloadOutcomes.set(downloadId, { ...outcome, at: Date.now() });
  while (recentDownloadOutcomes.size > 50) recentDownloadOutcomes.delete(recentDownloadOutcomes.keys().next().value);
}

function serpGhlDownloadStatus(downloadId, registry, outcomes) {
  const id = String(downloadId || '');
  const entry = id ? registry.get(id) : null;
  if (entry) {
    return {
      success: true,
      state: entry.status === 'queued' ? 'queued' : 'active',
      percent: entry.progress?.percentage ?? null,
      status: entry.progress?.status || '',
    };
  }
  const outcome = id ? outcomes.get(id) : null;
  if (outcome) {
    return { success: true, state: outcome.ok ? 'done' : (outcome.cancelled ? 'cancelled' : 'failed'), error: outcome.error || null };
  }
  return { success: true, state: 'unknown', error: DOWNLOAD_INTERRUPTED_MESSAGE };
}

function handleGhlDownloadStatus(request, sender, sendResponse) {
  sendResponse?.(serpGhlDownloadStatus(request?.downloadId, downloadTaskRegistry, recentDownloadOutcomes));
}

async function failOrphanedDownloadsOnStartup() {
  try {
    const failed = await serpFailOrphanedDownloads({
      storageKey: DOWNLOAD_STATE_KEY,
      isOwned: (id) => !!downloadTaskRegistry.get(id),
      // Terminal regardless of a linger window: a job that finished just before the restart is done.
      isTerminal: (info) => (
        info.isCompleted === true ||
        info.isCancelled === true ||
        (typeof info.progress === 'number' && info.progress >= 100) ||
        looksExplicitCancelOrFail(info.status) ||
        /\bcompleted?\b/i.test(String(info.status || ''))
      ),
      storageArea: chrome.storage.local,
      tabsApi: chrome.tabs,
      runtimeApi: chrome.runtime,
      onOrphans: (ids) => {
        for (const id of ids) interruptedDownloadIds.add(id);
        downloadStateCache = null;
      },
    });
    if (failed.length) {
      downloadStateCache = null;
      logger.warn(` Marked ${failed.length} download(s) interrupted by a service-worker restart as failed`);
    }
  } catch (e) {
    logger.warn(' Failed to clear interrupted downloads on startup:', e?.message || e);
  }
}

// Runs once per service-worker start (this module is evaluated once per worker instance), after the
// module has finished evaluating.
Promise.resolve().then(() => failOrphanedDownloadsOnStartup());

// Enhanced progress tracking for multiple downloads
let currentDownloadProgress = {
  percentage: 0,
  status: "",
  speed: "",
  activeDownloads: [],
  queueInfo: { queued: 0, downloading: 0, cancelled: 0, total: 0, maxConcurrent: maxConcurrentDownloads }
};
// Throttle state writes to storage to prevent event storms across tabs
const __dm_lastStorageSync = new Map(); // downloadId -> { t: timestamp, p: percentage, s: status }

const DOWNLOAD_STATE_KEY = 'downloadManagerGlobalState';
// Rows of jobs a previous service-worker instance owned (see failOrphanedDownloadsOnStartup); never
// written back to storage by this instance.
const interruptedDownloadIds = new Set();
let downloadStateCache = null; // Cached copy of persisted state
const DEFAULT_LINGER_MS = 2000; // default linger for successful completions

function deepClone(value) {
  if (value === undefined || value === null) {
    return value;
  }
  try {
    if (typeof structuredClone === 'function') {
      return structuredClone(value);
    }
  } catch (_) {
    // Ignore and fallback to JSON copy
  }
  return JSON.parse(JSON.stringify(value));
}

function sanitizeDownloadState(raw) {
  const base = (raw && typeof raw === 'object') ? raw : {};
  const downloads = {};
  if (base.downloads && typeof base.downloads === 'object') {
    for (const [id, info] of Object.entries(base.downloads)) {
      if (info && typeof info === 'object') {
        downloads[id] = { ...info };
      }
    }
  }

  return {
    downloads,
    isCollapsed: !!base.isCollapsed,
    lastUpdate: typeof base.lastUpdate === 'number' ? base.lastUpdate : Date.now()
  };
}

async function getPersistedDownloadState() {
  if (!downloadStateCache) {
    const result = await chrome.storage.local.get([DOWNLOAD_STATE_KEY]);
    downloadStateCache = sanitizeDownloadState(result[DOWNLOAD_STATE_KEY]);
  }
  return deepClone(downloadStateCache);
}

async function persistDownloadState(nextState) {
  // Preserve latest collapsed preference from storage to avoid clobbering
  // user actions from content scripts.
  try {
    const current = await chrome.storage.local.get([DOWNLOAD_STATE_KEY]);
    const prev = sanitizeDownloadState(current[DOWNLOAD_STATE_KEY]);
    const merged = {
      downloads: nextState && nextState.downloads ? nextState.downloads : prev.downloads,
      // Always carry forward the stored collapsed state unless explicitly changed
      isCollapsed: prev.isCollapsed,
      lastUpdate: Date.now()
    };
    downloadStateCache = merged;
    await chrome.storage.local.set({ [DOWNLOAD_STATE_KEY]: merged });
    return deepClone(merged);
  } catch (e) {
    // Fallback to prior behavior if anything goes wrong
    const sanitized = sanitizeDownloadState({ ...nextState, lastUpdate: Date.now() });
    downloadStateCache = sanitized;
    await chrome.storage.local.set({ [DOWNLOAD_STATE_KEY]: sanitized });
    return deepClone(sanitized);
  }
}

function isStaleDownloadEntry(info) {
  if (!info || typeof info !== 'object') return true;
  const status = String(info.status || '').toLowerCase();
  // Respect a linger window for terminal states
  if (typeof info.lingerUntil === 'number' && Date.now() < info.lingerUntil) {
    return false;
  }
  return (
    info.isCompleted === true ||
    info.isCancelled === true ||
    (info.progress >= 100) ||
    status.includes('cancelled') ||
    status.includes('canceled') ||
    status.includes('failed') ||
    status.includes('error') ||
    status.includes('interrupted')
  );
}

function looksExplicitCancelOrFail(statusLower) {
  const s = String(statusLower || '').toLowerCase();
  return (
    s.includes('cancelled') ||
    s.includes('canceled') ||
    s.includes('failed') ||
    s.includes('error') ||
    s.includes('interrupted')
  );
}

function pruneDownloadEntries(downloads, retainIds = new Set()) {
  const pruned = {};
  for (const [id, info] of Object.entries(downloads || {})) {
    if (interruptedDownloadIds.has(id) && !retainIds.has(id)) continue;
    if (retainIds.has(id) || !isStaleDownloadEntry(info)) {
      pruned[id] = info;
    }
  }
  return pruned;
}

// =================================================================================
// CORE UTILITIES
// =================================================================================

/**
 * Creates the offscreen document for media processing (FastStream) if it doesn't already exist.
 * This function should only be called from within the processing queue.
 */
function resetOffscreenIdleTimer() {
  if (offscreenIdleTimer) {
    clearTimeout(offscreenIdleTimer);
    offscreenIdleTimer = null;
  }
}

function scheduleOffscreenIdleClose() {
  resetOffscreenIdleTimer();
  offscreenIdleTimer = setTimeout(() => {
    offscreenIdleTimer = null;
    closeOffscreenDocument();
  }, OFFSCREEN_IDLE_TIMEOUT_MS);
}

async function createOffscreenDocument() {
  // If already created, just return
  if (offscreenCreated) {
    logger.info(" Offscreen document already exists");
    return;
  }
  
  logger.info(" Creating offscreen document...");

  await new Promise(async (resolve, reject) => {
    const timeout = setTimeout(() => {
      chrome.runtime.onMessage.removeListener(listener);
      reject(
        new Error("Offscreen document creation timed out after 30 seconds.")
      );
    }, 30000);

    const listener = (message) => {
      if (message.type === "FASTSTREAM_OFFSCREEN_READY") {
        clearTimeout(timeout);
        chrome.runtime.onMessage.removeListener(listener);
        offscreenCreated = true;
        logger.info(" Offscreen document is ready.");
        resolve();
      } else if (message.type === "OFFSCREEN_ERROR") {
        clearTimeout(timeout);
        chrome.runtime.onMessage.removeListener(listener);
        logger.error(" Offscreen document failed to load:", message.error);
        reject(new Error(`Offscreen document error: ${message.error.message}`));
      }
    };

    chrome.runtime.onMessage.addListener(listener);

    try {
      await chrome.offscreen.createDocument({
        url: "offscreen-faststream.html",
        reasons: ["WORKERS"],
        justification:
          "FastStream HLS2MP4 converter needs to run in a separate worker process.",
      });
      console.log(" New offscreen document created, waiting for ready signal...");
    } catch (error) {
      if (error.message && error.message.includes('Only a single offscreen')) {
        console.log(" Offscreen document already exists - reusing existing instance");
        offscreenCreated = true;
        clearTimeout(timeout);
        chrome.runtime.onMessage.removeListener(listener);
        resolve();
        return;
      }
      clearTimeout(timeout);
      chrome.runtime.onMessage.removeListener(listener);
      console.error(" Failed to create offscreen document:", error);
      reject(error);
    }
  });
}

/**
 * Closes the offscreen document if it exists and no processing is queued.
 */
async function closeOffscreenDocument() {
  resetOffscreenIdleTimer();
  // Don't close if there are queued processing tasks
  if (offscreenProcessingQueue.length > 0 || offscreenBusy) {
    console.log(" Offscreen document has queued processing, not closing");
    return;
  }
  
  if (!offscreenCreated) return;

  try {
    await chrome.offscreen.closeDocument();
    offscreenCreated = false;
    console.log(" Offscreen document closed");
  } catch (error) {
    console.warn(" Error closing offscreen document:", error);
  }
}

/**
 * Queues a processing task to run in the offscreen document
 * Downloads can happen concurrently, but processing is sequential
 */
async function queueOffscreenProcessing(processingTask) {
  return new Promise((resolve, reject) => {
    const taskWrapper = {
      task: processingTask,
      resolve,
      reject,
      timestamp: Date.now()
    };

    resetOffscreenIdleTimer();
    offscreenProcessingQueue.push(taskWrapper);
    console.log(` Queued processing task (queue length: ${offscreenProcessingQueue.length})`);
    
    // Start processing if not busy
    if (!offscreenBusy) {
      processOffscreenQueue();
    }
  });
}

/**
 * Processes the next item in the offscreen processing queue
 */
async function processOffscreenQueue() {
  if (offscreenBusy || offscreenProcessingQueue.length === 0) {
    return;
  }
  
  offscreenBusy = true;
  const taskWrapper = offscreenProcessingQueue.shift();
  
  console.log(` Starting offscreen processing (${offscreenProcessingQueue.length} remaining)`);
  
  try {
    // Ensure offscreen document exists
    await createOffscreenDocument();
    
    // Execute the processing task
    const result = await taskWrapper.task();
    
    console.log(` Offscreen processing completed`);
    taskWrapper.resolve(result);
    
  } catch (error) {
    console.error(` Offscreen processing failed:`, error);
    taskWrapper.reject(error);
  } finally {
    offscreenBusy = false;
    
    // Process next item in queue
    if (offscreenProcessingQueue.length > 0) {
      console.log(` Processing next queued task`);
      Promise.resolve().then(() => processOffscreenQueue());
    } else {
      console.log(` Processing queue empty, scheduling offscreen teardown`);
      scheduleOffscreenIdleClose();
    }
  }
}

/**
 * Updates the global download state in chrome.storage for cross-tab synchronization
 */
function isTerminalUpdate(snapshot = {}) {
  return isStaleDownloadEntry(snapshot);
}

async function updateGlobalDownloadState(downloadId, updates) {
  try {
    const state = await getPersistedDownloadState();
    const downloads = pruneDownloadEntries(state.downloads);

    // Get download info from registry for filename fallback
    const entry = downloadTaskRegistry.get(downloadId);
    const downloadInfo = entry ? entry.videoInfo : null;

    const existing = downloads[downloadId] || {};
    const resolvedLabel = chooseDownloadLabel(
      updates?.filename,
      updates?.title,
      entry?.filename,
      entry?.progress?.title,
      downloadInfo?.title,
      existing.filename,
      existing.title,
      extractDownloadLabelFromStatus(updates?.status),
      extractDownloadLabelFromStatus(existing.status)
    );
    const candidate = {
      id: downloadId,
      filename: resolvedLabel || 'Unknown',
      title: resolvedLabel || existing.title || '',
      progress: 0,
      status: 'Starting...',
      startTime: existing.startTime || Date.now(),
      isCompleted: false,
      isCancelled: false,
      downloaded: 0,
      total: 0,
      speed: '',
      ...existing,
      ...updates,
      lastUpdate: Date.now()
    };
    candidate.filename = chooseDownloadLabel(
      candidate.filename,
      candidate.title,
      entry?.filename,
      entry?.progress?.title,
      downloadInfo?.title,
      extractDownloadLabelFromStatus(candidate.status)
    ) || 'Unknown';
    candidate.title = chooseDownloadLabel(
      candidate.title,
      candidate.filename,
      entry?.filename,
      entry?.progress?.title,
      downloadInfo?.title
    ) || candidate.filename;

    // Where the job came from, so a worker that restarts can tell that page the job was interrupted.
    if (downloadInfo) {
      if (!candidate.pageUrl && downloadInfo.pageUrl) candidate.pageUrl = downloadInfo.pageUrl;
      if (!candidate.ghlRequestId && downloadInfo.ghlRequestId) candidate.ghlRequestId = downloadInfo.ghlRequestId;
      if (!Number.isInteger(candidate.sourceTabId) && Number.isInteger(downloadInfo.sourceTabId)) candidate.sourceTabId = downloadInfo.sourceTabId;
    }

    // Normalize linger settings (allow callers to pass lingerMs)
    if (typeof updates?.lingerMs === 'number' && updates.lingerMs > 0) {
      candidate.lingerUntil = Date.now() + updates.lingerMs;
    }

    if (isTerminalUpdate(candidate)) {
      // For explicit cancel/failure, remove immediately from storage
      if (looksExplicitCancelOrFail(candidate.status)) {
        delete downloads[downloadId];
        await persistDownloadState({ ...state, downloads });
        return;
      }

      // Otherwise, treat as successful completion and linger
      const lingerMs = (typeof updates?.lingerMs === 'number' && updates.lingerMs > 0)
        ? updates.lingerMs
        : DEFAULT_LINGER_MS;
      candidate.isCompleted = true;
      candidate.lingerUntil = Date.now() + lingerMs;
      downloads[downloadId] = candidate;
      await persistDownloadState({ ...state, downloads });
      return;
    }

    downloads[downloadId] = candidate;

    await persistDownloadState({
      ...state,
      downloads
    });

  } catch (error) {
    console.error('Failed to update global download state:', error);
  }
}

/**
 * Removes a download from global state
 */
async function removeFromGlobalDownloadState(downloadId) {
  try {
    const state = await getPersistedDownloadState();
    const downloads = pruneDownloadEntries(state.downloads);
    if (downloads && downloads[downloadId]) {
      delete downloads[downloadId];
      await persistDownloadState({
        ...state,
        downloads
      });
      console.log(` Removed from global state: ${downloadId}`);
    }
    
  } catch (error) {
    console.error('Failed to remove from global download state:', error);
  }
}

/**
 * Sends a progress update message to the popup and content script side panel.
 */
function sendProgressToPopup(percentage, status, speed = "", downloadId = null) {
  if (downloadId) {
    console.log(` [Progress] ${downloadId}: ${percentage}% - ${status} (${speed})`);
    const entry = downloadTaskRegistry.get(downloadId);
    const resolvedLabel = chooseDownloadLabel(
      entry?.filename,
      entry?.progress?.title,
      entry?.videoInfo?.title,
      extractDownloadLabelFromStatus(status)
    );
    if (entry && resolvedLabel) {
      entry.filename = resolvedLabel;
      if (entry.videoInfo) {
        entry.videoInfo = { ...entry.videoInfo, title: resolvedLabel };
      }
    }
    downloadTaskRegistry.updateProgress(downloadId, {
      percentage,
      status,
      speed,
      title: resolvedLabel || undefined,
    });

    // Throttle updates to storage: write if >400ms since last or >=1% change or status changed
    try {
      const now = Date.now();
      const last = __dm_lastStorageSync.get(downloadId) || { t: 0, p: -1, s: '' };
      const timeOk = (now - last.t) >= 400;
      const progressOk = Math.abs((percentage || 0) - (last.p || 0)) >= 1;
      const statusOk = (status || '') !== (last.s || '');
      if (timeOk || progressOk || statusOk) {
        updateGlobalDownloadState(downloadId, {
          filename: resolvedLabel || undefined,
          title: resolvedLabel || undefined,
          progress: percentage,
          status,
          speed,
          downloaded: 0, // TODO: add downloaded bytes when available
          total: 0,
        });
        __dm_lastStorageSync.set(downloadId, { t: now, p: percentage, s: status });
      }
    } catch (e) {
      // Best-effort; ignore throttling errors
    }
  } else {
    console.warn(` [Progress] No downloadId provided: ${percentage}% - ${status}`);
  }

  const queueStatus = getQueueStatus();
  const activeProgresses = downloadTaskRegistry.getProgressSnapshot();
  const avgPercentage = activeProgresses.length > 0
    ? activeProgresses.reduce((sum, item) => sum + (item.percentage || 0), 0) / activeProgresses.length
    : (typeof percentage === 'number' ? percentage : 0);

  const aggregatedStatus = queueStatus.downloading > 1 && status
    ? `${status} (${queueStatus.downloading} active, ${queueStatus.queued} queued)`
    : status;

  currentDownloadProgress = {
    percentage: avgPercentage,
    status: aggregatedStatus,
    speed,
    activeDownloads: activeProgresses,
    queueInfo: queueStatus,
  };

  try {
    chrome.runtime
      .sendMessage({
        type: "DOWNLOAD_PROGRESS",
        percentage: avgPercentage,
        status: aggregatedStatus,
        speed,
        activeDownloads: activeProgresses,
        queueInfo: queueStatus,
      })
      .catch(() => {
        // Ignore errors if popup is closed
      });
  } catch (e) {
    // Ignore errors if extension context is invalid
  }

  if (downloadId) {
    const entry = downloadTaskRegistry.get(downloadId);
    if (entry) {
      const resolvedLabel = chooseDownloadLabel(
        entry.filename,
        entry.progress?.title,
        entry.videoInfo?.title,
        extractDownloadLabelFromStatus(entry.progress?.status),
        extractDownloadLabelFromStatus(status)
      ) || "Unknown Video";
      sendProgressToContentScript(
        downloadId,
        resolvedLabel,
        0,
        0,
        entry.progress?.percentage ?? percentage,
        entry.progress?.status ?? status
      );
    }
  }
}

/**
 * Sends progress update to content script side panel
 */
async function sendCancelToContentScript(downloadId) {
  try {
    const tabs = await chrome.tabs.query({});
    let targetHost = null;
    try {
      const entry = downloadTaskRegistry.get(downloadId);
      const pageUrl = entry?.videoInfo?.pageUrl || entry?.videoInfo?.page_url || entry?.videoInfo?.url || null;
      if (pageUrl) targetHost = new URL(pageUrl).hostname;
    } catch (_) {}

    let sent = 0;
    for (const tab of tabs) {
      if (!tab.url || !/^https?:/i.test(tab.url)) continue;
      if (targetHost) {
        try {
          const tabHost = new URL(tab.url).hostname;
          if (tabHost !== targetHost) continue;
        } catch (_) { continue; }
      }
      try {
        await chrome.tabs.get(tab.id);
        await chrome.tabs.sendMessage(tab.id, { action: 'cancelDownload', downloadId });
        sent++;
      } catch (_) { /* ignore per-tab errors */ }
    }
    if (sent === 0) {
      console.warn(' No tabs received cancelDownload message');
    }
  } catch (error) {
    console.error(' Failed to broadcast cancel message:', error);
  }
}

async function sendProgressToContentScript(downloadId, filename, downloaded, total, progress, status) {
  try {
    const allTabs = await chrome.tabs.query({});

    // Try to target tabs matching the originating page's host
    let targetHost = null;
    try {
      const entry = downloadTaskRegistry.get(downloadId);
      const pageUrl = entry?.videoInfo?.pageUrl || entry?.videoInfo?.page_url || entry?.videoInfo?.url || null;
      if (pageUrl) targetHost = new URL(pageUrl).hostname;
    } catch (_) {}

    let successCount = 0;
    for (const tab of allTabs) {
      // Skip non-http(s) schemes
      if (!tab.url || !/^https?:/i.test(tab.url)) continue;
      if (targetHost) {
        try {
          const tabHost = new URL(tab.url).hostname;
          if (tabHost !== targetHost) continue;
        } catch (_) { continue; }
      }
      try {
        await chrome.tabs.get(tab.id);
        await chrome.tabs.sendMessage(tab.id, {
          action: 'showDownloadProgress',
          downloadId,
          filename,
          downloaded,
          total,
          progress,
          status
        });
        successCount++;
      } catch (error) {
        if (!error?.message?.includes('Could not establish connection') &&
            !error?.message?.includes('Receiving end does not exist')) {
          console.log(` Progress update failed for tab ${tab.id}:`, error.message);
        }
      }
    }

    if (successCount === 0) {
      console.log(' Progress update: No tabs accepted the message (panel may be hidden or script not injected yet)');
    }
  } catch (error) {
    console.error(' Error in sendProgressToContentScript:', error);
  }
}

/**
 * Gets the current video title for a download ID
 */
function getCurrentVideoTitle(downloadId) {
  const entry = downloadTaskRegistry.get(downloadId);
  return entry?.videoInfo?.title || null;
}

/**
 * Sends a download completion message to the popup.
 */
function sendDownloadComplete(status = "Download completed!") {
  currentDownloadProgress = { percentage: 100, status, speed: "" };
  
  console.log(` [Background] Sending download completion: ${status}`);
  
  try {
    // Send to popup
    chrome.runtime
      .sendMessage({
        type: "DOWNLOAD_COMPLETE",
        status,
      })
      .catch(() => {
        // Ignore errors if popup is closed
      });
  } catch (e) {
    // Ignore errors if extension context is invalid
  }
}

// =================================================================================
// CONCURRENT DOWNLOAD MANAGEMENT
// =================================================================================

/**
 * Generates a unique download ID
 */
function generateDownloadId() {
  return downloadTaskRegistry.generateId();
}

/**
 * Adds a video to the download queue
 */
function queueDownload(videoInfo, handler, handlerMethod = 'downloadVideo', downloadIdAwareUtils = null, downloadId = null, reservation = null) {
  const entry = downloadTaskRegistry.registerDownload({
    id: downloadId,
    videoInfo,
    handler,
    handlerMethod,
    utils: downloadIdAwareUtils,
    reservation,
  });

  cancelledOffscreenRequestIds.delete(entry.id);

  console.log(` Queued download: "${videoInfo.title}" (ID: ${entry.id})`);

  sendProgressToPopup(0, `Queued: ${videoInfo.title}`, "", entry.id);

  processDownloadQueue();

  return entry.id;
}

/**
 * Processes the download queue - starts downloads up to the concurrent limit
 */
async function processDownloadQueue() {
  const activeCount = downloadTaskRegistry.getActiveCount();
  const queuedItems = downloadTaskRegistry.getQueuedEntries();

  console.log(` Queue status: ${activeCount} active, ${queuedItems.length} queued (max: ${maxConcurrentDownloads})`);

  if (activeCount >= maxConcurrentDownloads) {
    console.log(" Max concurrent downloads reached, waiting for slots to open");
    return;
  }

  const slotsAvailable = Math.max(0, maxConcurrentDownloads - activeCount);
  const itemsToStart = queuedItems.slice(0, slotsAvailable);

  for (const item of itemsToStart) {
    startQueuedDownload(item);
  }
}

/**
 * Starts a specific queued download
 */
async function startQueuedDownload(entry) {
  if (!entry) return;

  const { id, videoInfo, handler, handlerMethod, utils } = entry;

  console.log(` Starting download: "${videoInfo.title}" (ID: ${id})`);

  const abortController = new AbortController();
  const activeEntry = downloadTaskRegistry.markActive(id, { abortController });

  sendProgressToPopup(0, `Starting: ${videoInfo.title}`, "", id);

  const downloadPromise = (async () => {
    const originalUtils = handler.utils;

    try {
      // Access is checked/consumed once per user action in handleDownloadVideo().
      if (utils) {
        console.log(` Restoring downloadIdAwareUtils for handler (ID: ${id})`);
        handler.utils = utils;
      } else {
        console.warn(` No stored utils found for download ${id}, using original utils`);
      }

      await handler[handlerMethod](videoInfo, abortController.signal);
      console.log(` Download completed: "${videoInfo.title}" (ID: ${id})`);
      return { success: true, id, title: videoInfo.title };
    } catch (error) {
      console.error(` Download failed: "${videoInfo.title}" (ID: ${id}):`, error);
      return { success: false, id, title: videoInfo.title, error: error.message, errorCode: error?.errorCode || globalThis.SerpFailureCode?.classifyDownloadFailure?.(error) || undefined };
    } finally {
      handler.utils = originalUtils;
      console.log(` Restored original utils for handler after completion (ID: ${id})`);
    }
  })();

  if (activeEntry) {
    activeEntry.promise = downloadPromise;
  }

  downloadPromise
    .then((result) => {
      handleDownloadCompletion(id, result);
    })
    .catch((error) => {
      console.error(` Unhandled error in download ${id}:`, error);
      handleDownloadCompletion(id, {
        success: false,
        id,
        title: videoInfo.title,
        error: error?.message || String(error),
      });
    });
}

/**
 * Handles download completion and cleanup
 */
function handleDownloadCompletion(downloadId, result) {
  const entry = downloadTaskRegistry.get(downloadId);
  const title = result.title || entry?.videoInfo?.title || 'Unknown download';

  console.log(` Cleaning up download: "${title}" (ID: ${downloadId})`);

  const wasCancelled = !!entry?.cancelled || entry?.status === 'cancelled';

  // Linger window for completed items (ms)
  const LINGER_MS = 2000;

  rememberDownloadOutcome(downloadId, {
    ok: !!result.success,
    cancelled: !result.success && (wasCancelled || !!(result.error && result.error.includes && result.error.includes('cancelled'))),
    error: result.success ? null : (result.error || 'The download failed. Try again.'),
  });

  if (result.success) {
    cancelledOffscreenRequestIds.delete(downloadId);
    downloadTaskRegistry.markCompleted(downloadId);
    void trialReservationTracker.settle(downloadId, 'succeeded');
    // First, persist a lingered completed state so followers don't instantly remove
    try { updateGlobalDownloadState(downloadId, { progress: 100, status: `Completed: ${title}`, isCompleted: true, lingerMs: LINGER_MS }); } catch (_) {}
    // Then, notify UIs
    sendProgressToPopup(100, `Completed: ${title}`, "", downloadId);
  } else if (wasCancelled || (result.error && result.error.includes && result.error.includes('cancelled'))) {
    console.log(` Download was cancelled (${downloadId}), suppressing failure toast`);
    downloadTaskRegistry.markCancelled(downloadId, result.error || 'cancelled');
    void trialReservationTracker.settle(downloadId, 'cancelled');
    sendProgressToPopup(0, `Cancelled: ${title}`, "", downloadId);
  } else {
    cancelledOffscreenRequestIds.delete(downloadId);
    downloadTaskRegistry.markFailed(downloadId, result.error || 'Unknown error');
    void trialReservationTracker.settle(downloadId, 'failed', result.errorCode || null);
    sendProgressToPopup(0, `Failed: ${title}`, "", downloadId);
  }

  downloadTaskRegistry.remove(downloadId);
  // Defer removal from global state to allow a brief linger in UI
  setTimeout(() => {
    try { removeFromGlobalDownloadState(downloadId); } catch (_) {}
  }, LINGER_MS);

  console.log(` Final cleanup completed for: "${title}" (ID: ${downloadId})`);

  processDownloadQueue();
}

/**
 * Cancels a specific download
 */
async function cancelDownload(downloadId) {
  if (downloadId) {
    cancelledOffscreenRequestIds.add(downloadId);
  }
  const entry = downloadTaskRegistry.get(downloadId);

  if (!entry) {
    console.warn(` Download not found for cancellation: ${downloadId}`);
    await sendCancelToContentScript(downloadId);
    sendProgressToContentScript(downloadId, "Download cancelled", 0, 0, 0, "cancelled");
    sendProgressToPopup(0, "Download cancelled", "", downloadId);
    removeFromGlobalDownloadState(downloadId);
    return false;
  }

  const { status, abortController } = entry;

  downloadTaskRegistry.markCancelled(downloadId, 'user');
  void trialReservationTracker.settle(downloadId, 'cancelled');

  if (status === 'downloading' && abortController) {
    try {
      abortController.abort();
      console.log(` Signalled cancellation for active download: ${downloadId}`);
    } catch (error) {
      console.warn(` Failed to abort controller for ${downloadId}:`, error?.message || error);
    }
  } else if (status === 'queued') {
    downloadTaskRegistry.updateProgress(downloadId, { percentage: 0, status: 'Cancelled' });
    downloadTaskRegistry.remove(downloadId);
  }

  if (entry.chromeDownloadIds && entry.chromeDownloadIds.size > 0) {
    for (const chromeId of entry.chromeDownloadIds) {
      try {
        chrome.downloads.cancel(chromeId, () => {
          if (chrome.runtime.lastError) {
            console.warn(` Failed to cancel Chrome download ${chromeId}: ${chrome.runtime.lastError.message}`);
          } else {
            console.log(` Cancelled Chrome download ${chromeId} for ${downloadId}`);
          }
        });
      } catch (error) {
        console.warn(` Error cancelling Chrome download ${chromeId}:`, error?.message || error);
      }
      downloadTaskRegistry.detachChromeDownload(chromeId);
      rejectPendingChromeDownload(chromeId, new Error('cancelled by user'));
    }
  }

  await sendCancelToContentScript(downloadId);
  sendProgressToContentScript(downloadId, "Download cancelled", 0, 0, 0, "cancelled");
  sendProgressToPopup(0, "Download cancelled", "", downloadId);
  removeFromGlobalDownloadState(downloadId);

  processDownloadQueue();

  return true;
}

/**
 * Cancels all downloads
 */
async function cancelAllDownloads() {
  console.log(" Cancelling all downloads...");

  const ids = Array.from(downloadTaskRegistry.entries(), ([id]) => id);
  await Promise.all(ids.map((id) => cancelDownload(id)));

  console.log(" All downloads have been signalled to cancel.");
}

/**
 * Gets the current download queue status
 */
function getQueueStatus() {
  return downloadTaskRegistry.getQueueSnapshot();
}

/**
 * Sends a download error message to the popup.
 */
function sendDownloadError(error) {
  currentDownloadProgress = {
    percentage: 0,
    status: `Error: ${error}`,
    speed: "",
  };
  try {
    chrome.runtime
      .sendMessage({
        type: "DOWNLOAD_ERROR",
        error,
      })
      .catch(() => {
        // Ignore errors if popup is closed
      });
  } catch (e) {
    // Ignore errors if extension context is invalid
  }
}

/**
 * Sends a download cancellation message to the popup.
 */
function sendDownloadCancelled(message = "Download cancelled by user") {
  currentDownloadProgress = {
    percentage: 0,
    status: "Download cancelled",
    speed: "",
  };
  try {
    chrome.runtime
      .sendMessage({
        type: "DOWNLOAD_CANCELLED",
        message,
      })
      .catch(() => {
        // Ignore errors if popup is closed
      });
  } catch (e) {
    // Ignore errors if extension context is invalid
  }
}

/**
 * Generates a browser-compatible UUID v4.
 */
const uuidv4 = () => {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    var r = (Math.random() * 16) | 0,
      v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};


/**
 * Polls chrome.downloads for progress updates until the download completes or fails.
 */
const pendingChromeDownloads = new Map();

function registerChromeDownloadPromise(chromeDownloadId, downloadId, abortSignal) {
  return new Promise((resolve, reject) => {
    if (!chromeDownloadId) {
      reject(new Error('Invalid chrome download id'));
      return;
    }

    const entry = {
      downloadId,
      abortSignal: null,
      abortListener: null,
    };

    const cleanup = () => {
      if (entry.abortSignal && entry.abortListener) {
        try {
          entry.abortSignal.removeEventListener('abort', entry.abortListener);
        } catch (_) {}
      }
      pendingChromeDownloads.delete(chromeDownloadId);
    };

    entry.resolve = (value) => {
      cleanup();
      resolve(value);
    };

    entry.reject = (error) => {
      cleanup();
      reject(error);
    };

    pendingChromeDownloads.set(chromeDownloadId, entry);

    if (abortSignal && typeof abortSignal.addEventListener === 'function') {
      entry.abortSignal = abortSignal;
      entry.abortListener = () => {
        try {
          chrome.downloads.cancel(chromeDownloadId, () => {});
        } catch (_) {}
        entry.reject(new Error('cancelled by user'));
      };
      try {
        abortSignal.addEventListener('abort', entry.abortListener, { once: true });
      } catch (_) {}
      if (abortSignal.aborted) {
        entry.abortListener();
      }
    }
  });
}

function resolvePendingChromeDownload(chromeDownloadId, value) {
  const pending = pendingChromeDownloads.get(chromeDownloadId);
  if (pending) {
    pending.resolve(value);
  }
}

function rejectPendingChromeDownload(chromeDownloadId, error) {
  const pending = pendingChromeDownloads.get(chromeDownloadId);
  if (pending) {
    pending.reject(error instanceof Error ? error : new Error(error || 'Download failed'));
  }
}

/**
 * Downloads a file directly using the chrome.downloads API, with a fetch/blob fallback.
 * IMPORTANT: Resolves only when the Chrome download actually completes to avoid UI flicker.
 */
async function downloadFile(url, fileName, downloadId = null, abortSignal = null) {
  console.log(` Starting direct download from: ${url}`);

  sendProgressToPopup(0, "Starting download...", "", downloadId);

  try {
    if (!abortSignal && downloadId) {
      abortSignal = downloadTaskRegistry.get(downloadId)?.abortController?.signal || null;
    }

    let directDownloadError = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        sendProgressToPopup(
          25,
          attempt === 1 ? "Initiating file download..." : "Retrying interrupted download...",
          "",
          downloadId
        );

        const chromeDownloadId = await new Promise((resolve, reject) => {
          chrome.downloads.download(
            { url, filename: fileName, saveAs: true },
            (id) => {
              if (chrome.runtime.lastError || !id) {
                reject(new Error(chrome.runtime.lastError?.message || "Download failed to start."));
              } else {
                resolve(id);
              }
            }
          );
        });

        if (downloadId) {
          downloadTaskRegistry.attachChromeDownload(downloadId, chromeDownloadId);
        }

        console.log(` Direct download initiated for: ${fileName} (ID: ${chromeDownloadId}, attempt ${attempt})`);

        await registerChromeDownloadPromise(chromeDownloadId, downloadId, abortSignal);
        return { success: true, title: fileName };
      } catch (error) {
        if (error?.message === 'cancelled by user') {
          throw error;
        }
        directDownloadError = error;
        const interrupted = String(error?.message || "").toLowerCase().includes("interrupted");
        if (attempt < 2 && interrupted) {
          console.warn(` Direct download interrupted for ${fileName}, retrying once...`, error);
          continue;
        }
        break;
      }
    }

    if (directDownloadError) {
      console.warn(" Direct download failed, trying blob approach:", directDownloadError);
    }

    sendProgressToPopup(0, "Fetching video file...", "", downloadId);
    const response = await fetch(url, { signal: abortSignal || undefined });
    if (!response.ok) {
      throw new Error(`Download failed: ${response.status} ${response.statusText}`);
    }

    sendProgressToPopup(25, "Reading video data...", "", downloadId);
    const blob = await response.blob();
    const blobSize = blob.size;
    sendProgressToPopup(50, `Processing ${(blobSize / 1024 / 1024).toFixed(1)} MB file...`, '', downloadId);
    sendProgressToPopup(75, "Converting file for download...", "", downloadId);

    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = (error) => reject(new Error("Failed to read blob: " + error));
      reader.readAsDataURL(blob);
    });

    sendProgressToPopup(90, "Initiating download...", "", downloadId);
    const chromeDownloadId2 = await new Promise((resolve, reject) => {
      chrome.downloads.download({ url: dataUrl, filename: fileName, saveAs: true }, (id) => {
        if (chrome.runtime.lastError || !id) {
          reject(new Error(chrome.runtime.lastError?.message || 'Failed to start download'));
        } else {
          resolve(id);
        }
      });
    });

    if (downloadId) {
      downloadTaskRegistry.attachChromeDownload(downloadId, chromeDownloadId2);
    }

    await registerChromeDownloadPromise(chromeDownloadId2, downloadId, abortSignal);
    return { success: true, title: fileName };

  } catch (error) {
    console.error(" Download failed:", error);
    sendDownloadError(`Download failed: ${error.message}`);
    throw error;
  }
}

/**
 * Sanitizes a string to be used as a valid filename.
 */
function sanitizeFileName(title) {
  if (!title) return "Untitled_Video";
  return title
    .replace(/[^a-z0-9\s\-_]/gi, "")
    .replace(/\s+/g, "_")
    .toLowerCase();
}

/**
 * Handles thumbnail proxy requests to bypass CORS restrictions.
 */
async function handleThumbnailProxy(request, sender, sendResponse) {
  try {
    console.log(" Fetching thumbnail via proxy:", request.url);

    const response = await fetch(request.url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const blob = await response.blob();
    const reader = new FileReader();

    reader.onload = () => {
      console.log(" Thumbnail successfully fetched via proxy");
      sendResponse({
        success: true,
        dataUrl: reader.result,
      });
    };

    reader.onerror = () => {
      console.error(" Failed to convert thumbnail blob to data URL");
      sendResponse({
        success: false,
        error: "Failed to convert image to data URL",
      });
    };

    reader.readAsDataURL(blob);
  } catch (error) {
    console.error(" Thumbnail proxy failed:", error);
    sendResponse({
      success: false,
      error: error.message,
    });
  }
}

// =================================================================================
// HANDLERS INITIALIZATION
// =================================================================================

/**
 * Safe wrapper for createOffscreenDocument that automatically queues
 * This ensures all offscreen usage goes through the processing queue
 */
async function safeCreateOffscreenDocument() {
  // If we're already in the processing queue, use direct creation
  if (offscreenBusy) {
    return await createOffscreenDocument();
  }
  
  // Otherwise, queue a minimal processing task just to ensure offscreen exists
  return await queueOffscreenProcessing(async () => {
    await createOffscreenDocument();
    console.log(" Offscreen document ensured via queue");
    return; // No processing needed, just ensure document exists
  });
}

// Base utilities that can be safely shared (no state)
const baseUtils = {
  createOffscreenDocument: safeCreateOffscreenDocument,
  safeCreateOffscreenDocument: safeCreateOffscreenDocument,
  closeOffscreenDocument,
  queueOffscreenProcessing,
  sendProgressToPopup,
  sendDownloadComplete,
  sendDownloadError,
  sendDownloadCancelled,
  downloadFile,
  sanitizeFileName,
  uuidv4,
  set,
  get,
  remove,
  addActiveDownloadId: (chromeDownloadId, downloadId = null) => {
    if (!chromeDownloadId) return;
    const targetId = downloadId || null;
    if (!targetId) {
      return;
    }
    downloadTaskRegistry.attachChromeDownload(targetId, chromeDownloadId);
  },
  deleteActiveDownloadId: (chromeDownloadId) => {
    if (!chromeDownloadId) return;
    downloadTaskRegistry.detachChromeDownload(chromeDownloadId);
  },
  clearActiveDownloadIds: () => {
    for (const chromeId of downloadTaskRegistry.getTrackedChromeDownloadIds()) {
      downloadTaskRegistry.detachChromeDownload(chromeId);
    }
  },
  updateDownloadTitle: async (downloadId, newTitle) => {
    try {
      if (!downloadId || !newTitle) return;
      const entry = downloadTaskRegistry.get(downloadId);
      if (entry && entry.videoInfo) {
        entry.videoInfo = { ...entry.videoInfo, title: newTitle };
        entry.filename = newTitle;
        if (entry.progress) {
          entry.progress.title = newTitle;
        }
      }
      await updateGlobalDownloadState(downloadId, { filename: newTitle });
    } catch (_) {}
  },
};

/**
 * Creates isolated utilities for a specific download
 * Each download gets its own state to prevent interference
 */
function createIsolatedUtils(downloadId) {
  // Individual download state (isolated from others)
  let downloadSpecificState = {
    offscreenCreated: false,
    activeDownloads: 1, // This download
    downloadCancelled: false,
    currentDownloadProgress: { percentage: 0, status: "", speed: "" }
  };

  return {
    ...baseUtils,
    currentDownloadId: downloadId, // Set the download ID
    addActiveDownloadId: (chromeDownloadId) => baseUtils.addActiveDownloadId(chromeDownloadId, downloadId),
    deleteActiveDownloadId: (chromeDownloadId) => baseUtils.deleteActiveDownloadId(chromeDownloadId),
    clearActiveDownloadIds: () => baseUtils.clearActiveDownloadIds(),
    // Ensure all progress updates are tagged with this download's ID, even if omitted by callers
    sendProgressToPopup: (percentage, status, speed = "", id = undefined) => {
      const effectiveId = (id !== undefined && id !== null) ? id : downloadId;
      return sendProgressToPopup(percentage, status, speed, effectiveId);
    },
    getGlobalState: () => ({
      ...downloadSpecificState,
      // Cancellation is now per-download
      downloadCancelled: downloadSpecificState.downloadCancelled,
      activeDownloadIds: downloadTaskRegistry.getTrackedChromeDownloadIds(),
      activeDownloadCount: downloadTaskRegistry.getActiveCount(),
      offscreenBusy, // Include processing status
      offscreenQueueLength: offscreenProcessingQueue.length,
    }),
    setGlobalState: (updates) => {
      // Update only this download's state
      if ("offscreenCreated" in updates)
        downloadSpecificState.offscreenCreated = updates.offscreenCreated;
      if ("activeDownloads" in updates) 
        downloadSpecificState.activeDownloads = updates.activeDownloads;
      if ("downloadCancelled" in updates) {
        downloadSpecificState.downloadCancelled = updates.downloadCancelled;
      }
      if ("currentDownloadProgress" in updates)
        downloadSpecificState.currentDownloadProgress = updates.currentDownloadProgress;
    },
    // Allow background to wire an AbortSignal to this utils instance
    attachAbortSignal: (signal) => {
      try {
        if (signal) {
          downloadSpecificState.downloadCancelled = signal.aborted || false;
          signal.addEventListener('abort', () => {
            downloadSpecificState.downloadCancelled = true;
          });
        }
      } catch (_) {}
    }
  };
}

/**
 * Creates fresh handler instances for each download with isolated state
 */
function createHandlerForDownload(platform, downloadId) {
  const isolatedUtils = createIsolatedUtils(downloadId);
  
  switch (platform.toLowerCase()) {
    case 'loom':
      return new LoomHandler(isolatedUtils);
    case 'vimeo':
      return new VimeoHandler(isolatedUtils);
    case 'wistia':
      return new WistiaHandler(isolatedUtils);
    case 'youtube':
      return new YouTubeHandler(isolatedUtils);
    case 'circle':
      return new CircleHandler(isolatedUtils);
    case 'gohighlevel':
    case 'go-high-level':
    case 'ghl':
      return new GoHighLevelHandler(isolatedUtils);
    case "SAVE_RAW_SEGMENTS_FASTSTREAM":
      // Offscreen document also receives this message and performs the save.
      break;
    default:
      throw new Error(`Unknown platform: ${platform}`);
  }
}

// Singleton handlers for non-download operations (findEmbed, extractInfo, etc.)
// These can be shared since they don't modify state
const sharedUtils = {
  ...baseUtils,
  getGlobalState: () => ({
    offscreenCreated,
    activeDownloads: downloadTaskRegistry.getActiveCount(),
    // Global cancellation removed; use per-download utils for cancellation state
    downloadCancelled: false,
    activeDownloadIds: downloadTaskRegistry.getTrackedChromeDownloadIds(),
    currentDownloadProgress,
    offscreenBusy,
    offscreenQueueLength: offscreenProcessingQueue.length,
  }),
  setGlobalState: (updates) => {
    if ("offscreenCreated" in updates)
      offscreenCreated = updates.offscreenCreated;
    if ("currentDownloadProgress" in updates)
      currentDownloadProgress = updates.currentDownloadProgress;
  },
};

const loomHandler = new LoomHandler(sharedUtils);
const vimeoHandler = new VimeoHandler(sharedUtils);
const goHighLevelHandler = new GoHighLevelHandler(sharedUtils);
const wistiaHandler = new WistiaHandler(sharedUtils);
const youtubeHandler = new YouTubeHandler(sharedUtils);
const circleHandler = new CircleHandler(sharedUtils);

const actionHandlers = {
  detectVideoOnCurrentTab: handleDetectVideo,
  extractVideoInfo: handleExtractVideoInfo,
  downloadVideo: handleDownloadVideo,
  getVideoInfo: (request, sender, sendResponse) => vimeoHandler.getVideoInfo(request, sender, sendResponse),
  clearCompletedDownloads: handleClearCompletedDownloads,
  findLoomEmbed: (request, sender, sendResponse) => loomHandler.findEmbed(request, sender, sendResponse),
  findVimeoEmbed: (request, sender, sendResponse) => vimeoHandler.findEmbed(request, sender, sendResponse),
  findYouTubeEmbed: (request, sender, sendResponse) => youtubeHandler.findEmbed(request, sender, sendResponse),
  findWistiaEmbed: (request, sender, sendResponse) => wistiaHandler.findEmbed(request, sender, sendResponse),
  findCircleVideo: (request, sender, sendResponse) => circleHandler.findEmbed(request, sender, sendResponse),
  findCircleNativeVideo: (request, sender, sendResponse) => circleHandler.findEmbed(request, sender, sendResponse),
  extractCircleVideoInfo: (request, sender, sendResponse) => circleHandler.extractVideoInfo(request, sender, sendResponse),
  getAllCircleVideos: (request, sender, sendResponse) => circleHandler.getAllVideos(request, sender, sendResponse),
  // Skool actions disabled
  cancelDownload: handleCancelDownload,
  cancelAllDownloads: async (request, sender, sendResponse) => {
    await cancelAllDownloads();
    sendResponse?.({ success: true, message: "All downloads cancelled" });
  },
  getQueueStatus: handleGetQueueStatus,
  ghlDownloadStatus: handleGhlDownloadStatus,
  cancelQueuedDownload: handleCancelQueuedDownload,
  checkDownloadStatus: handleCheckDownloadStatus,
  getDownloadProgress: handleCheckDownloadStatus,
  getAuthStatus: (request, sender, sendResponse) => vimeoHandler.getAuthStatus(request, sender, sendResponse),
  testOffscreen: handleTestOffscreen,
  // Skool streaming actions disabled
  registerSkoolDownload: handleRegisterSkoolDownload,
  unregisterSkoolDownload: handleUnregisterSkoolDownload,
  loadThumbnailProxy: handleThumbnailProxy,
  saveDOM: handleSaveDOM,
};

async function invokeActionHandler(handler, request, sender, sendResponse) {
  if (typeof handler !== 'function') {
    handleFireAndForgetMessages(request, sender, sendResponse);
    return;
  }

  try {
    const result = handler(request, sender, sendResponse);
    if (result && typeof result.then === 'function') {
      await result;
    }
  } catch (error) {
    console.error(` Error while handling action "${request.action}":`, error);
    if (sendResponse) {
      try {
        sendResponse({ success: false, error: error?.message || String(error) });
      } catch (_) {}
    }
  }
}

// =================================================================================
// MESSAGE ROUTER
// =================================================================================

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {

  if (request?.type === "DOWNLOAD_BLOB_URL") {
    handleFireAndForgetMessages(request, sender, sendResponse);
    return true;
  }
  // [YT-TRIAL-COMMIT-20261108] An offscreen file save replies with its Chrome download id (async).
  if (request?.type === "DOWNLOAD_COMPLETE" && request.blobUrl && request.fileName && !sender?.tab) {
    handleFireAndForgetMessages(request, sender, sendResponse);
    return true;
  }
  // If the message comes from a blocked origin, reject early for any actionable requests
  try {
    const originUrl = sender?.url || sender?.tab?.url || sender?.origin || null;
    if (originUrl && isBlockedUrl(originUrl)) {
      const benign = ["PONG", "DEBUG_MESSAGE", "OFFSCREEN_DOCUMENT_READY", "OFFSCREEN_ERROR", "FASTSTREAM_OFFSCREEN_READY"]; 
      if (!(request?.type && benign.includes(request.type))) {
        sendResponse?.({ success: false, error: "This extension is disabled on this site." });
        return false;
      }
    }
  } catch (_) {}

  // Fire-and-forget messages
  const fireAndForgetTypes = [
    "MERGE_AUDIO_VIDEO",
    "MERGE_SEGMENTS",
    "MERGE_SEGMENTS_RESPONSE",
    "OFFSCREEN_PROGRESS",
    "SAVE_RAW_SEGMENTS_FASTSTREAM",
    "MERGE_SEPARATE_AV",
    "MERGE_SEPARATE_AV_RESPONSE",
    "MERGE_RESPONSE",
    "MERGE_COMPLETE",
    "OFFSCREEN_DOCUMENT_READY",
    "OFFSCREEN_ERROR",
    "FASTSTREAM_OFFSCREEN_READY",
    "DEBUG_MESSAGE",
    "DOWNLOAD_PROCESSED_FILE",
    "DOWNLOAD_BLOB_URL",
    "DOWNLOAD_COMPLETE_NOTIFICATION",
    "PONG",
  ];

  const fireAndForgetActions = [
    "loomEmbedDetected",
    "videoDetected",
    "wistiaVideoDetected",
  ];

  if (
    fireAndForgetTypes.includes(request.type) ||
    fireAndForgetActions.includes(request.action)
  ) {
    handleFireAndForgetMessages(request, sender, sendResponse);
    return false;
  }

  const handler = request.action ? actionHandlers[request.action] : null;

  // Actions that require activation check
  const actionsToProtect = [
    "detectVideoOnCurrentTab",
    "extractVideoInfo",
    "findLoomEmbed",
    "getVideoInfo",
    "findVimeoEmbed",
    "findYouTubeEmbed",
    "findWistiaEmbed",
    "findSkoolNativeVideo",
    "getAllSkoolNativeVideos",
    "findCircleVideo",
    "findCircleNativeVideo",
    "extractCircleVideoInfo",
    "getAllCircleVideos",
  ];

  if (actionsToProtect.includes(request.action)) {
    // Also block protected actions on blocked pages when invoked from popup targeting a tab
    if (sender?.tab?.url && isBlockedUrl(sender.tab.url)) {
      sendResponse?.({ success: false, error: "This extension is disabled on this site." });
      return true;
    }
    chrome.storage.local.get("isActivated", (data) => {
      try {
        if (!data.isActivated) {
          console.log(" Extension not activated, sending error response");
          sendResponse?.({ success: false, error: "Please activate the extension with a valid license key." });
          return;
        }

        // Site gating: only run actions on ClientClub/HighLevel pages
        // Note: async call  keep the message channel open by returning true above
        (async () => {
          try {
            const { allowed, tab } = await isClientClubActiveTab(sender);
            if (!allowed) {
              const blockedTabId = tab?.id ?? sender?.tab?.id ?? null;
              console.log(" ClientClub site gating blocked action %s on tab %s", request.action, blockedTabId ?? 'unknown');
              if (typeof blockedTabId === 'number') {
                try {
                  chrome.scripting.executeScript({
                    target: { tabId: blockedTabId, allFrames: true },
                    func: () => {
                      try {
                        if (typeof globalThis.__removeClientClubOverlays === 'function') {
                          globalThis.__removeClientClubOverlays();
                        } else {
                          document.querySelectorAll('[data-clientclub-overlay]').forEach((el) => {
                            try {
                              el.remove();
                            } catch (_) {
                              if (el && el.parentNode) {
                                try { el.parentNode.removeChild(el); } catch (_) {}
                              }
                            }
                          });
                        }
                      } catch (_) {}
                    },
                  });
                  chrome.scripting.insertCSS({
                    target: { tabId: blockedTabId, allFrames: true },
                    css: '[data-clientclub-overlay]{display:none !important;}'
                  }).catch(() => {});
                } catch (_) {}
              }
              sendResponse?.({ success: false, error: "This extension only works on ClientClub pages." });
              return;
            }
            await invokeActionHandler(handler, request, sender, sendResponse);
          } catch (e) {
            console.error(" Error in site gating:", e);
            sendResponse?.({ success: false, error: "Site gating check failed." });
          }
        })();
      } catch (error) {
        console.error(" Error in activation check:", error);
        sendResponse?.({ success: false, error: "Error checking activation status." });
      }
    });
    return true;
  }

  if (handler) {
    if (sender?.tab?.url && isBlockedUrl(sender.tab.url)) {
      sendResponse?.({ success: false, error: "This extension is disabled on this site." });
      return true;
    }
    invokeActionHandler(handler, request, sender, sendResponse);
    return true;
  }

  if (request.action) {
    handleFireAndForgetMessages(request, sender, sendResponse);
    return false;
  }

  console.log(
    " Handling message without action:",
    request.type || "unknown"
  );
  handleFireAndForgetMessages(request, sender, sendResponse);
  return false;
});

// =================================================================================
// CORE HANDLERS
// =================================================================================

async function handleDetectVideo(request, sender, sendResponse) {
  console.log(" Processing detectVideoOnCurrentTab request");
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    if (!tab || !tab.url) {
      if (sendResponse) {
        sendResponse({ success: false, error: "No active tab found." });
      }
      return;
    }

    // Restrict detection to supported platform pages
    const hostname = new URL(tab.url).hostname;
    const supportedPlatforms = /\b(skool\.com|circle\.so|vimeo\.com|wistia\.com|wistia\.net|loom\.com|youtube\.com|youtu\.be)\b/;
    
    if (!supportedPlatforms.test(hostname)) {
      console.log(` Not a supported platform URL (${hostname}); skipping detection.`);
      if (sendResponse) {
        sendResponse({ success: false, error: "This extension only works on supported video platform pages." });
      }
      return;
    }

    let videoInfo = null;

    // Check for direct, official pages first
    if (tab.url.includes("loom.com/share/")) {
      videoInfo = await loomHandler.extractInfo(tab.url);
    } else if (tab.url.includes("vimeo.com/")) {
      videoInfo = await vimeoHandler.extractInfo(tab.url);
    } else if (
      tab.url.includes("wistia.com") ||
      tab.url.includes("wistia.net")
    ) {
      videoInfo = await wistiaHandler.extractInfo(tab.url);
    } else if (tab.url.includes("circle.so")) {
      videoInfo = await circleHandler.extractVideoInfo(tab.url);
    } else {
      // Ask content script to check for embeds
      console.log("Asking content script to check for embeds...");
      const response = await chrome.tabs
        .sendMessage(tab.id, { action: "getVideoInfo" })
        .catch((err) => {
          console.warn(
            "Could not communicate with content script on this page.",
            err
          );
          return null;
        });

      if (response && response.success) {
        videoInfo = response.videoInfo;
      }
    }

    if (videoInfo) {
      if (sendResponse) {
        sendResponse({ success: true, videoInfo: videoInfo });
      }
    } else {
      if (sendResponse) {
        sendResponse({
          success: false,
          error: "No compatible video found on this page.",
        });
      }
    }
  } catch (error) {
    console.error("Error during video detection:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

async function handleExtractVideoInfo(request, sender, sendResponse) {
  console.log(" Processing extractVideoInfo request");

  // Route to appropriate handler based on URL
  if (request.url.includes("youtube.com") || request.url.includes("youtu.be")) {
    youtubeHandler.extractVideoInfo(request, sender, sendResponse);
  } else if (
    request.url.includes("wistia.com") ||
    request.url.includes("wistia.net")
  ) {
    wistiaHandler.extractVideoInfo(request, sender, sendResponse);
  } else if (request.url.includes("loom.com")) {
    loomHandler.extractVideoInfo(request, sender, sendResponse);
  } else if (request.url.includes("circle.so")) {
    circleHandler.extractVideoInfo(request, sender, sendResponse);
  } else {
    // Default to Vimeo for other URLs
    vimeoHandler.extractVideoInfo(request, sender, sendResponse);
  }
}

async function handleDownloadVideo(request, sender, sendResponse) {
  console.log(" Processing downloadVideo request with concurrent queue system");

  // Same-asset admission: reserve synchronously before any await; a held key is refused with no
  // Auth call, no downloadId and no work. A start whose key cannot be derived is refused (fail closed).
  const reservation = downloadTaskRegistry.reserveAssetKey(buildTrialDownloadAccessContext(request).assetKey);
  if (!reservation.ok) {
    sendResponse?.({ success: false, error: reservation.reason === 'active' ? ACTIVE_DOWNLOAD_ERROR : MISSING_ASSET_KEY_ERROR });
    return;
  }
  // Every exit before queueDownload returns (Auth refusal, routing throw, queueing failure) releases the key.
  // Once queued, the registry binds it to that execution and only its own terminal cleanup releases it.
  const admission = { queued: false };
  try {
    return await admitReservedDownload(request, sender, sendResponse, reservation, admission);
  } finally {
    if (!admission.queued) {
      downloadTaskRegistry.releaseReservation(reservation);
      void trialReservationTracker.releaseAccess(admission.access);
    }
  }
}

async function admitReservedDownload(request, sender, sendResponse, reservation, admission) {
  // No global cancellation reset needed; per-download controllers handle cancellation

  // Trial/entitlement gate: consume trial once per user download action.
  // Do this here (not in the queue runner) so we never double-consume and so
  // trial users can download even if `isActivated` in storage is stale.
  let access = null;
  try {
    if (globalThis.Auth?.ensureDownloadAccess) {
      access = await ensureTrialDownloadAccess(request);
      admission.access = access;
    } else if (globalThis.Auth?.checkActivationStatus) {
      const s = await globalThis.Auth.checkActivationStatus();
      if (!s?.isActivated) {
        throw new Error("Please sign in and start your free trial, or purchase access to continue.");
      }
      access = { ok: true, mode: s?.mode || null, remaining: s?.remaining ?? null };
    } else {
      const data = await chrome.storage.local.get("isActivated");
      if (!data?.isActivated) throw new Error("Please activate the extension to continue.");
    }
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    sendResponse?.({ success: false, error: msg });
    return;
  }

  //  FIX: Check for platform in videoInfo AND embedInfo - prioritize videoInfo
  // Accept either `videoInfo` or legacy `video` from callers (popup uses `video`)
  const videoInfo = request.videoInfo || request.video;
  const embedInfo = request.embedInfo;

  // Prefer platform provided by detectors (videoInfo/embedInfo) over URL hints.
  // URL can point to original source (e.g., Loom) while Skool serves natively.
  let platform = videoInfo?.platform || embedInfo?.platform || null;
  let platformInfo = videoInfo || embedInfo;

  // Strong override: if URL is clearly YouTube, treat as YouTube regardless of mislabelled platform
  if (!platform && request.url && (request.url.includes('youtube.com') || request.url.includes('youtu.be'))) {
    platform = 'YouTube';
    platformInfo = videoInfo || embedInfo || { platform: 'YouTube', url: request.url };
  }
  // Strong override for GHL: if videoInfo.platform is GoHighLevel, honor it
  if (!platform && (videoInfo?.platform === 'GoHighLevel' || embedInfo?.platform === 'GoHighLevel')) {
    platform = 'GoHighLevel';
    platformInfo = videoInfo || embedInfo;
  }

  if (platform) {
    console.log(" Detector-provided platform:", platform);
  } else if (request.url) {
    // Fallback to URL-based hint only when platform is unknown
    if (request.url.includes("loom.com")) {
      platform = "Loom";
      console.log(" URL-based platform hint: LOOM");
    } else if (request.url.includes("vimeo.com")) {
      platform = "Vimeo";
      console.log(" URL-based platform hint: VIMEO");
    } else if (
      request.url.includes("youtube.com") ||
      request.url.includes("youtu.be")
    ) {
      platform = "YouTube";
      console.log(" URL-based platform hint: YOUTUBE");
    } else if (request.url.includes("wistia.com")) {
      platform = "Wistia";
      console.log(" URL-based platform hint: WISTIA");
    }
  }

  console.log(" Platform detection:", {
    platformInfo: !!platformInfo,
    platform: platform,
    videoInfoPlatform: videoInfo?.platform,
    embedInfoPlatform: embedInfo?.platform,
    source: videoInfo?.platform
      ? "videoInfo"
      : embedInfo?.platform
      ? "embedInfo"
      : "url",
    url: request.url,
  });

  // Determine platform and download parameters (we'll create handler instances later)
  let platformName, handlerMethod, downloadArgs;
  
  if (platform) {
    switch (platform.toLowerCase()) {
      case "loom":
        console.log(" Queuing Loom handler");
        platformName = "loom";
        handlerMethod = 'downloadVideo';
        downloadArgs = [request.url, request.password];
        break;
      case 'circle':
        console.log(` Queuing ${SITE_NAME} handler`);
        platformName = 'circle';
        handlerMethod = 'downloadVideo';
        // Circle handler expects videoInfo only
        downloadArgs = [platformInfo];
        break;
      case "youtube":
        console.log(" Queuing YouTube handler");
        platformName = "youtube";
        handlerMethod = 'downloadVideo';
        downloadArgs = [request.url, platformInfo, request.selectedQualityIndex];
        break;
      case "wistia":
        console.log(" Queuing Wistia handler");
        platformName = "wistia";
        handlerMethod = 'downloadVideo';
        downloadArgs = [request.url, platformInfo, request.selectedQualityIndex];
        break;
      case 'gohighlevel':
      case 'go-high-level':
      case 'ghl':
        console.log(' Queuing GoHighLevel handler');
        platformName = 'gohighlevel';
        handlerMethod = 'downloadVideo';
        downloadArgs = [platformInfo];
        break;
    // Skool routing disabled
      case "vimeo":
      default:
        console.log(" Queuing Vimeo handler (default)");
        platformName = "vimeo";
        handlerMethod = 'downloadVideo';
        downloadArgs = [request.url, platformInfo, request.selectedQualityIndex];
        break;
    }
  } else {
    // Fallback to URL-based detection ONLY if no platform is detected by detectors
    console.log(" No platform detected, using URL-based fallback routing");
    if (request.url && request.url.includes("loom.com")) {
      console.log(" URL-based queuing to Loom handler");
      platformName = "loom";
      handlerMethod = 'downloadVideo';
      downloadArgs = [request.url, request.password];
    } else if (
      request.url &&
      (request.url.includes("youtube.com") || request.url.includes("youtu.be"))
    ) {
      console.log(" URL-based queuing to YouTube handler");
      platformName = "youtube";
      handlerMethod = 'downloadVideo';
      downloadArgs = [request.url, platformInfo];
    } else if (
      request.url &&
      (request.url.includes("wistia.com") || request.url.includes("wistia.net"))
    ) {
      console.log(" URL-based queuing to Wistia handler");
      platformName = "wistia";
      handlerMethod = 'downloadVideo';
      downloadArgs = [request.url, platformInfo, request.selectedQualityIndex];
    } else if (
      request.url &&
      (request.url.includes("circle.so") || request.url.includes("circle.com"))
    ) {
      console.log(` URL-based queuing to ${SITE_NAME} handler`);
      platformName = 'circle';
      handlerMethod = 'downloadVideo';
      downloadArgs = [platformInfo || { url: request.url, platform: 'Circle', title: `${SITE_NAME} Video` }];
    } else {
      console.log(" URL-based queuing to Vimeo handler (default)");
      platformName = "vimeo";
      handlerMethod = 'downloadVideo';
      downloadArgs = [request.url, platformInfo, request.selectedQualityIndex];
    }
  }

  // Skool re-route disabled

  if (!platformName) {
    console.error(" No platform found for download request");
    if (sendResponse) {
      sendResponse({ success: false, error: "No platform found for this video type" });
    }
    return;
  }

  // Create downloadId-aware utils that will be shared between function and queue setup
  const downloadIdAwareUtils = {
    ...sharedUtils,
    currentDownloadId: null, // Will be set when we know the actual download ID
    sendProgressToPopup: (percentage, status, speed = "") => {
      // Always use the currentDownloadId we set, no fallback needed since we set it explicitly
      const downloadId = downloadIdAwareUtils.currentDownloadId;
      return sendProgressToPopup(percentage, status, speed, downloadId);
    }
  };

  // Create a wrapper function that creates an isolated handler instance
  const downloadFunction = async (videoInfoArg, abortSignal) => {
    // Create a fresh handler instance with isolated state for this download
    const handler = createHandlerForDownload(platformName, downloadIdAwareUtils.currentDownloadId);
    
    // Bridge AbortSignal into the handler's isolated utils so existing
    // getGlobalState().downloadCancelled checks work per-download
    try {
      if (abortSignal && typeof handler?.utils?.attachAbortSignal === 'function') {
        handler.utils.attachAbortSignal(abortSignal);
      }
    } catch (_) {}
    
    // Execute the download with the isolated handler
    return await handler[handlerMethod](...downloadArgs);
  };

  try {
    // Ensure pageUrl is carried for DM routing and referer-dependent handlers
    const pageUrlFromSender = sender?.tab?.url || null;
    const pageTitleFromSender = sender?.tab?.title || '';
    const sourceTabId = Number.isInteger(sender?.tab?.id) ? sender.tab.id : null;
    if (pageUrlFromSender) {
      if (platformInfo && !platformInfo.pageUrl && !platformInfo.page_url) {
        platformInfo.pageUrl = pageUrlFromSender;
      }
      if (videoInfo && !videoInfo.pageUrl && !videoInfo.page_url) {
        videoInfo.pageUrl = pageUrlFromSender;
      }
      if (embedInfo && !embedInfo.pageUrl && !embedInfo.page_url) {
        embedInfo.pageUrl = pageUrlFromSender;
      }
    }

    // Add to queue and get download ID  
    const videoInfoForQueue = platformInfo || { 
      title: `Video from ${request.url}`, 
      platform,
      url: request.url 
    };
    if (!videoInfoForQueue.pageUrl && pageUrlFromSender) {
      videoInfoForQueue.pageUrl = pageUrlFromSender;
    }
    if (sourceTabId !== null && sourceTabId !== undefined) {
      videoInfoForQueue.sourceTabId = sourceTabId;
    }
    if (!videoInfoForQueue.pageTitle && pageTitleFromSender) {
      videoInfoForQueue.pageTitle = pageTitleFromSender;
    }
    
    // Ensure title exists
    if (!videoInfoForQueue.title && request.url) {
      videoInfoForQueue.title = `Video from ${new URL(request.url).hostname}`;
    }
    
    // Create the download ID first so we can set it in utils before queuing
    const downloadId = generateDownloadId();
    
    // Set the download ID in the utils BEFORE queuing
    downloadIdAwareUtils.currentDownloadId = downloadId;
    
    // Queue the download with the utils that have the correct downloadId
    const queuedDownloadId = queueDownload(
      videoInfoForQueue, 
      { downloadVideo: downloadFunction }, 
      'downloadVideo',
      downloadIdAwareUtils,
      downloadId,  // Pass the pre-generated downloadId
      reservation
    );
    admission.queued = true;
    trialReservationTracker.track(downloadId, access);
    downloadIdAwareUtils.currentDownloadId = queuedDownloadId;
    console.log(` Download queued successfully with ID: ${queuedDownloadId}`);
    
    // Send immediate response with queue status
    const queueStatus = getQueueStatus();
    if (sendResponse) {
      sendResponse({
        success: true,
        message: `Download queued successfully. Position: ${queueStatus.queued + queueStatus.downloading}`,
        downloadId: queuedDownloadId,
        queueStatus,
        access,
      });
    }

  } catch (error) {
    console.error(" Error queuing download:", error);
    sendDownloadError(error.message);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

async function handleCancelDownload(request, sender, sendResponse) {
  console.log(" Processing cancelDownload request with queue system");
  
  const queueStatus = getQueueStatus();
  console.log(` Queue state: ${queueStatus.downloading} downloading, ${queueStatus.queued} queued`);

  try {
    if (request.downloadId) {
      // Cancel specific download
      const success = await cancelDownload(request.downloadId);
      if (success) {
        console.log(` Cancelled specific download: ${request.downloadId}`);
        if (sendResponse) {
          sendResponse({ success: true, message: `Download ${request.downloadId} cancelled` });
        }
      } else {
        console.log(` Download not found for cancellation: ${request.downloadId}`);
        if (sendResponse) {
          sendResponse({ success: false, error: "Download not found" });
        }
      }
    } else {
      await cancelAllDownloads();
      console.log(" All downloads cancelled");

      if (sendResponse) {
        sendResponse({
          success: true,
          message: "All downloads cancelled",
        });
      }
    }
  } catch (error) {
    console.error(" Error in cancelDownload:", error);
    if (sendResponse) {
      sendResponse({
        success: false,
        error: `Cancel failed: ${error.message}`,
      });
    }
  }
}

function handleGetQueueStatus(request, sender, sendResponse) {
  console.log(" Processing getQueueStatus request");
  
  try {
    const queueStatus = getQueueStatus();
    const queueItems = downloadTaskRegistry.getQueuedEntries().map((item) => ({
      id: item.id,
      title: item.videoInfo?.title,
      platform: item.videoInfo?.platform,
      status: item.status,
      timestamp: item.queueTimestamp,
    }));

    const activeDownloads = downloadTaskRegistry.getProgressSnapshot();

    if (sendResponse) {
      sendResponse({
        success: true,
        queueStatus,
        queueItems,
        activeDownloads, // Add active downloads for cross-tab sync
        maxConcurrent: maxConcurrentDownloads
      });
    }
  } catch (error) {
    console.error(" Error getting queue status:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

async function handleCancelQueuedDownload(request, sender, sendResponse) {
  console.log(` Processing cancelQueuedDownload request for ID: ${request.downloadId}`);
  
  try {
    const success = await cancelDownload(request.downloadId);
    if (sendResponse) {
      sendResponse({ 
        success, 
        message: success ? "Download cancelled" : "Download not found"
      });
    }
  } catch (error) {
    console.error(" Error cancelling queued download:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

function handleRegisterSkoolDownload(request, sender, sendResponse) {
  console.log(` Registering Skool download: ${request.downloadId}`);
  if (request.downloadId) {
    const parentId = request.parentDownloadId || request.downloadId;
    downloadTaskRegistry.attachChromeDownload(parentId, request.downloadId);
  }
  sendResponse?.({ success: true });
}

function handleUnregisterSkoolDownload(request, sender, sendResponse) {
  console.log(` Unregistering Skool download: ${request.downloadId} (success: ${request.success})`);
  if (request.downloadId) {
    downloadTaskRegistry.detachChromeDownload(request.downloadId);
  }
  sendResponse?.({ success: true });
}

function handleCheckDownloadStatus(request, sender, sendResponse) {
  const activeEntries = downloadTaskRegistry.getActiveEntries();
  const chromeIds = downloadTaskRegistry.getTrackedChromeDownloadIds();
  const isDownloadActive = activeEntries.length > 0 || chromeIds.length > 0;
  const requestedEntry = request?.downloadId ? downloadTaskRegistry.get(request.downloadId) : null;
  const requestedProgress = requestedEntry
    ? {
        progress: requestedEntry.progress?.percentage ?? 0,
        status: requestedEntry.progress?.status || '',
        speed: requestedEntry.progress?.speed || '',
        title: requestedEntry.filename || requestedEntry.videoInfo?.title || '',
      }
    : currentDownloadProgress;

  if (sendResponse) {
    sendResponse({
      success: true,
      inProgress: isDownloadActive,
      activeCount: activeEntries.length,
      activeIds: activeEntries.map((entry) => entry.id),
      progress: requestedProgress,
      cancelled: false,
    });
  }
}

async function handleClearCompletedDownloads(request, sender, sendResponse) {
  try {
    await pruneGlobalDownloadStateNow();
    sendResponse?.({ success: true });
  } catch (error) {
    console.error(' Error clearing completed downloads:', error);
    sendResponse?.({ success: false, error: error?.message || String(error) });
  }
}

async function handleTestOffscreen(request, sender, sendResponse) {
  console.log(" Processing testOffscreen request");
  try {
    await createOffscreenDocument();

    const testId = Math.random().toString(36).substring(7);

    const testResult = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Offscreen document test timed out"));
      }, 5000);

      const listener = (message) => {
        if (message.type === "PONG" && message.testId === testId) {
          clearTimeout(timeout);
          chrome.runtime.onMessage.removeListener(listener);
          resolve(true);
        }
      };

      chrome.runtime.onMessage.addListener(listener);
      chrome.runtime.sendMessage({ type: "PING", testId: testId });
    });

    if (sendResponse) {
      sendResponse({ success: true, message: "Offscreen test passed!" });
    }
  } catch (error) {
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

function handleSaveDOM(request, sender, sendResponse) {
  try {
    const { domContent } = request;
    const blob = new Blob([domContent], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    chrome.downloads.download({
      url: url,
      filename: "dom.txt",
      saveAs: false,
    });
  } catch (e) {
    console.error("Error saving DOM", e);
  }
}

function handleFireAndForgetMessages(request, sender, sendResponse) {
  switch (request.type) {
    case "OFFSCREEN_PROGRESS":
      // Heartbeat/progress for an in-flight offscreen job; consumed by
      // utils/offscreen-response.js listeners in the handlers.
      break;
    case "GATING_DIAGNOSTIC": {
      try {
        const p = request.payload || {};
        const src = p.app || 'UnknownApp';
        const from = sender?.tab?.url || sender?.url || 'unknown';
        const tabId = sender?.tab?.id;
        if (typeof tabId === 'number') {
          if (String(p.decision).toUpperCase() === 'ACTIVATE') {
            activeClientClubTabs.add(tabId);
          } else {
            activeClientClubTabs.delete(tabId);
          }
        }
        console.log(
          ` [${src}] gating: decision=${p.decision || 'unknown'} reason=${p.reason || 'unknown'} host=${p.host || 'n/a'}`
        );
        console.log(
          ` [${src}] details: meta=${!!p.meta} id=${!!p.id} asset=${!!p.asset} from=${from}`
        );
        if ((p.scriptMatches && p.scriptMatches.length) || (p.linkMatches && p.linkMatches.length)) {
          console.log(` [${src}] matched assets:`, { scripts: p.scriptMatches || [], links: p.linkMatches || [] });
        }
      } catch (e) {
        console.warn(' Error logging GATING_DIAGNOSTIC:', e?.message || e);
      }
      break;
    }
    case "MERGE_COMPLETE":
      console.log(
        ` Merge complete for request: ${request.requestId}, cleaning up...`
      );
      sendDownloadComplete("Processing complete!");
      break;
    case "FASTSTREAM_OFFSCREEN_READY":
      // Offscreen FastStream document signaled it is ready. This is already
      // handled during createOffscreenDocument via a dedicated listener, but
      // it can still arrive here and trigger the generic "Unhandled message"
      // warning. Handle explicitly to avoid noisy logs and keep state in sync.
      try { offscreenCreated = true; } catch (_) {}
      console.log(" Offscreen (FastStream) document is ready.");
      break;
    case "OFFSCREEN_DOCUMENT_READY":
      console.log(" Offscreen document is ready.");
      break;
    case "OFFSCREEN_ERROR":
      console.log(" Offscreen document error received.");
      break;
    case "DEBUG_MESSAGE":
      // Reduced verbose debug logging - only show errors and important milestones
      if (request.message.includes('') || request.message.includes('') && (request.message.includes('completed') || request.message.includes('failed'))) {
        console.log(` OFFSCREEN: ${request.message}`);
      }
      break;
    case "DOWNLOAD_PROCESSED_FILE":
      console.log(
        ` Processing download request: ${request.fileName} (${(
          request.size /
          1024 /
          1024
        ).toFixed(2)} MB)`
      );
      try {
        chrome.downloads.download(
          {
            url: request.blobUrl,
            filename: request.fileName,
            saveAs: true,
          },
          (downloadId) => {
            if (chrome.runtime.lastError) {
              console.error(" Download error:", chrome.runtime.lastError);
              sendDownloadError("Failed to save the final file.");
            } else {
              console.log(` Download started with ID: ${downloadId}`);
              sendDownloadComplete("Download completed!");
              setTimeout(() => {
                try {
                  URL.revokeObjectURL(request.blobUrl);
                  console.log(
                    ` Revoked blob URL for download: ${downloadId}`
                  );
                } catch (error) {
                  console.log(` Could not revoke blob URL: ${downloadId}`);
                }
              }, 10000);
            }
          }
        );
      } catch (error) {
        console.error(" Error initiating download:", error);
      }
      break;
    case "videoDetected":
      console.log(" Video detected:", request.videoInfo);
      chrome.storage.local.set({
        detectedVideo: {
          ...request.videoInfo,
          timestamp: Date.now(),
        },
      });
      break;
    case "PONG":
      console.log(` Received PONG with testId: ${request.testId}`);
      break;
    case "DOWNLOAD_COMPLETE":
      console.log(" Download completion notification received:", request.fileName || "unknown");
      // Check if this is actually a processed file that needs downloading
      if (request.blobUrl && request.fileName) {
        // [YT-TRIAL-COMMIT-20261108] The offscreen document awaits this reply (chromeDownloadId) before it
        // reports the merge as done, so the queue execution has its Chrome file when it settles; without it
        // the trial hold was released as save_failed although the file saved. The router keeps the channel
        // open for this message. Offscreen request ids are `<downloadId>_merge` etc.: the file belongs to
        // the queue execution <downloadId>.
        const respond = (payload) => {
          try { sendResponse?.(payload); } catch (_) {}
        };
        const ownerId = offscreenRequestOwnerId(request.requestId);
        if (
          request.requestId &&
          (cancelledOffscreenRequestIds.has(request.requestId) || (ownerId && cancelledOffscreenRequestIds.has(ownerId)))
        ) {
          try { URL.revokeObjectURL(request.blobUrl); } catch (_) {}
          console.log(` Ignoring offscreen completion for cancelled download: ${request.requestId}`);
          respond({ success: false, cancelled: true, error: 'cancelled' });
          break;
        }
        console.log(
          ` Processing download request: ${request.fileName} (${(
            (request.size || 0) /
            1024 /
            1024
          ).toFixed(2)} MB)`
        );
        try {
          chrome.downloads.download(
            {
              url: request.blobUrl,
              filename: request.fileName,
              saveAs: true,
            },
            (downloadId) => {
              if (chrome.runtime.lastError) {
                console.error(" Download error:", chrome.runtime.lastError);
                sendDownloadError("Failed to save the final file.");
                respond({ success: false, error: chrome.runtime.lastError.message || 'Failed to save the final file.' });
              } else {
                if (request.requestId) {
                  downloadTaskRegistry.attachChromeDownload(ownerId || request.requestId, downloadId);
                  if (
                    cancelledOffscreenRequestIds.has(request.requestId) ||
                    (ownerId && cancelledOffscreenRequestIds.has(ownerId))
                  ) {
                    try {
                      chrome.downloads.cancel(downloadId, () => {});
                    } catch (_) {}
                    try { removeFromGlobalDownloadState(ownerId || request.requestId); } catch (_) {}
                    respond({ success: false, cancelled: true, error: 'cancelled', chromeDownloadId: downloadId });
                    return;
                  }
                }
                console.log(` Download started with ID: ${downloadId}`);
                respond({ success: true, chromeDownloadId: downloadId });
                sendDownloadComplete(
                  `Download completed: ${request.notificationName || request.fileName}`
                );
                setTimeout(() => {
                  try {
                    URL.revokeObjectURL(request.blobUrl);
                    console.log(
                      ` Revoked blob URL for download: ${downloadId}`
                    );
                  } catch (error) {
                    console.log(` Could not revoke blob URL: ${downloadId}`);
                  }
                }, 10000);
              }
            }
          );
        } catch (error) {
          console.error(" Error initiating download:", error);
          respond({ success: false, error: error?.message || String(error) });
        }
      } else {
        // Regular completion notification
        sendDownloadComplete(`Download completed: ${request.fileName || "unknown"}`);
      }
      break;
    case "DOWNLOAD_BLOB_URL": {
      const normalizeMediaDownloadFileName = (name, mimeType = '') => {
        const safeName = String(name || 'video.mp4').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'video.mp4';
        const ext = mimeType.includes('webm') ? 'webm' : 'mp4';
        if (mimeType.includes('video/') || mimeType.includes('audio/')) {
          if (/\.(mp4|m4a|webm|mkv|mov)$/i.test(safeName)) return safeName;
          if (/\.txt$/i.test(safeName)) return safeName.replace(/\.txt$/i, `.${ext}`);
          return `${safeName}.${ext}`;
        }
        return safeName;
      };
      const fileName = normalizeMediaDownloadFileName(request.fileName || 'video.mp4', request.mimeType || '');
      const blobUrl = request.blobUrl || request.url;
      console.log('[YT-FILENAME-FIX-20260523] DOWNLOAD_BLOB_URL request', {
        requestedFileName: request.fileName,
        normalizedFileName: fileName,
        mimeType: request.mimeType || '',
        urlScheme: typeof blobUrl === 'string' ? blobUrl.split(':')[0] : 'unknown'
      });
      if (!blobUrl) {
        sendDownloadError('Missing blob URL for download');
        break;
      }
      chrome.downloads.download({ url: blobUrl, filename: fileName, saveAs: true, conflictAction: 'uniquify' }, (chromeDownloadId) => {
        const err = chrome.runtime?.lastError;
        if (err) {
          console.error(' Blob URL download failed:', err.message || err);
          sendDownloadError(`Download failed: ${err.message || err}`);
          sendResponse?.({ success: false, error: err.message || String(err) });
          return;
        }
        console.log('[YT-FILENAME-FIX-20260523] Blob URL download started:', { fileName, chromeDownloadId });
        sendDownloadComplete(`Download completed: ${request.notificationName || fileName}`);
        sendResponse?.({ success: true, chromeDownloadId });
      });
      break;
    }
    case "DOWNLOAD_COMPLETE_NOTIFICATION":
      if (request.requestId && cancelledOffscreenRequestIds.has(request.requestId)) {
        console.log(` Ignoring completion notification for cancelled download: ${request.requestId}`);
        break;
      }
      console.log(" Download completion notification received:", request.fileName);
      sendDownloadComplete(`Download completed: ${request.fileName}`);
      break;
    case "MERGE_SEPARATE_AV_RESPONSE":
      if (request?.requestId && cancelledOffscreenRequestIds.has(request.requestId)) {
        console.log(` Ignoring cancelled A/V merge response: ${request.requestId}`);
        break;
      }
      if (request && request.success) {
        console.log(" DASH stream merge completed:", request.requestId);
        sendDownloadComplete("Download completed!");
      } else {
        const err = request?.error?.message || "A/V merge failed";
        console.error(" DASH merge failed:", err);
        sendDownloadError(err);
      }
      break;
    case "MERGE_SEGMENTS_RESPONSE":
      if (request?.requestId && cancelledOffscreenRequestIds.has(request.requestId)) {
        console.log(` Ignoring cancelled HLS merge response: ${request.requestId}`);
        break;
      }
      if (request && request.success) {
        console.log(" HLS segments merge completed:", request.requestId);
        sendDownloadComplete("Download completed!");
      } else {
        const err = request?.error?.message || "HLS merge failed";
        console.error(" HLS merge failed:", err);
        sendDownloadError(err);
      }
      break;
    default:
      if (request.action) {
        console.warn(" Unknown action received:", request.action);
        if (sendResponse) {
          sendResponse({
            success: false,
            error: `Unknown action: ${request.action}`,
          });
        }
      } else {
        console.warn(" Unhandled message:", request);
        if (sendResponse) {
          sendResponse({
            success: false,
            error: "Unhandled message type",
          });
        }
      }
  }
}

// =================================================================================
// UI STATE GUARDS (Action button enabled/disabled by URL)
// =================================================================================

try {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!tab?.url) return;
    if (isBlockedUrl(tab.url)) {
      try { chrome.action.disable(tabId); } catch (_) {}
    } else {
      try { chrome.action.enable(tabId); } catch (_) {}
    }
  });

  chrome.tabs.onActivated.addListener(async (activeInfo) => {
    try {
      const tab = await chrome.tabs.get(activeInfo.tabId);
      if (!tab?.url) return;
      if (isBlockedUrl(tab.url)) {
        try { chrome.action.disable(tab.id); } catch (_) {}
      } else {
        try { chrome.action.enable(tab.id); } catch (_) {}
      }
    } catch (_) {}
  });
} catch (_) {}

// =================================================================================
// DOWNLOAD LISTENERS
// =================================================================================

chrome.downloads.onChanged.addListener((downloadDelta) => {
  const chromeDownloadId = downloadDelta.id;
  const downloadId = downloadTaskRegistry.getDownloadIdForChromeId(chromeDownloadId);

  if (downloadId) {
    chrome.downloads.search({ id: chromeDownloadId }, (downloads) => {
      if (!downloads || downloads.length === 0) {
        return;
      }

      const info = downloads[0];
      const totalBytes = info.totalBytes || 0;
      const received = info.bytesReceived || 0;
      const percentage = totalBytes > 0 ? Math.min(100, Math.round((received / totalBytes) * 100)) : 0;
      let statusMessage = 'Downloading...';

      if (totalBytes > 0 && info.state === 'in_progress') {
        const mbReceived = (received / 1024 / 1024).toFixed(1);
        const mbTotal = (totalBytes / 1024 / 1024).toFixed(1);
        statusMessage = `Downloading... ${mbReceived}/${mbTotal} MB`;
      }

      if (info.state === 'in_progress') {
        sendProgressToPopup(percentage, statusMessage, '', downloadId);
      } else if (info.state === 'complete') {
        sendProgressToPopup(100, 'Completed', '', downloadId);
        resolvePendingChromeDownload(chromeDownloadId, true);
        downloadTaskRegistry.detachChromeDownload(chromeDownloadId);
      } else if (info.state === 'interrupted') {
        const message = info.error ? `Download interrupted: ${info.error}` : 'Download interrupted';
        sendProgressToPopup(percentage, message, '', downloadId);
        rejectPendingChromeDownload(chromeDownloadId, new Error(message));
        downloadTaskRegistry.detachChromeDownload(chromeDownloadId);
      }
    });
  }

  const hasActiveWork = downloadTaskRegistry.getActiveCount() > 0 || downloadTaskRegistry.getTrackedChromeDownloadIds().length > 0;
  if (!hasActiveWork) {
    scheduleOffscreenIdleClose();
  }
});

// Clean up offscreen document when extension shuts down
chrome.runtime.onSuspend.addListener(() => {
  console.log(" Extension suspending, cleaning up offscreen document...");
  closeOffscreenDocument().catch(console.error);
});

console.log(" Universal background script loaded and listening for events.");
// Ensure DNR rules for googlevideo and Skool video hosts (add Origin/Referer)
async function ensureDnrRules() {
  try {
    // YouTube: googlevideo.com (media) ---------------------------------------
    const rule = {
      id: 10001,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.youtube.com' },
          { header: 'referer', operation: 'set', value: 'https://www.youtube.com/' }
        ]
      },
      condition: {
        requestDomains: ['googlevideo.com'],
        resourceTypes: ['xmlhttprequest','media','main_frame','other']
      }
    };
    // YouTube site calls -----------------------------------------------------
    const rule2 = {
      id: 10002,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.youtube.com' },
          { header: 'referer', operation: 'set', value: 'https://www.youtube.com/' },
          { header: 'x-origin', operation: 'set', value: 'https://www.youtube.com' }
        ]
      },
      condition: {
        requestDomains: ['www.youtube.com'],
        resourceTypes: ['xmlhttprequest','other']
      }
    };
    // YouTube internal API ---------------------------------------------------
    const rule3 = {
      id: 10003,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.youtube.com' },
          { header: 'referer', operation: 'set', value: 'https://www.youtube.com/' },
          { header: 'x-origin', operation: 'set', value: 'https://www.youtube.com' }
        ]
      },
      condition: {
        requestDomains: ['youtubei.googleapis.com'],
        resourceTypes: ['xmlhttprequest','other']
      }
    };

    // Skool: Manifest host (HLS master/variant playlists) -------------------
    const skoolRuleManifest = {
      id: 10011,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.skool.com' },
          { header: 'referer', operation: 'set', value: 'https://www.skool.com/' }
        ]
      },
      condition: {
        requestDomains: ['stream.video.skool.com'],
        resourceTypes: ['xmlhttprequest','media','other']
      }
    };

    // Skool: Segment CDN host (TS/CMF segments) -----------------------------
    const skoolRuleSegments = {
      id: 10012,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.skool.com' },
          { header: 'referer', operation: 'set', value: 'https://www.skool.com/' }
        ]
      },
      condition: {
        requestDomains: ['fastly.video.skool.com'],
        resourceTypes: ['xmlhttprequest','media','other']
      }
    };
    // Skool: Generic video host (catch-all for other subdomains) ------------
    const skoolRuleSegmentsGeneric = {
      id: 10013,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.skool.com' },
          { header: 'referer', operation: 'set', value: 'https://www.skool.com/' }
        ]
      },
      condition: {
        requestDomains: ['video.skool.com'],
        resourceTypes: ['xmlhttprequest','media','other']
      }
    };
    // New: BunnyCDN VOD domains used by some Skool videos ------------------
    const skoolRuleBunny = {
      id: 10014,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.skool.com' },
          { header: 'referer', operation: 'set', value: 'https://www.skool.com/' }
        ]
      },
      condition: {
        requestDomains: ['b-cdn.net'],
        resourceTypes: ['xmlhttprequest','media','other']
      }
    };
    // GoHighLevel content CDN (apisystem.tech) --------------------------------
    const ghlRule = {
      id: 10021,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://join.highleveltechie.com' },
          { header: 'referer', operation: 'set', value: 'https://join.highleveltechie.com/' }
        ]
      },
      condition: {
        requestDomains: ['content.apisystem.tech'],
        resourceTypes: ['xmlhttprequest','media','other']
      }
    };

    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [10001, 10002, 10003, 10011, 10012, 10013, 10014, 10021],
      addRules: [rule, rule2, rule3, skoolRuleManifest, skoolRuleSegments, skoolRuleSegmentsGeneric, skoolRuleBunny, ghlRule]
    });
    console.log(' DNR rule installed for googlevideo headers');
    console.log(' DNR rule installed for youtubei headers');
    console.log(' DNR rules installed for Skool video hosts (manifest + segments)');
    console.log(' DNR rule installed for BunnyCDN (b-cdn.net) video hosts');
    console.log(' DNR rule installed for apisystem.tech (GHL content)');
  } catch (e) {
    console.warn(' Failed to install DNR rule:', e?.message);
  }
}

// Kick off DNR setup
ensureDnrRules();
