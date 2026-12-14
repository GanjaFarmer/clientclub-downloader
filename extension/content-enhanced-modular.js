// =================================================================================================
//
//        UNIFIED CONTENT SCRIPT - MULTI-PLATFORM VIDEO DETECTOR (MODULAR)
//
// =================================================================================================

// Shared utility: aggressively remove any overlay artifacts injected by this extension
function removeClientClubOverlays() {
  try {
    document.querySelectorAll('[data-clientclub-overlay]').forEach((el) => {
      try { el.remove(); } catch (_) {
        if (el && el.parentNode) {
          try { el.parentNode.removeChild(el); } catch (_) {}
        }
      }
    });
    if (typeof window !== 'undefined') {
      try {
        const frames = Array.from(document.querySelectorAll('iframe'));
        frames.forEach((frame) => {
          try {
            const doc = frame.contentDocument;
            if (!doc) return;
            doc.querySelectorAll('[data-clientclub-overlay]').forEach((el) => {
              try { el.remove(); } catch (_) {
                if (el && el.parentNode) {
                  try { el.parentNode.removeChild(el); } catch (_) {}
                }
              }
            });
          } catch (_) {}
        });
      } catch (_) {}
    }
  } catch (_) {}
}

try { if (typeof globalThis !== 'undefined') globalThis.__removeClientClubOverlays = removeClientClubOverlays; } catch (_) {}

// Lesson navigation tracking for GoHighLevel course players (ClientClub, GoKollab). Right after an
// SPA "Next lesson" the page still holds the previous lesson's playlists and the new <video> has no
// duration yet, so the background must not take the old playlist (live: the previous lesson's video
// was saved while the next one was on screen). This records when the lesson last changed (page URL,
// a new <video> element, a new media src) and when each .m3u8 was first requested (Resource Timing
// startTime, the same clock as performance.now()). getM3U8Candidates replies with a snapshot.
function serpGhlLessonTracker() {
  try {
    if (globalThis.__serpGhlLesson) return globalThis.__serpGhlLesson;
    const now = () => { try { return performance.now(); } catch (_) { return Date.now(); } };
    const pageKey = () => { try { return String(location.href || '').split('#')[0]; } catch (_) { return ''; } };
    const playerVideo = () => {
      try {
        return document.querySelector('.video-player-container video, video#plyr-video, .plyr__video-wrapper video') ||
          document.querySelector('video');
      } catch (_) { return null; }
    };
    const state = { href: pageKey(), video: null, src: '', navigatedAt: null, firstSeen: new Map() };
    const noteSeen = (name, at) => {
      const url = String(name || '').trim();
      if (!url.includes('.m3u8') || state.firstSeen.has(url)) return;
      state.firstSeen.set(url, Number.isFinite(at) ? at : now());
      if (state.firstSeen.size > 1000) state.firstSeen.delete(state.firstSeen.keys().next().value);
    };
    const checkUrl = () => {
      const href = pageKey();
      if (href && href !== state.href) {
        state.href = href;
        state.navigatedAt = now();
      }
    };
    const check = () => {
      checkUrl();
      const video = playerVideo();
      if (!video) return;
      if (state.video && video !== state.video) {
        state.navigatedAt = now();
        state.src = '';
      }
      state.video = video;
      const src = String(video.currentSrc || video.getAttribute('src') || '');
      if (src) {
        if (state.src && src !== state.src) state.navigatedAt = now();
        state.src = src;
      }
    };
    const snapshot = (urls) => {
      check();
      const seenAt = {};
      for (const value of Array.isArray(urls) ? urls : []) {
        const url = String(value || '').trim();
        if (!url) continue;
        let at = state.firstSeen.get(url);
        if (!Number.isFinite(at)) {
          try {
            const entries = performance.getEntriesByName(url) || [];
            if (entries.length) at = entries[0].startTime;
          } catch (_) {}
        }
        if (Number.isFinite(at)) seenAt[url] = at;
      }
      const duration = Number(state.video && state.video.duration);
      return {
        navigatedAt: state.navigatedAt,
        duration: Number.isFinite(duration) && duration > 0 ? duration : null,
        seenAt,
        now: now(),
      };
    };
    if (typeof PerformanceObserver === 'function') {
      const observer = new PerformanceObserver((list) => {
        try { list.getEntries().forEach((entry) => noteSeen(entry && entry.name, entry && entry.startTime)); } catch (_) {}
      });
      observer.observe({ type: 'resource', buffered: true });
    }
    ['loadstart', 'emptied', 'loadedmetadata', 'durationchange'].forEach((type) => {
      try { document.addEventListener(type, check, true); } catch (_) {}
    });
    try { window.addEventListener('popstate', checkUrl); } catch (_) {}
    try {
      const nav = globalThis.navigation;
      if (nav && typeof nav.addEventListener === 'function') nav.addEventListener('currententrychange', checkUrl);
    } catch (_) {}
    try { new MutationObserver(checkUrl).observe(document.documentElement, { childList: true, subtree: true }); } catch (_) {}
    check();
    const api = { check, snapshot };
    globalThis.__serpGhlLesson = api;
    return api;
  } catch (_) {
    return null;
  }
}

serpGhlLessonTracker();
try {
  if (typeof globalThis !== 'undefined' && !globalThis.__clientclub_overlay_interval__) {
    globalThis.__clientclub_overlay_interval__ = setInterval(() => {
      try {
        if (typeof globalThis !== 'undefined' && globalThis.__CLIENTCLUB_GATE_ALLOWED__ === false) {
          removeClientClubOverlays();
        }
      } catch (_) {}
    }, 1500);
  }
} catch (_) {}

// Hard guard: only run on ClientClub/HighLevel pages. If identifiers are not present,
// abort this script immediately so overlays and detections never run elsewhere.
(() => {
  try {
    const host = (typeof location !== 'undefined' && location.hostname) ? location.hostname : '';
    const metaTag = document.querySelector('meta[name="x-cp-build-version"]');
    const assetCheck = document.querySelector('script[src*="clientclub.net"], link[href*="clientclub.net"]');
    const idCheck = document.getElementById('clientportal-siteCustomHeader');

    // Extra diagnostics: count all potential asset matches and log first few
    let scriptMatches = [];
    let linkMatches = [];
    try { scriptMatches = Array.from(document.querySelectorAll('script[src*="clientclub.net"]')).map(e => e.src).slice(0, 3); } catch (_) {}
    try { linkMatches = Array.from(document.querySelectorAll('link[href*="clientclub.net"]')).map(e => e.href).slice(0, 3); } catch (_) {}

    const isClientClub = !!assetCheck || !!metaTag || !!idCheck;
    const activationReason = isClientClub
      ? (metaTag ? 'meta:x-cp-build-version' : (idCheck ? 'id:clientportal-siteCustomHeader' : (assetCheck ? 'asset:clientclub.net' : 'unknown')))
      : 'none';

    try { globalThis.__CLIENTCLUB_GATE_ALLOWED__ = isClientClub; } catch (_) {}

    // Summary log for gating diagnostics - only log when debug mode is explicitly enabled or when activated
    try {
      if (isClientClub || (typeof globalThis !== 'undefined' && globalThis.SiteConfig && globalThis.SiteConfig.LOG_LEVEL === 'debug')) {
        console.log('[ClientClub Detector] host=%s metaTag=%s idCheck=%s assetMatch=%s scriptMatches=%o linkMatches=%o',
          host, !!metaTag, !!idCheck, !!assetCheck, scriptMatches, linkMatches);
        console.log('[ClientClub Detector] decision=%s reason=%s', isClientClub ? 'ACTIVATE' : 'EXIT', activationReason);
      }
    } catch (_) {}

    // Mirror gating decision to background for centralized logs
    try {
      const decision = isClientClub ? 'ACTIVATE' : 'EXIT';
      chrome.runtime?.sendMessage?.({
        type: 'GATING_DIAGNOSTIC',
        payload: {
          app: 'ClientClub',
          host,
          meta: !!metaTag,
          id: !!idCheck,
          asset: !!assetCheck,
          scriptMatches,
          linkMatches,
          decision,
          reason: activationReason,
        }
      });
    } catch (_) {}

    if (!isClientClub) {
      try {
        removeClientClubOverlays();
        if (typeof globalThis !== 'undefined') {
          globalThis.__CLIENTCLUB_GATE_ALLOWED__ = false;
        }
      } catch (_) {}
      try {
        const styleId = '__clientclub_overlay_blocker__';
        const cssRule = '[data-clientclub-overlay]{display:none !important;}';
        let styleEl = document.getElementById(styleId);
        if (!styleEl) {
          styleEl = document.createElement('style');
          styleEl.id = styleId;
          (document.head || document.documentElement).appendChild(styleEl);
        }
        if (styleEl.textContent !== cssRule) {
          styleEl.textContent = cssRule;
        }
      } catch (_) {}
      try {
        const observer = new MutationObserver(() => {
          try { removeClientClubOverlays(); } catch (_) {}
        });
        observer.observe(document.documentElement || document.body, { childList: true, subtree: true });
        setTimeout(() => {
          try { observer.disconnect(); } catch (_) {}
        }, 10000);
      } catch (_) {}
      try { chrome.runtime.onMessage.addListener(() => {}); } catch (_) {}
      // Graceful early exit on unsupported pages.
      try { window.embeddedVideoDetectorLoaded = true; } catch (_) {}
      return;
    } else {
      try {
        const blocker = document.getElementById('__clientclub_overlay_blocker__');
        if (blocker && blocker.parentNode) {
          blocker.parentNode.removeChild(blocker);
        }
        if (typeof globalThis !== 'undefined') {
          globalThis.__CLIENTCLUB_GATE_ALLOWED__ = true;
        }
      } catch (_) {}
      try { console.log('[ClientClub Downloader] HighLevel/ClientClub platform detected. Initializing...'); } catch (_) {}
    }
  } catch (e) {
    // If our gating logic itself errors, fail-safe exit
    try { globalThis.__CLIENTCLUB_GATE_ALLOWED__ = false; } catch (_) {}
    try {
      removeClientClubOverlays();
      const styleId = '__clientclub_overlay_blocker__';
      const cssRule = '[data-clientclub-overlay]{display:none !important;}';
      let styleEl = document.getElementById(styleId);
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = styleId;
        (document.head || document.documentElement).appendChild(styleEl);
      }
      if (styleEl.textContent !== cssRule) {
        styleEl.textContent = cssRule;
      }
    } catch (_) {}
    try {
       const observer = new MutationObserver(() => {
         try { removeClientClubOverlays(); } catch (_) {}
       });
       observer.observe(document.documentElement || document.body, { childList: true, subtree: true });
       setTimeout(() => {
         try { observer.disconnect(); } catch (_) {}
       }, 10000);
     } catch (_) {}
    // Silent exit - this is expected behavior when not on a ClientClub site
    // No need to log warnings for normal gating behavior
    try { chrome.runtime.onMessage.addListener(() => {}); } catch (_) {}
    try { window.embeddedVideoDetectorLoaded = true; } catch (_) {}
    return;
  }
})();

// Hard guard: if injected on Skool or Circle, no-op immediately for Kajabi extension
try {
  const h = location.hostname;
  if (/(^|\.)skool\.com$/i.test(h) || /(^|\.)video\.skool\.com$/i.test(h) || /(^|\.)circle\.so$/i.test(h) || /(^|\.)circle\.com$/i.test(h)) {
    console.log('[ClientClub Downloader] Disabled on this site.');
    try { chrome.runtime.onMessage.addListener(() => {}); } catch (_) {}
    if (true) { throw new Error('__EXT_DISABLED_SITE__'); }
  }
} catch (_) {}

const SKOOL_CONTROL_EVENTS = {
  cancel: 'skoolDownloader:cancelDownload',
  clear: 'skoolDownloader:clearCompleted',
  cancelAll: 'skoolDownloader:cancelAll'
};

let controlEventsRegistered = false;

function requestDownloadCancel(downloadId) {
  if (!downloadId) {
    console.warn('⚠️ cancel event received without a downloadId');
    return false;
  }

  let handled = false;

  if (window.globalDownloadManager && typeof window.globalDownloadManager.cancelDownload === 'function') {
    try {
      window.globalDownloadManager.cancelDownload(downloadId);
      handled = true;
    } catch (error) {
      console.error('❌ Download manager cancel failed:', error);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime) {
    try {
      chrome.runtime
        .sendMessage({ action: 'cancelDownload', downloadId })
        .catch((error) => {
          console.error('❌ Cancel request failed:', error);
        });
      handled = true;
    } catch (error) {
      console.error('❌ Chrome runtime error:', error);
    }
  }

  return handled;
}

function requestClearCompletedDownloads() {
  let handled = false;

  if (window.globalDownloadManager && typeof window.globalDownloadManager.clearCompletedDownloads === 'function') {
    try {
      window.globalDownloadManager.clearCompletedDownloads();
      handled = true;
    } catch (error) {
      console.error('❌ Failed to clear completed downloads via manager:', error);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime) {
    try {
      chrome.runtime
        .sendMessage({ action: 'clearCompletedDownloads' })
        .catch((error) => {
          console.error('❌ clearCompletedDownloads request failed:', error);
        });
      handled = true;
    } catch (error) {
      console.error('❌ Chrome runtime error:', error);
    }
  }

  return handled;
}

function requestCancelAllDownloads() {
  let handled = false;

  if (window.globalDownloadManager && typeof window.globalDownloadManager.cancelAllDownloads === 'function') {
    try {
      window.globalDownloadManager.cancelAllDownloads();
      handled = true;
    } catch (error) {
      console.error('❌ Download manager cancelAll failed:', error);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime) {
    try {
      chrome.runtime
        .sendMessage({ action: 'cancelAllDownloads' })
        .catch((error) => {
          console.error('❌ Cancel all request failed:', error);
        });
      handled = true;
    } catch (error) {
      console.error('❌ Chrome runtime error:', error);
    }
  }

  return handled;
}

function ensureControlEventsRegistered() {
  if (controlEventsRegistered) {
    return;
  }

  try {
    document.addEventListener(SKOOL_CONTROL_EVENTS.cancel, (event) => {
      try {
        requestDownloadCancel(event?.detail?.downloadId);
      } catch (error) {
        console.error('❌ Failed to process cancel event:', error);
      }
    });

    document.addEventListener(SKOOL_CONTROL_EVENTS.clear, () => {
      try {
        requestClearCompletedDownloads();
      } catch (error) {
        console.error('❌ Failed to process clear event:', error);
      }
    });

    document.addEventListener(SKOOL_CONTROL_EVENTS.cancelAll, () => {
      try {
        requestCancelAllDownloads();
      } catch (error) {
        console.error('❌ Failed to process cancel-all event:', error);
      }
    });

    controlEventsRegistered = true;
  } catch (error) {
    console.error('❌ Failed to register control event listeners:', error);
  }
}



ensureControlEventsRegistered();

// Prevent multiple executions
if (window.embeddedVideoDetectorLoaded) {
} else {
  window.embeddedVideoDetectorLoaded = true;

  // =================================================================================
  // MODULAR DETECTOR IMPORTS
  // =================================================================================
  let videoDetector;
  
  // Dynamic import to load the video detector modules
  const loadVideoDetectors = async (attempt = 1) => {
    try {
      // Resolve URL via Chrome API for reliability across frames/contexts
      const moduleUrl = chrome.runtime.getURL('detectors/video-detector.js');
      const module = await import(moduleUrl);
      videoDetector = module;
      console.log('📹 Video detector modules loaded successfully');
    } catch (error) {
      console.error('❌ Failed to load video detector modules:', error);
      // Fallback: fetch module source, rewrite relative imports to absolute extension URLs, then import from a Blob URL
      try {
        const baseUrl = chrome.runtime.getURL('detectors/');
        const srcUrl = baseUrl + 'video-detector.js';
        const res = await fetch(srcUrl, { cache: 'no-store' });
        if (!res.ok) throw new Error(`fetch ${srcUrl} -> ${res.status}`);
        let code = await res.text();
        code = code.replace(/from\s+['"]\.\/([\w-]+\.js)['"]/g, (m, p1) => `from '${baseUrl}${p1}'`);
        const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        const mod = await import(blobUrl);
        URL.revokeObjectURL(blobUrl);
        videoDetector = mod;
        console.log('📦 Loaded video detectors via blob fallback');
        return;
      } catch (fallbackErr) {
        console.error('❌ Fallback blob import failed:', fallbackErr);
        if (attempt < 3) {
          const backoff = 300 * attempt;
          console.log(`⏳ Retrying detector load in ${backoff}ms (attempt ${attempt + 1}/3)`);
          setTimeout(() => loadVideoDetectors(attempt + 1).catch(() => {}), backoff);
        } else {
          throw error;
        }
      }
    }
  };

  // Initialize video detectors
  loadVideoDetectors().catch(error => {
    console.error('❌ Failed to initialize video detectors:', error);
  });

  // =================================================================================
  // INDEXEDDB HELPER (for Content Script) - Updated to match offscreen storage
  // =================================================================================
  const DB_NAME = "LoomDownloaderDB";
  const STORE_NAME = "fileStore";
  const DB_VERSION = 1;

  function openDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };

      request.onsuccess = (event) => {
        resolve(event.target.result);
      };

      request.onerror = (event) => {
        reject(event.target.error);
      };
    });
  }

  async function setSegment(key, value) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.put(value, key);

      // Wait for the entire transaction to complete, not just the request
      transaction.oncomplete = () => {
        resolve(true);
      };

      transaction.onerror = (event) => {
        reject(event.target.error);
      };

      request.onerror = (event) => {
        reject(event.target.error);
      };
    });
  }

  async function getSegment(key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(key);
      request.onsuccess = (event) => resolve(event.target.result);
      request.onerror = (event) => reject(event.target.error);
    });
  }

  async function verifyAllSegments(downloadId, totalSegments) {
    console.error(
      `🔍🔍 VERIFY FUNCTION CALLED: ${totalSegments} segments, downloadId: ${downloadId}`
    );

    for (let i = 0; i < totalSegments; i++) {
      const segmentKey = `skool_segment_${downloadId}_${i}`;

      // Add detailed logging for first few segments
      if (i < 5) {
        console.error(`🔍 Checking segment ${i} with key: ${segmentKey}`);
      }

      const segmentData = await getSegment(segmentKey);

      if (!segmentData) {
        console.error(
          `❌ MISSING SEGMENT ${i}: key=${segmentKey}, data=${segmentData}`
        );
        throw new Error(
          `Segment ${i} not found in storage after download (key: ${segmentKey})`
        );
      }

      // Add detailed logging for first few segments
      if (i < 5) {
        console.error(
          `✅ Segment ${i} found: ${segmentData ? "YES" : "NO"}, size: ${
            segmentData ? segmentData.byteLength || segmentData.length : "N/A"
          }`
        );
      }
    }

    console.error(`✅ All ${totalSegments} segments verified successfully!`);
    return true;
  }

  // =================================================================================
  // VIDEO DETECTION WRAPPER FUNCTIONS
  // =================================================================================

  /**
   * Find the first available video using modular detectors
   */
  async function findFirstAvailableVideo() {
    // Wait for video detectors to be loaded
    if (!videoDetector) {
      await loadVideoDetectors();
    }

    try {
      console.log("🔍 Using modular video detection...");
      const detectedVideo = await videoDetector.detectVideo();
      
      if (detectedVideo) {
        try {
          if (String(detectedVideo.platform || '').toLowerCase() === 'gohighlevel') {
            const context = getGoHighLevelLessonContextFromDom(detectedVideo.pageUrl || location.href);
            if (context?.title) {
              detectedVideo.title = context.title;
            }
            detectedVideo.lessonContextTitle = context?.title || '';
            detectedVideo.lessonPageTitle = context?.pageTitle || '';
            detectedVideo.lessonCandidates = Array.isArray(context?.candidates) ? context.candidates.slice(0, 10) : [];
          }
        } catch (_) {}
        console.log("✅ Found video using modular detectors:", detectedVideo.platform);
        return sanitizeVideoInfoForMessaging(detectedVideo);
      }
    } catch (error) {
      console.error("❌ Error in modular video detection:", error);
    }

    console.log("❌ No videos found");
    return null;
  }

  function sanitizeVideoInfoForMessaging(value, seen = new WeakSet()) {
    if (value === null || value === undefined) return value;

    const valueType = typeof value;
    if (valueType === "string" || valueType === "number" || valueType === "boolean") {
      return value;
    }
    if (valueType === "bigint") {
      return Number(value);
    }
    if (valueType === "function" || valueType === "symbol") {
      return undefined;
    }

    if (valueType === "object") {
      // DOM nodes and window objects are not serializable over runtime messaging
      if ((typeof Node !== "undefined" && value instanceof Node) ||
          (typeof Window !== "undefined" && value instanceof Window)) {
        return undefined;
      }
      if (value instanceof URL) {
        return value.toString();
      }
      if (value instanceof Date) {
        return value.toISOString();
      }
      if (value instanceof Error) {
        return {
          name: value.name,
          message: value.message,
        };
      }

      if (Array.isArray(value)) {
        return value
          .map((item) => sanitizeVideoInfoForMessaging(item, seen))
          .filter((item) => item !== undefined);
      }

      if (seen.has(value)) {
        return undefined;
      }
      seen.add(value);

      const out = {};
      for (const [key, nestedValue] of Object.entries(value)) {
        // Known non-serializable video detector references
        if (key === "element" || key === "node" || key === "el" || key === "target") {
          continue;
        }
        const sanitized = sanitizeVideoInfoForMessaging(nestedValue, seen);
        if (sanitized !== undefined) {
          out[key] = sanitized;
        }
      }
      return out;
    }

    return undefined;
  }

  function sanitizeVideoInfoListForMessaging(values) {
    if (!Array.isArray(values)) return [];
    return values
      .map((entry) => sanitizeVideoInfoForMessaging(entry))
      .filter((entry) => !!entry);
  }

  function normalizeLessonTitleCandidate(rawTitle) {
    let text = String(rawTitle || '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    text = text.replace(/^\d+\s*[.)\-:]*\s*/, '');
    const slashParts = text.split('/').map((part) => part.trim()).filter(Boolean);
    if (slashParts.length > 1) {
      text = slashParts[slashParts.length - 1];
    }
    text = text.replace(/^[\s|:,\-]+|[\s|:,\-]+$/g, '').trim();
    return text;
  }

  function isGenericLessonTitle(title) {
    const normalized = String(title || '').trim().toLowerCase();
    if (!normalized) return true;
    const blocked = new Set([
      'membership',
      'memberships',
      'products',
      'product',
      'courses',
      'course',
      'course contents',
      'lessons',
      'about this lesson',
      'welcome to the course',
    ]);
    return blocked.has(normalized);
  }

  function isWeakLessonLeafTitle(title) {
    const normalized = String(title || '').trim().toLowerCase();
    const weak = new Set([
      'session recording',
      'recording',
      'replay',
      'lesson recording',
      'watch recording',
      'watch replay',
    ]);
    return weak.has(normalized);
  }

  function scoreGoHighLevelLessonTitle(title, pageTitle = '') {
    const value = normalizeLessonTitleCandidate(title);
    if (!value) return Number.NEGATIVE_INFINITY;

    let score = 0;
    if (isGenericLessonTitle(value)) score -= 200;
    if (isWeakLessonLeafTitle(value)) score -= 60;
    if (/\b(week|module|chapter|day|lesson|session)\b/i.test(value)) score += 45;
    if (/\b(week|module|chapter|day|lesson|session)\s*\d+/i.test(value)) score += 35;
    if (value.includes(':')) score += 20;
    if (value.includes('/')) score += 10;
    if (pageTitle && normalizeLessonTitleCandidate(pageTitle).includes(value)) score += 15;
    score += Math.min(value.length, 120);
    return score;
  }

  function selectBestGoHighLevelLessonTitle(candidates, pageTitle = '') {
    const uniqueCandidates = [];
    const seen = new Set();
    for (const rawCandidate of candidates || []) {
      const candidate = normalizeLessonTitleCandidate(rawCandidate);
      if (!candidate) continue;
      const key = candidate.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      uniqueCandidates.push(candidate);
    }

    const ranked = uniqueCandidates
      .map((candidate) => ({ candidate, score: scoreGoHighLevelLessonTitle(candidate, pageTitle) }))
      .sort((left, right) => right.score - left.score);

    const best = ranked[0]?.candidate || '';
    if (!best) return '';

    const weakLeaf = uniqueCandidates.find((candidate) => isWeakLessonLeafTitle(candidate));
    if (weakLeaf && best !== weakLeaf && !best.toLowerCase().includes(weakLeaf.toLowerCase()) && !isWeakLessonLeafTitle(best)) {
      return `${best} / ${weakLeaf}`;
    }

    return best;
  }

  function extractPostIdFromUrl(url) {
    try {
      const match = String(url || '').match(/\/posts\/([^/?#]+)/i);
      return match && match[1] ? match[1] : '';
    } catch (_) {
      return '';
    }
  }

  function getGoHighLevelLessonContextFromDom(pageUrl = '') {
    const candidates = [];
    const pushCandidate = (value) => {
      const normalized = normalizeLessonTitleCandidate(value);
      if (normalized) candidates.push(normalized);
    };
    const pushFromSelector = (selector) => {
      try {
        document.querySelectorAll(selector).forEach((node) => {
          pushCandidate(node?.textContent || '');
        });
      } catch (_) {}
    };

    const postId = extractPostIdFromUrl(pageUrl) || extractPostIdFromUrl(location.href);

    pushFromSelector('a.active-link-item[href*="/posts/"]');
    pushFromSelector('[class*="breadcrumb"] .active-link-item');
    pushFromSelector('.category-item-container.active .category-item-content h5.cat-lesson-title');
    pushFromSelector('.category-item-container.active .category-item-content h5');
    pushFromSelector('.category-item-container.active .category-item-content');

    if (postId) {
      let postRoot = null;
      try {
        postRoot = document.getElementById(postId);
      } catch (_) {}
      if (postRoot) {
        try {
          postRoot.querySelectorAll('.category-item-content h5.cat-lesson-title, .category-item-content h5, h5.cat-lesson-title, .category-item-content').forEach((node) => {
            pushCandidate(node?.textContent || '');
          });
        } catch (_) {}
      }
      try {
        const postLink = document.querySelector(`a[href*="/posts/${postId}"].active-link-item, a[href*="/posts/${postId}"]`);
        if (postLink) pushCandidate(postLink.textContent || '');
      } catch (_) {}
    }

    pushFromSelector('.active-link-item');

    try {
      const bodyLines = String(document.body?.innerText || '')
        .split('\n')
        .map((line) => String(line || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      const breadcrumbLine = bodyLines.find((line) => line.includes('/') && /\b(week|module|chapter|lesson|session)\b/i.test(line));
      if (breadcrumbLine) {
        const parts = breadcrumbLine.split('/').map((part) => normalizeLessonTitleCandidate(part)).filter(Boolean);
        parts.forEach(pushCandidate);
        if (parts.length >= 2 && isWeakLessonLeafTitle(parts[parts.length - 1])) {
          pushCandidate(`${parts[parts.length - 2]} - ${parts[parts.length - 1]}`);
        }
      }
    } catch (_) {}

    const pageTitle = normalizeLessonTitleCandidate(document.title || '');
    let bestTitle = selectBestGoHighLevelLessonTitle(candidates, pageTitle);
    if (!bestTitle && !isGenericLessonTitle(pageTitle)) bestTitle = pageTitle;
    const uniqueCandidates = Array.from(new Set(candidates.map((candidate) => normalizeLessonTitleCandidate(candidate)).filter(Boolean)));

    return {
      title: bestTitle || '',
      postId,
      pageTitle,
      candidates: uniqueCandidates.slice(0, 10),
    };
  }

  /**
   * Platform-specific detection wrapper functions
   */
  const findLoomEmbed = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const v = await videoDetector.detectVideo();
    return v && v.platform === 'Loom' ? sanitizeVideoInfoForMessaging(v) : null;
  };

  const findAllLoomEmbeds = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const allVideos = await videoDetector.detectAllVideos();
    return sanitizeVideoInfoListForMessaging(allVideos.filter(video => video.platform === 'Loom'));
  };

  const findVimeoEmbed = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const v = await videoDetector.detectVideo();
    return v && v.platform === 'Vimeo' ? sanitizeVideoInfoForMessaging(v) : null;
  };

  const extractVimeoPageInfo = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const v = await videoDetector.detectVideo();
    return v && v.platform === 'Vimeo' ? sanitizeVideoInfoForMessaging(v) : null;
  };

  const findYouTubeEmbed = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const v = await videoDetector.detectVideo();
    return v && v.platform === 'YouTube' ? sanitizeVideoInfoForMessaging(v) : null;
  };

  const extractYouTubePageInfo = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const v = await videoDetector.detectVideo();
    return v && v.platform === 'YouTube' ? sanitizeVideoInfoForMessaging(v) : null;
  };

  const findWistiaEmbed = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const v = await videoDetector.detectVideo();
    return v && v.platform === 'Wistia' ? sanitizeVideoInfoForMessaging(v) : null;
  };

  const isSiteNativeVideo = (videoInfo) => {
    const platform = String(videoInfo?.platform || '').toLowerCase();
    return platform === 'circle' || platform === 'gohighlevel';
  };

  const findCircleVideo = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const v = await videoDetector.detectVideo();
    return isSiteNativeVideo(v) ? sanitizeVideoInfoForMessaging(v) : null;
  };

  const findCircleNativeVideo = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const v = await videoDetector.detectVideo();
    return isSiteNativeVideo(v) ? sanitizeVideoInfoForMessaging(v) : null;
  };

  const findAllCircleVideos = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const allVideos = await videoDetector.detectAllVideos();
    return sanitizeVideoInfoListForMessaging(allVideos.filter(video => video.platform === 'Circle'));
  };

  const findSkoolNativeVideo = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const v = await videoDetector.detectVideo();
    return v && v.platform === 'Skool' ? sanitizeVideoInfoForMessaging(v) : null;
  };

  const findAllSkoolNativeVideos = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const allVideos = await videoDetector.detectAllVideos();
    return sanitizeVideoInfoListForMessaging(allVideos.filter(video => video.platform === 'Skool'));
  };

  // =================================================================================
  // THUMBNAIL FETCHING (FROM CONTENT SCRIPT - NO CORS ISSUES)
  // =================================================================================

  /**
   * Fetches thumbnail from content script context to avoid CORS issues
   * @param {string} url - The thumbnail URL to fetch
   * @returns {Object} Result object with success/failure info and dataUrl
   */
  async function fetchThumbnailFromContentScript(url) {
    const started = performance.now();
    const resultBase = { source: 'content-script', url };
    try {
      console.log("🖼️ Content Script: Fetching thumbnail:", url);

      let response;
      try {
        response = await fetch(url, { method: 'GET', mode: 'cors', cache: 'no-store' });
      } catch (networkErr) {
        // Network / CSP / CORS failure at fetch level
        console.warn('⚠️ Fetch threw before response (likely CORS/CSP). Will attempt background proxy.', networkErr);
        return await proxyThumbnailFallback(url, 'fetch-throw', networkErr?.message || String(networkErr), started, resultBase);
      }

      if (!response || !response.ok) {
        const statusInfo = response ? `HTTP ${response.status} ${response.statusText}` : 'NO_RESPONSE';
        console.warn('⚠️ Thumbnail fetch non-OK in content script:', statusInfo, '— attempting background proxy');
        return await proxyThumbnailFallback(url, 'non-ok', statusInfo, started, resultBase);
      }

      let blob;
      try {
        blob = await response.blob();
      } catch (blobErr) {
        console.warn('⚠️ Could not read blob (maybe opaque / blocked). Falling back to proxy.', blobErr);
        return await proxyThumbnailFallback(url, 'blob-read-failed', blobErr?.message || String(blobErr), started, resultBase);
      }

      const reader = new FileReader();
      return await new Promise((resolve) => {
        reader.onload = () => {
          const elapsed = Math.round(performance.now() - started);
            console.log(`✅ Content script thumbnail fetch successful (${elapsed}ms)`);
            resolve({ success: true, dataUrl: reader.result, elapsed, ...resultBase });
        };
        reader.onerror = () => {
          console.error('❌ FileReader failed, attempting proxy fallback');
          proxyThumbnailFallback(url, 'filereader-error', 'FileReader failed', started, resultBase).then(resolve);
        };
        reader.readAsDataURL(blob);
      });
    } catch (error) {
      console.error('❌ Unexpected thumbnail fetch error (content script):', error);
      return await proxyThumbnailFallback(url, 'unexpected', error?.message || String(error), started, resultBase);
    }
  }

  async function proxyThumbnailFallback(url, reason, detail, started, meta) {
    try {
      const proxyStart = performance.now();
      const resp = await chrome.runtime.sendMessage({ action: 'loadThumbnailProxy', url });
      const elapsed = Math.round(performance.now() - started);
      if (resp && resp.success) {
        console.log(`🖼️ Proxy fallback success after content failure (${reason}) in ${elapsed}ms`);
        return { success: true, dataUrl: resp.dataUrl, fallback: true, reason, detail, elapsed, ...meta, source: 'proxy-fallback' };
      }
      console.warn('⚠️ Proxy fallback failed:', resp?.error);
      return { success: false, error: resp?.error || 'Proxy fallback failed', reason, detail, elapsed, ...meta, source: 'proxy-fallback' };
    } catch (e) {
      const elapsed = Math.round(performance.now() - started);
      console.error('❌ Proxy fallback threw:', e);
      return { success: false, error: e?.message || String(e), reason, detail, elapsed, ...meta, source: 'proxy-fallback' };
    }
  }

  // =================================================================================
  // SKOOL VIDEO DIRECT DOWNLOAD (AUTHENTICATED CONTENT SCRIPT APPROACH)
  // =================================================================================

  // Global state for tracking active downloads
  const activeSkoolDownloads = new Map();

  class ConcurrencyLimiter {
    constructor(maxConcurrent = 20) {
      this.maxConcurrent = maxConcurrent;
      this.running = 0;
      this.queue = [];
    }

    async add(task) {
      return new Promise((resolve, reject) => {
        this.queue.push({
          task,
          resolve,
          reject,
        });
        this.process();
      });
    }

    async process() {
      if (this.running >= this.maxConcurrent || this.queue.length === 0) {
        return;
      }

      this.running++;
      const { task, resolve, reject } = this.queue.shift();

      try {
        const result = await task();
        resolve(result);
      } catch (error) {
        reject(error);
      } finally {
        this.running--;
        this.process();
      }
    }
  }

  // Create concurrency limiter for segment downloads
  const downloadLimiter = new ConcurrencyLimiter(20);

  // Universal authenticated fetch function
  async function authenticatedFetch(url, options = {}) {
    const urlObj = new URL(url);
    // Use the full page URL as referrer to satisfy strict hotlink checks
    const referrer = location.href;
    const baseInit = {
      method: options.method || 'GET',
      // IMPORTANT: avoid adding non-safelisted headers to prevent CORS preflight
      headers: options.headers || undefined,
      body: options.body,
      mode: 'cors',
      cache: 'no-store',
      referrer,
      // Send full referrer for https->https to satisfy origin+path referrer checks
      referrerPolicy: 'no-referrer-when-downgrade',
      signal: options.signal,
      credentials: options.credentials || 'include',
    };
    console.log(`🔗 Fetching ${urlObj.hostname} with credentials=${baseInit.credentials}`);
    const response = await fetch(url, baseInit);
    if (!response.ok) {
      console.error('❌ Fetch failed:', response.status, response.statusText);
      throw new Error(`Fetch failed: ${response.status} ${response.statusText}`);
    }
    return response;
  }

  async function downloadSkoolVideoFromContentScript(m3u8Url, fileName) {
    console.log("🎬 Starting Skool video download:", { m3u8Url: m3u8Url.substring(0, 100) + "...", fileName });
    
    const downloadId = `skool_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    console.log("📥 Download ID:", downloadId);
    
    const abortController = new AbortController();
    activeSkoolDownloads.set(downloadId, {
      status: 'starting',
      progress: 0,
      fileName: fileName,
      startTime: Date.now(),
      abortController
    });

    try {
      // Show download progress immediately
      chrome.runtime.sendMessage({
        type: "showDownloadProgress",
        downloadId: downloadId,
        filename: fileName,
        downloaded: 0,
        total: 0,
        progress: 0,
        status: "Starting download..."
      });

      // Step 1: Fetch and parse the M3U8 manifest
      console.log("📋 Step 1: Fetching M3U8 manifest...");
      const manifestResponse = await authenticatedFetch(m3u8Url, { signal: abortController.signal });
      const manifestText = await manifestResponse.text();
      console.log("✅ Manifest fetched successfully");
      console.log("📋 Manifest preview:", manifestText.substring(0, 200) + "...");

      // Parse segment URLs from manifest
      const segmentLines = manifestText.split('\n').filter(line => 
        line && !line.startsWith('#') && line.trim().length > 0
      );
      
      if (segmentLines.length === 0) {
        throw new Error("No video segments found in M3U8 manifest");
      }

      console.log(`📊 Found ${segmentLines.length} video segments`);
      const totalSegments = segmentLines.length;

      // Update progress
      chrome.runtime.sendMessage({
        type: "showDownloadProgress", 
        downloadId: downloadId,
        filename: fileName,
        downloaded: 0,
        total: totalSegments,
        progress: 0,
        status: `Found ${totalSegments} segments`
      });

      // Step 2: Download all segments
      console.log("🎬 Step 2: Downloading video segments...");
      let completedSegments = 0;

      const segmentPromises = segmentLines.map((segmentUrl, index) => {
        return downloadLimiter.add(async () => {
          try {
            // Make segment URL absolute if needed
            const fullSegmentUrl = segmentUrl.startsWith('http') ? 
              segmentUrl : 
              new URL(segmentUrl, m3u8Url).href;

            const segmentResponse = await authenticatedFetch(fullSegmentUrl, { signal: abortController.signal });
            const segmentData = await segmentResponse.arrayBuffer();
            
            // Store segment in IndexedDB
            const segmentKey = `skool_segment_${downloadId}_${index}`;
            await setSegment(segmentKey, segmentData);
            
            completedSegments++;
            const progress = Math.round((completedSegments / totalSegments) * 100);
            
            console.log(`✅ Segment ${index + 1}/${totalSegments} downloaded (${progress}%)`);
            
            // Update progress
            chrome.runtime.sendMessage({
              type: "showDownloadProgress",
              downloadId: downloadId,
              filename: fileName,
              downloaded: completedSegments,
              total: totalSegments,
              progress: progress,
              status: `Downloaded ${completedSegments}/${totalSegments} segments`
            });

            return segmentData;
          } catch (error) {
            console.error(`❌ Failed to download segment ${index}:`, error);
            throw error;
          }
        });
      });

      // Wait for all segments to download
      await Promise.all(segmentPromises);
      
      // if aborted, subsequent fetches would have thrown; no extra check needed

      console.log("✅ All segments downloaded successfully");

      // Step 3: Verify all segments are in storage
      console.log("🔍 Step 3: Verifying all segments...");
      await verifyAllSegments(downloadId, totalSegments);

      // Step 4: Combine segments and trigger download
      console.log("🔗 Step 4: Combining segments and triggering download...");
      
      const allSegments = [];
      for (let i = 0; i < totalSegments; i++) {
        const segmentKey = `skool_segment_${downloadId}_${i}`;
        const segmentData = await getSegment(segmentKey);
        if (segmentData) {
          allSegments.push(new Uint8Array(segmentData));
        }
      }

      // Combine all segments into one file
      const totalLength = allSegments.reduce((sum, segment) => sum + segment.length, 0);
      const combinedVideo = new Uint8Array(totalLength);
      let offset = 0;
      
      for (const segment of allSegments) {
        combinedVideo.set(segment, offset);
        offset += segment.length;
      }

      console.log(`📁 Combined video file size: ${(combinedVideo.length / 1024 / 1024).toFixed(2)} MB`);

      // Create blob and download
      const videoBlob = new Blob([combinedVideo], { type: 'video/mp4' });
      const downloadUrl = URL.createObjectURL(videoBlob);

      // Create download link and click it
      const downloadLink = document.createElement('a');
      downloadLink.href = downloadUrl;
      downloadLink.download = fileName || 'skool_video.mp4';
      document.body.appendChild(downloadLink);
      downloadLink.click();
      document.body.removeChild(downloadLink);

      // Clean up object URL
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 60000);

      // Clean up segments from storage
      console.log("🧹 Cleaning up temporary segments...");
      for (let i = 0; i < totalSegments; i++) {
        const segmentKey = `skool_segment_${downloadId}_${i}`;
        try {
          const db = await openDB();
          const transaction = db.transaction(STORE_NAME, "readwrite");
          const store = transaction.objectStore(STORE_NAME);
          store.delete(segmentKey);
        } catch (error) {
          console.warn(`Warning: Could not clean up segment ${i}:`, error);
        }
      }

      // Update final progress
      chrome.runtime.sendMessage({
        type: "showDownloadProgress",
        downloadId: downloadId,
        filename: fileName,
        downloaded: totalSegments,
        total: totalSegments,
        progress: 100,
        status: "Download completed!"
      });

      activeSkoolDownloads.delete(downloadId);
      console.log("🎉 Skool video download completed successfully!");

    } catch (error) {
      console.error("❌ Skool video download failed:", error);
      
      // Update progress to show cancellation or error
      const statusMsg = (error && error.name === 'AbortError') ? 'Download cancelled' : `Download failed: ${error.message}`;
      chrome.runtime.sendMessage({
        type: "showDownloadProgress",
        downloadId: downloadId,
        filename: fileName,
        downloaded: 0,
        total: 0,
        progress: 0,
        status: statusMsg
      });

      activeSkoolDownloads.delete(downloadId);
      throw error;
    }
  }

  // =================================================================================
  // DOWNLOAD MANAGER INTEGRATION
  // =================================================================================
  let downloadManager, compatLayer;
  let createModularDownloadManager, createCompatibilityLayer;
  
  // Dynamic import to load the download manager integration helper
  const loadDownloadManager = async () => {
    try {
      // Use the chrome extension URL format for proper module loading
      const extensionId = chrome.runtime.id;
      const moduleUrl = `chrome-extension://${extensionId}/download-manager/integration-helper.js`;
      const module = await import(moduleUrl);
      createModularDownloadManager = module.createModularDownloadManager;
      createCompatibilityLayer = module.createCompatibilityLayer;
      console.log('📥 Download manager integration helper loaded successfully');
    } catch (error) {
      console.error('❌ Failed to load download manager integration helper:', error);
      throw error;
    }
  };

  const initializeDownloadManager = async () => {
    if (downloadManager && compatLayer) return { downloadManager, compatLayer };

    try {
      await loadDownloadManager();
      // Create the modular download manager with integration helper
      downloadManager = createModularDownloadManager();
      // Create compatibility layer for existing API
      compatLayer = createCompatibilityLayer(downloadManager);
      console.log('📥 Skool download manager initialized with compatibility layer');
      return { downloadManager, compatLayer };
    } catch (error) {
      console.error('❌ Failed to initialize download manager:', error);
      throw error;
    }
  };

  // Global variables for compatibility (inside execution guard)
  let activeDownloads, downloadManagerPanel, isDownloadManagerCollapsed;
  let showDownloadManager, hideDownloadManager, toggleDownloadManager;
  let showDownloadProgress, hideDownloadProgress;
  let updateDownloadManagerHeader;

  // Setup compatibility layer after initialization
  const setupCompatibilityLayer = async () => {
    // Return early if already set up
    if (showDownloadProgress && window.globalDownloadManager && document.getElementById('skool-download-manager')) {
      console.log('📥 Download manager compatibility layer already set up');
      return { downloadManager: window.globalDownloadManager, compatLayer: { showDownloadProgress } };
    }
    
    // If we have a global download manager but not the compatibility layer, just set it up
    if (window.globalDownloadManager && !showDownloadProgress) {
      console.log('📥 Global download manager exists, setting up compatibility layer only');
      downloadManager = window.globalDownloadManager;
      compatLayer = createCompatibilityLayer(downloadManager);
    } else {
      // Create new download manager if none exists
      const result = await initializeDownloadManager();
      downloadManager = result.downloadManager;
      compatLayer = result.compatLayer;
    }
    
    // Set global download manager for window functions to use
    window.globalDownloadManager = downloadManager;
    
    // Assign all compatibility functions and variables
    activeDownloads = compatLayer.activeDownloads;
    downloadManagerPanel = compatLayer.downloadManagerPanel;
    isDownloadManagerCollapsed = compatLayer.isDownloadManagerCollapsed;
    
    // Assign compatibility functions (local variables)
    showDownloadManager = compatLayer.showDownloadManager;
    hideDownloadManager = compatLayer.hideDownloadManager;
    toggleDownloadManager = compatLayer.toggleDownloadManager;
    showDownloadProgress = compatLayer.showDownloadProgress;
    hideDownloadProgress = compatLayer.hideDownloadProgress;
    updateDownloadManagerHeader = compatLayer.updateDownloadManagerHeader;
    
    // Log that compatibility layer is ready
    console.log('✅ Compatibility layer loaded - modular download manager ready');
    console.log('✅ Updated window functions with download manager instance');
  };

  // Global initialization: show / manage the download manager on ALL domains.
  // Rationale: circle-related content can appear on arbitrary custom domains; autoShowOnDownload
  // ensures the panel only becomes visible when there is activity. This keeps behavior consistent
  // everywhere while avoiding domain maintenance.
  setTimeout(() => {
    const panels = document.querySelectorAll('#skool-download-manager');
    if (panels.length > 1) {
      console.log(`🧹 Found ${panels.length} duplicate download manager panels during startup, removing extras`);
      for (let i = 1; i < panels.length; i++) {
        panels[i].remove();
        console.log(`🧹 Removed duplicate startup panel ${i}`);
      }
    }
  }, 1000);

  setupCompatibilityLayer().catch(error => {
    console.error('❌ Failed to auto-initialize download manager:', error);
  });

  // =================================================================================
  // DYNAMIC CONTENT DETECTION
  // =================================================================================

  function checkForNewVideos() {
    findFirstAvailableVideo().then((videoInfo) => {
      if (videoInfo) {
        console.log(
          `🎬 Detected ${videoInfo.platform} video:`,
          videoInfo.title
        );
        try {
          // Normalize thumbnail for Circle (poster attribute)
          if (videoInfo.platform === 'Circle' && !videoInfo.thumbnail && videoInfo.poster) {
            videoInfo.thumbnail = videoInfo.poster;
          }
          const safeVideoInfo = sanitizeVideoInfoForMessaging(videoInfo);
          if (!safeVideoInfo) {
            console.warn("⚠️ Skipping videoDetected message: video info is not serializable");
            return;
          }
          // Send message to background script with video details
          chrome.runtime.sendMessage({
            type: "videoDetected",
            videoInfo: safeVideoInfo,
            url: window.location.href,
            title: document.title,
            timestamp: Date.now(),
          });
        } catch (error) {
          console.error("❌ Failed to send video detection message:", error);
        }
      }
    }).catch((error) => {
      console.error("❌ Error in video detection:", error);
    });
  }

  // Initial check
  setTimeout(() => {
    console.log("🔍 Performing initial video detection...");
    checkForNewVideos();
  }, 1000);

  // Check for new videos when DOM changes
  const observer = new MutationObserver((mutations) => {
    let shouldCheck = false;
    mutations.forEach((mutation) => {
      if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            // Check for video-related elements
            if (
              node.tagName === "VIDEO" ||
              node.tagName === "IFRAME" ||
              node.querySelector &&
              (node.querySelector("video") || node.querySelector("iframe"))
            ) {
              shouldCheck = true;
              break;
            }
          }
        }
      }
    });

    if (shouldCheck) {
      console.log("🔄 DOM change detected, rechecking for videos...");
      setTimeout(checkForNewVideos, 500);
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
  });

  // =================================================================================
  // MESSAGE HANDLING
  // =================================================================================

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // Support both request.action (legacy) and request.type (new)
    const messageType = request.action || request.type;
    console.log("📨 Content Script: Received message:", messageType);

    (async () => {
      try {
        switch (messageType) {
          case "detectVideo":
            const videoInfo = await findFirstAvailableVideo();
            if (videoInfo) {
              console.log("✅ Video detected:", videoInfo.platform);
              sendResponse({ success: true, videoInfo: videoInfo });
            } else {
              console.log("❌ No video detected");
              sendResponse({ success: false, error: "No video found" });
            }
            break;

          // IMPORTANT: Do not handle downloadVideo in content script.
          // The background script manages all downloads to avoid large in-memory buffers.
          // Intentionally no-op here so background routing handles the request.
          case "downloadVideo":
            return; // let background listener handle this action exclusively

          case "showDownloadProgress":
            console.log("📥 Content Script: Received showDownloadProgress request:", request);
            
            // Ensure download manager is initialized before using it
            try {
              await setupCompatibilityLayer();
              // Do NOT force expansion on every progress tick; expansion is handled
              // once on download start via the manager's 'downloadAdded' event.
              
              // Show download progress in side panel
              if (showDownloadProgress) {
                await showDownloadProgress(
                  request.downloadId,
                  request.filename,
                  request.downloaded,
                  request.total,
                  request.progress,
                  request.status
                );
              } else {
                console.warn("⚠️ showDownloadProgress function not available after initialization");
              }
              
              sendResponse({ success: true });
            } catch (error) {
              console.error("❌ Failed to initialize download manager for showDownloadProgress:", error);
              sendResponse({ success: false, error: "Failed to initialize download manager" });
            }
            return true;

          case "findLoomEmbed":
            const loomEmbed = await findLoomEmbed();
            sendResponse(loomEmbed);
            break;

          case "findVimeoEmbed":
            const vimeoEmbed = await findVimeoEmbed();
            sendResponse(vimeoEmbed);
            break;

          case "findSkoolNativeVideo":
            const skoolNativeVideo = await findSkoolNativeVideo();
            if (skoolNativeVideo) {
              sendResponse({ success: true, embedInfo: skoolNativeVideo });
            } else {
              sendResponse({ success: false, embedInfo: null });
            }
            break;

          case "cancelDownload":
            console.log("🚫 Content Script: Received cancel download request:", request.downloadId);
            if (activeSkoolDownloads.has(request.downloadId)) {
              try {
                const d = activeSkoolDownloads.get(request.downloadId);
                d?.abortController?.abort();
              } catch (_) {}
              activeSkoolDownloads.delete(request.downloadId);
            }
            sendResponse({ success: true });
            break;

          case "extractSkoolVideoInfo":
            console.log("🔍 Content Script: Extracting Skool video info");
            try {
              const skoolVideo = await findSkoolNativeVideo();
              if (skoolVideo) {
                console.log("✅ Found Skool video info:", skoolVideo);
                sendResponse({ success: true, videoInfo: skoolVideo });
              } else {
                console.log("❌ No Skool video found");
                sendResponse({ success: false, error: "No Skool video found" });
              }
            } catch (error) {
              console.error("❌ Error extracting Skool video info:", error);
              sendResponse({ success: false, error: error.message });
            }
            break;

          case "getVideoInfo":
            const videoInfoResult = await findFirstAvailableVideo();
            sendResponse({
              success: !!videoInfoResult,
              videoInfo: videoInfoResult,
              data: videoInfoResult,
            });
            break;

          case "getGoHighLevelLessonContext":
            try {
              const context = getGoHighLevelLessonContextFromDom(request?.pageUrl || location.href);
              sendResponse({ success: true, ...context });
            } catch (error) {
              sendResponse({ success: false, error: error?.message || String(error) });
            }
            break;

          case "getAllLoomEmbeds":
            const allLoomEmbeds = await findAllLoomEmbeds();
            sendResponse({
              success: true,
              data: allLoomEmbeds,
            });
            break;

          case "findYouTubeEmbed":
            const youtubeEmbed = await findYouTubeEmbed();
            sendResponse(youtubeEmbed);
            break;

          case "findWistiaEmbed":
            const wistiaEmbed = await findWistiaEmbed();
            sendResponse(wistiaEmbed);
            break;

          case "findCircleVideo":
            const circleVideo = await findCircleVideo();
            sendResponse(circleVideo);
            break;

          case "getAllCircleVideos":
            const allCircleVideos = await findAllCircleVideos();
            sendResponse(allCircleVideos);
            break;

          case "getAllSkoolNativeVideos":
            const allSkoolNativeVideos = await findAllSkoolNativeVideos();
            sendResponse(allSkoolNativeVideos);
            break;

          case "findCircleNativeVideo":
            const circleNativeVideo = await findCircleNativeVideo();
            if (circleNativeVideo) {
              sendResponse({ success: true, embedInfo: circleNativeVideo });
            } else {
              sendResponse({ success: false, embedInfo: null });
            }
            break;

          case "fetchThumbnail":
            console.log("🖼️ Content Script: Received fetchThumbnail request for:", request.url);
            fetchThumbnailFromContentScript(request.url)
              .then((result) => {
                console.log("🖼️ Content Script: Sending thumbnail response:", result.success ? "SUCCESS" : "FAILED");
                sendResponse(result);
              })
              .catch((error) => {
                console.error("❌ Content Script: Thumbnail fetch failed:", error);
                sendResponse({
                  success: false,
                  error: error.message || error,
                });
              });
            return true; // Keep message channel open for async response

          case "proxyAuthenticatedRequest":
            console.log("🔗 Content Script: Received proxyAuthenticatedRequest for:", request.url?.substring(0, 100) + "...");
            authenticatedFetch(request.url, request.options)
              .then(async (response) => {
            const status = response.status;
            const statusText = response.statusText;
            let arrayBuffer = new ArrayBuffer(0);
            try { arrayBuffer = await response.arrayBuffer(); } catch (_) {}
            const size = arrayBuffer.byteLength || 0;
            // Extension messages are JSON, so an ArrayBuffer would arrive as {}. Send base64, as Circle does.
            const bytes = new Uint8Array(arrayBuffer);
            let binary = '';
            for (let index = 0; index < bytes.length; index += 0x8000) {
              binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
            }
            const base64Data = btoa(binary);
            if (!response.ok) {
              console.warn("⚠️ Content Script: Proxied request non-OK:", status, statusText, "size:", size);
              sendResponse({
                success: false,
                status,
                statusText,
                dataType: 'base64',
                data: base64Data,
                byteLength: size,
                error: `HTTP ${status} ${statusText}`,
                contentType: response.headers.get('content-type') || '',
                finalUrl: response.url || request.url
              });
              return;
            }
            console.log("✅ Content Script: Proxied request OK:", status, statusText, "size:", size);
            // Include a type hint so the background can branch efficiently
            sendResponse({
              success: true,
              dataType: 'base64',
              data: base64Data,
              byteLength: size,
              status,
              statusText,
              contentType: response.headers.get('content-type') || '',
              finalUrl: response.url || request.url
            });
              })
              .catch((error) => {
                console.error("❌ Content Script: Proxied request failed:", error);
                sendResponse({
                  success: false,
                  error: error.message || error,
                });
              });
            return true; // Keep message channel open for async response

          case "getM3U8Candidates":
            try {
              const entries = performance.getEntriesByType('resource') || [];
              const m3u8s = [];
              for (let i = entries.length - 1; i >= 0; i--) {
                const name = entries[i]?.name || '';
                if (name.includes('.m3u8')) m3u8s.push(name);
                if (m3u8s.length >= 50) break;
              }
              // Manifests seen by the GHL detector's PerformanceObserver, newest first. Chrome stops
              // adding Resource Timing entries once its 250-entry buffer is full.
              try {
                const seen = Array.isArray(globalThis.__serpGhlManifestUrls) ? globalThis.__serpGhlManifestUrls : [];
                for (let i = seen.length - 1; i >= 0; i--) m3u8s.push(seen[i]);
              } catch (_) {}
              // Also scan DOM for obvious HLS links
              try {
                document.querySelectorAll('a[href*=".m3u8"], source[src*=".m3u8"], link[href*=".m3u8"]').forEach((el) => {
                  const u = el.getAttribute('href') || el.getAttribute('src');
                  if (u) m3u8s.push(u);
                });
              } catch (_) {}
              // Deduplicate, keep order
              const seen = new Set();
              const list = [];
              m3u8s.forEach((u) => { if (!seen.has(u)) { seen.add(u); list.push(u); } });
              // Lesson navigation time, first-request time of each playlist and the live duration:
              // the background uses them to never pick the previous lesson's playlist.
              let lesson = null;
              try { lesson = globalThis.__serpGhlLesson ? globalThis.__serpGhlLesson.snapshot(list) : null; } catch (_) {}
              sendResponse({ success: true, candidates: list, lesson });
            } catch (error) {
              console.error('❌ getM3U8Candidates failed:', error);
              sendResponse({ success: false, error: error?.message || String(error) });
            }
            break;

          default:
            console.log("❓ Unknown message type:", messageType);
            sendResponse({ success: false, error: "Unknown message type" });
        }
      } catch (error) {
        console.error("❌ Error handling message:", error);
        sendResponse({ success: false, error: error.message });
      }
    })();

    return true; // Keep message channel open for async response
  });

  // =================================================================================
  // DOWNLOAD STATUS SYNC
  // =================================================================================

  // Cross-tab sync now enabled globally (all domains) so downloads are visible everywhere
  const isDMPage = true;
  if (isDMPage) {
    console.log("📥 [DM Content] Requesting current download status to sync download manager across tabs");
    
    // Add a small delay to ensure background script is ready
    setTimeout(() => {
      chrome.runtime.sendMessage({
        action: "getQueueStatus"
      }, (response) => {
        if (response && response.activeDownloads && response.activeDownloads.length > 0) {
          const host = location.hostname;
          const eligible = response.activeDownloads.filter(d => !d.pageHost || d.pageHost === host);
          console.log(`📊 [DM Content] Found ${eligible.length}/${response.activeDownloads.length} active downloads to sync for host ${host}`);
          
          // Ensure download manager is initialized before syncing downloads
          setupCompatibilityLayer().then(() => {
            eligible.forEach(async (download) => {
              if (showDownloadProgress) {
                await showDownloadProgress(
                  download.id,
                  download.title || "Active Download",
                  0, // downloaded bytes (not applicable)
                  0, // total bytes (not applicable) 
                  download.percentage,
                  download.status
                );
              }
            });
          }).catch(error => {
            console.error("❌ Failed to initialize download manager for cross-tab sync:", error);
          });
        } else {
          console.log("📊 [DM Content] No active downloads found or response structure issue");
        }
      });
    }, 2000);

    // Keep panel in sync when tab becomes visible again (e.g., after tab switch)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
      try {
        chrome.runtime.sendMessage({ action: 'getQueueStatus' }, (response) => {
            if (!response || !response.success) return;
            setupCompatibilityLayer().then(async () => {
              // Diff-based sync to remove stale items and update/add current ones
              try {
                const mgr = window.globalDownloadManager;
                if (mgr) {
                  const current = mgr.getAllDownloads();
                  const currentIds = new Set(Array.from(current.keys()));
                  const host = location.hostname;
                  const allLive = Array.isArray(response.activeDownloads) ? response.activeDownloads : [];
                  const live = allLive.filter(d => !d.pageHost || d.pageHost === host);
                  const liveIds = new Set(live.map(d => d.id));

                  // Remove stale items not present anymore
                  for (const id of currentIds) {
                    if (!liveIds.has(id)) {
                      mgr.removeDownloadItem(id);
                    }
                  }

                  // Upsert all live items
                  if (showDownloadProgress) {
                    for (const d of live) {
                      await showDownloadProgress(
                        d.id,
                        d.title || 'Active Download',
                        0,
                        0,
                        d.percentage,
                        d.status
                      );
                    }
                  }
                }
              } catch (e) {}
            }).catch(() => {});
          });
        } catch (_) {}
      }
    });

    // Optional: react to background state changes via storage to keep cross-tab UI fresh
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        // Avoid duplicating updates: the download manager state already listens to storage changes
        // Enable this push bridge only if explicitly requested
        if (typeof window !== 'undefined' && window.__dm_enable_storage_push === true) {
          if (area !== 'local' || !changes.downloadManagerGlobalState) return;
          const newState = changes.downloadManagerGlobalState.newValue;
          if (!newState || !newState.downloads) return;
          setupCompatibilityLayer().then(async () => {
            if (!showDownloadProgress) return;
            for (const id of Object.keys(newState.downloads)) {
              const d = newState.downloads[id];
              await showDownloadProgress(
                d.id || id,
                d.filename || 'Download',
                d.downloaded || 0,
                d.total || 0,
                d.progress || 0,
                d.status || ''
              );
            }
          }).catch(() => {});
        }
      });
    } catch (_) {}
  }

  console.log("✅ Content script loaded successfully with modular detectors");

} // End of main execution block

// Lightweight bridge: allow background to trigger content-script Skool download as fallback
try {
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!request || !request.action) return;
    if (request.action === 'startSkoolContentDownload') {
      (async () => {
        try {
          await downloadSkoolVideoFromContentScript(request.m3u8Url, request.fileName);
          sendResponse({ success: true });
        } catch (e) {
          sendResponse({ success: false, error: e?.message || String(e) });
        }
      })();
      return true;
    }
  });
} catch (_) {}
