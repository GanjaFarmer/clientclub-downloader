// GoHighLevel (Communities) Detector and Overlay Attachments

function cleanText(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text || '';
}

function getLastBreadcrumbSegment(rawText) {
  const text = cleanText(rawText);
  if (!text) return '';
  const segments = text
    .split('/')
    .map((part) => cleanText(part))
    .filter(Boolean);
  return segments.length ? segments[segments.length - 1] : '';
}

function normalizeLessonTitleCandidate(rawTitle) {
  let text = cleanText(rawTitle);
  if (!text) return '';
  text = text.replace(/^\d+\s*[.)\-:]*\s*/, '');
  const slashParts = text.split('/').map((part) => cleanText(part)).filter(Boolean);
  if (slashParts.length > 1) text = slashParts[slashParts.length - 1];
  text = text.replace(/^[\s|:,\-]+|[\s|:,\-]+$/g, '').trim();
  return text;
}

function isGenericLessonTitle(text) {
  const v = String(text || '').toLowerCase().trim();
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
  ]);
  return !v || blocked.has(v);
}

function isWeakLessonLeafTitle(text) {
  const value = String(text || '').toLowerCase().trim();
  const weak = new Set([
    'session recording',
    'recording',
    'replay',
    'lesson recording',
    'watch recording',
    'watch replay',
  ]);
  return weak.has(value);
}

function scoreGoHighLevelLessonTitle(text, pageTitle = '') {
  const value = normalizeLessonTitleCandidate(text);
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

function chooseBestGoHighLevelLessonTitle(candidates, pageTitle = '') {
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

function normalizeDocumentTitle() {
  const title = cleanText(document.title);
  if (!title) return '';
  const splitByPipes = title.split('|').map((part) => cleanText(part)).filter(Boolean);
  if (splitByPipes.length > 1) return splitByPipes[0];
  const splitByDashes = title.split(' - ').map((part) => cleanText(part)).filter(Boolean);
  if (splitByDashes.length > 1) return splitByDashes[0];
  return title;
}

function extractGoHighLevelLessonTitle(defaultTitle) {
  const candidates = [];
  const pushCandidate = (value) => {
    const cleaned = normalizeLessonTitleCandidate(value);
    if (cleaned) candidates.push(cleaned);
  };

  const selectors = [
    'a.active-link-item[href*="/posts/"]',
    '[class*="breadcrumb"] .active-link-item',
    '.category-item-container.active .category-item-content h5.cat-lesson-title',
    '.category-item-container.active .category-item-content h5',
    '.category-item-container.active .category-item-content',
    '.breadcrumb .active',
    '.breadcrumb-item.active',
    '[aria-current="page"]',
    '[class*="breadcrumb"] a:last-child',
    '[class*="breadcrumb"] [class*="active"]',
    '[class*="lesson"][class*="active"]',
    '[class*="lesson"][aria-current="true"]',
    '[class*="course-contents"] [class*="active"] [class*="title"]',
    '[class*="course-contents"] [class*="active"]',
    '.video-player-container + div h1',
    '.video-player-container + div h2',
    'main h1',
    'main h2',
  ];

  selectors.forEach((selector) => {
    try {
      document.querySelectorAll(selector).forEach((node) => {
        pushCandidate(node?.textContent || '');
      });
    } catch (_) {}
  });

  try {
    const breadcrumbLike = document.querySelector('[class*="breadcrumb"]');
    if (breadcrumbLike) {
      pushCandidate(getLastBreadcrumbSegment(breadcrumbLike.textContent || ''));
    }
  } catch (_) {}

  try {
    const bodyLines = String(document.body?.innerText || '')
      .split('\n')
      .map((line) => cleanText(line))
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

  try {
    const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
    pushCandidate(ogTitle);
  } catch (_) {}

  pushCandidate(normalizeDocumentTitle());
  pushCandidate(defaultTitle);

  const fallback = normalizeLessonTitleCandidate(defaultTitle || '') || 'GHL Video';
  const best = chooseBestGoHighLevelLessonTitle(candidates, normalizeDocumentTitle());
  if (best && !isGenericLessonTitle(best)) return best;
  if (!isGenericLessonTitle(fallback)) return fallback;
  return 'GHL Video';
}

function extractGoHighLevelAssetId(value) {
  const text = cleanText(value);
  if (!text) return '';

  const patterns = [
    /\/videos\/(?:cts-)?([a-f0-9]{8,})[^/?#]*\.m3u8/i,
    /\/videos\/(?:cts-)?([a-f0-9]{8,})[^/?#]*\.(?:mp4|m4v|mov|webm|mkv)/i,
    /\/videos\/([a-f0-9]{8,})\.(?:jpg|jpeg|png|webp)/i,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match && match[1]) return match[1];
  }

  return '';
}

// Media Source players (hls.js inside Plyr) expose a blob: URL that only exists inside the page;
// it is not a downloadable file, so it must never be offered as one.
function usableMediaUrl(value) {
  const url = cleanText(value);
  return /^https?:/i.test(url) ? url : '';
}

function extractCurrentMediaUrl(mediaElement) {
  try {
    if (!mediaElement) return '';
    const direct = usableMediaUrl(mediaElement.currentSrc) || usableMediaUrl(mediaElement.src);
    if (direct) return direct;
    const source = mediaElement.querySelector('source[src]');
    return usableMediaUrl(source?.getAttribute('src') || '');
  } catch (_) {
    return '';
  }
}

// HLS manifests are discovered from the page's Resource Timing entries. Chrome stops adding entries
// once that buffer holds 250 (the spec default), which a long-lived portal page reaches quickly; from
// then on performance.getEntriesByType('resource') never shows the lesson's manifest and the download
// failed with "still loading" until the page was reloaded. A PerformanceObserver still receives
// entries after the buffer is full, so manifests are also remembered here.
const MAX_SEEN_MANIFESTS = 100;
const seenManifestUrls = [];

function rememberManifestUrl(value) {
  const url = cleanText(value);
  if (!url.includes('.m3u8')) return;
  const existing = seenManifestUrls.indexOf(url);
  if (existing !== -1) seenManifestUrls.splice(existing, 1);
  seenManifestUrls.push(url);
  if (seenManifestUrls.length > MAX_SEEN_MANIFESTS) seenManifestUrls.splice(0, seenManifestUrls.length - MAX_SEEN_MANIFESTS);
}

try {
  if (typeof PerformanceObserver === 'function') {
    const manifestObserver = new PerformanceObserver((list) => {
      try { list.getEntries().forEach((entry) => rememberManifestUrl(entry?.name)); } catch (_) {}
    });
    manifestObserver.observe({ type: 'resource', buffered: true });
  }
  // Shared with the content script's getM3U8Candidates reply (same isolated world).
  globalThis.__serpGhlManifestUrls = seenManifestUrls;
} catch (_) {}

function collectManifestUrls() {
  const urls = seenManifestUrls.slice();
  try {
    const entries = performance.getEntriesByType('resource') || [];
    for (let i = 0; i < entries.length; i++) {
      const name = cleanText(entries[i]?.name || '');
      if (name.includes('.m3u8') && !urls.includes(name)) urls.push(name);
    }
  } catch (_) {}
  return urls;
}

function isMasterManifestUrl(url) {
  return /\/master\.m3u8(?:[?#]|$)/i.test(String(url || ''));
}

function findRelatedMasterManifest(url, candidates) {
  try {
    const current = new URL(url);
    const currentDir = current.pathname.replace(/[^/]+$/, '');
    for (let i = candidates.length - 1; i >= 0; i--) {
      const candidate = new URL(candidates[i]);
      if (
        candidate.origin === current.origin &&
        candidate.pathname === `${currentDir}master.m3u8`
      ) {
        return candidate.toString();
      }
    }
  } catch (_) {}
  return null;
}

function getLatestM3u8Candidate(options = {}) {
  const expectedAssetId = cleanText(options.assetId || '');
  const preferMaster = options.preferMaster !== false;

  try {
    const names = collectManifestUrls();
    const candidates = [];
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      candidates.push({
        url: name,
        assetId: extractGoHighLevelAssetId(name),
        isMaster: isMasterManifestUrl(name),
      });
    }
    if (!candidates.length) return null;

    const scopedCandidates = expectedAssetId
      ? candidates.filter((candidate) => candidate.assetId === expectedAssetId)
      : candidates;

    if (!scopedCandidates.length) return null;

    if (preferMaster) {
      for (let i = scopedCandidates.length - 1; i >= 0; i--) {
        if (scopedCandidates[i].isMaster) return scopedCandidates[i].url;
      }
    }

    const latest = scopedCandidates[scopedCandidates.length - 1].url;
    return findRelatedMasterManifest(latest, scopedCandidates.map((candidate) => candidate.url)) || latest;
  } catch (_) {}
  return null;
}

function buildGoHighLevelVideoInfo(videoElement = null) {
  try {
    const container = videoElement
      ? (videoElement.closest('.video-player-container .plyr__video-wrapper, .video-player-container') || videoElement.closest('.video-player-container'))
      : document.querySelector('.video-player-container .plyr__video-wrapper, .video-player-container');
    const video = videoElement || (container ? container.querySelector('video') : document.querySelector('video'));
    if (!video) return null;

    const poster =
      cleanText(video.getAttribute('poster') || video.getAttribute('data-poster')) ||
      cleanText((container?.querySelector?.('.plyr__poster')?.style?.backgroundImage || '').replace(/^url\(("|')?|("|')?\)$/g, '')) ||
      null;

    const directUrl = extractCurrentMediaUrl(video);
    const assetId =
      extractGoHighLevelAssetId(poster) ||
      extractGoHighLevelAssetId(directUrl) ||
      '';
    const m3u8Url = getLatestM3u8Candidate({ assetId });
    const title = extractGoHighLevelLessonTitle(document.title || 'GHL Video');

    return {
      id: video.id || 'ghl-video',
      title: title || 'GHL Video',
      url: m3u8Url || directUrl || '',
      m3u8Url: m3u8Url || null,
      directUrl: directUrl || null,
      // Duration of the playing video: the handler uses it to reject a preloaded playlist of
      // another lesson when the poster carries no asset id.
      duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null,
      thumbnail: poster || null,
      element: video,
      platform: 'GoHighLevel',
      source: 'plyr_html5',
      pageUrl: window.location.href,
      pageTitle: document.title,
      lessonPageTitle: normalizeDocumentTitle(),
      assetId: assetId || null,
      isNative: true,
      type: 'video',
    };
  } catch (e) {
    try { console.warn('GHL detector error:', e); } catch (_) {}
    return null;
  }
}

export function isGoHighLevelDomain() {
  try {
    const h = location.hostname || '';
    return /highlevel|gohighlevel|join\./i.test(h);
  } catch (_) { return false; }
}

export function findGoHighLevelNativeVideo() {
  return buildGoHighLevelVideoInfo(null);
}

export function findGoHighLevelAudio() {
  try {
    const audio = document.querySelector('.audio-player-container audio, audio#audio');
    if (!audio || !audio.src) return null;

    const title = extractGoHighLevelLessonTitle(
      document.querySelector('.audio-title')?.textContent ||
      document.querySelector('.audio-product')?.textContent ||
      document.title ||
      'GHL Audio'
    );

    return {
      id: audio.id || 'ghl-audio',
      title,
      url: audio.src,
      element: audio,
      platform: 'GoHighLevel',
      source: 'plyr_audio',
      pageUrl: window.location.href,
      pageTitle: document.title,
      isNative: true,
      type: 'audio',
    };
  } catch (_) {
    return null;
  }
}

// What the on-page button tells the user. Before, the button never changed and a failure (a download
// already running, no access, lesson still loading) only reached the side panel, so a click looked
// like it did nothing (live: no file and no message after >150 s). The background reports the outcome
// of each click back with its request id (ghlDownloadResult) and the live stage/percent while it runs
// (ghlDownloadProgress).
//
// The status stays up for the whole job: it used to clear after 15 s, so a slow but healthy download
// (live: 199 s) looked exactly like a hang. Errors stay until the next click (they used to vanish after
// 20 s). While a job runs the page asks the background every 20 s whether it still owns it; a service
// worker that was stopped mid-download forgets the job, and that becomes a visible "interrupted".
function serpGhlButtonFeedback(options = {}) {
  // Kept inside so the function also works on its own (the fixture tests load just this function).
  const interruptedMessage = 'Download interrupted \u2014 try again.';
  const pending = new Map();
  let counter = 0;
  const ping = typeof options.ping === 'function'
    ? options.ping
    : (message) => chrome.runtime.sendMessage(message);
  const pollMs = Number.isFinite(options.pollMs) ? options.pollMs : 20000;
  const keepClear = typeof options.keepClear === 'function' ? options.keepClear : null;
  const show = (entry, text, kind, holdMs) => {
    const line = entry?.line;
    if (!line) return;
    if (line.__ghlTimer) clearTimeout(line.__ghlTimer);
    line.textContent = text;
    line.setAttribute('data-kind', kind);
    line.style.display = text ? 'block' : 'none';
    line.style.background = kind === 'error' ? '#b42318' : 'rgba(0,0,0,0.8)';
    line.__ghlTimer = holdMs ? setTimeout(() => { line.textContent = ''; line.style.display = 'none'; }, holdMs) : null;
    if (keepClear && entry.button) { try { keepClear(entry.button); } catch (_) {} }
  };
  const stopPolling = (entry) => {
    if (entry && entry.poll) { if (typeof clearInterval === 'function') clearInterval(entry.poll); entry.poll = null; }
  };
  const finish = (requestId, entry) => {
    pending.delete(requestId);
    stopPolling(entry);
  };
  const fail = (requestId, entry, text) => {
    finish(requestId, entry);
    show(entry, text, 'error', 0);
  };
  const poll = (requestId, entry) => {
    if (!entry.downloadId || entry.polling) return;
    entry.polling = true;
    Promise.resolve()
      .then(() => ping({ action: 'ghlDownloadStatus', downloadId: entry.downloadId }))
      .then((response) => {
        entry.polling = false;
        if (pending.get(requestId) !== entry) return;
        const state = String(response?.state || '');
        if (state === 'unknown') fail(requestId, entry, String(response?.error || interruptedMessage));
        else if (state === 'failed') fail(requestId, entry, String(response?.error || 'The download failed. Try again.'));
        else if (state === 'cancelled') { finish(requestId, entry); show(entry, 'Download cancelled.', 'info', 5000); }
        else if (state === 'done') { finish(requestId, entry); show(entry, 'Download finished. Check your downloads folder.', 'success', 8000); }
      })
      .catch(() => {
        entry.polling = false;
        if (pending.get(requestId) !== entry) return;
        fail(requestId, entry, 'The extension was restarted and the download stopped. Reload the page and try again.');
      });
  };
  return {
    start(line, button = null) {
      // A new click replaces whatever this button showed before (an old error stays until now).
      for (const [id, old] of pending) {
        if (old.line === line && !old.downloadId) { pending.delete(id); stopPolling(old); }
      }
      const requestId = `ghl-${Date.now().toString(36)}-${++counter}`;
      const entry = { line, button, downloadId: null, progressSeen: false, poll: null, polling: false };
      pending.set(requestId, entry);
      show(entry, 'Preparing download\u2026', 'info', 0);
      return requestId;
    },
    // Answer to the click itself: queued, or refused (another download of it running, no access...).
    accepted(requestId, response, error) {
      const entry = pending.get(requestId);
      if (!entry) return;
      if (error || !response) {
        fail(requestId, entry, 'The extension did not respond. Reload the page and try again.');
      } else if (response.success === false) {
        fail(requestId, entry, String(response.error || 'The download could not start.'));
      } else {
        entry.downloadId = response.downloadId ? String(response.downloadId) : null;
        if (entry.downloadId && !entry.poll && typeof setInterval === 'function') {
          entry.poll = setInterval(() => poll(requestId, entry), pollMs);
        }
      }
    },
    // Live stage while the job runs; never times out on its own.
    progress(message) {
      const requestId = String(message?.requestId || '');
      const entry = pending.get(requestId);
      if (!entry) return false;
      entry.progressSeen = true;
      const stage = String(message.stage || 'Downloading\u2026');
      const pct = Number(message.percent);
      const text = message.percent !== null && message.percent !== undefined && Number.isFinite(pct)
        ? `${Math.round(pct)}% \u00b7 ${stage}`
        : stage;
      show(entry, text, 'progress', 0);
      return true;
    },
    result(message) {
      const requestId = String(message?.requestId || '');
      const entry = pending.get(requestId);
      if (!entry) return false;
      finish(requestId, entry);
      if (message.ok) show(entry, 'Download finished. Check your downloads folder.', 'success', 8000);
      else if (message.cancelled) show(entry, 'Download cancelled.', 'info', 5000);
      else show(entry, String(message.error || 'The download failed. Try again.'), 'error', 0);
      return true;
    },
  };
}

// The side panel (#skool-download-manager, fixed top-right) must never sit on top of the on-page
// Download button: move it to the bottom, then to the left; if it still covers the button, let clicks
// pass through it.
function serpGhlKeepPanelOffButton(button) {
  const panel = typeof document !== 'undefined' ? document.getElementById('skool-download-manager') : null;
  if (!panel || !button || typeof button.getBoundingClientRect !== 'function') return false;
  const overlaps = () => {
    const a = panel.getBoundingClientRect();
    const b = button.getBoundingClientRect();
    if (!(a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0)) return false;
    return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  };
  if (!overlaps()) return false;
  panel.style.setProperty('top', 'auto', 'important');
  panel.style.setProperty('bottom', '20px', 'important');
  if (overlaps()) {
    panel.style.setProperty('right', 'auto', 'important');
    panel.style.setProperty('left', '20px', 'important');
  }
  if (overlaps()) panel.style.setProperty('pointer-events', 'none', 'important');
  return true;
}

const ghlButtonFeedback = serpGhlButtonFeedback({ keepClear: serpGhlKeepPanelOffButton });
try {
  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.action === 'ghlDownloadResult') ghlButtonFeedback.result(message);
    else if (message && message.action === 'ghlDownloadProgress') ghlButtonFeedback.progress(message);
  });
} catch (_) {}

function attachGHLButtonToElement(element, info) {
  if (!element || !info) return;
  try { element.__ghlLatestInfo = info; } catch (_) {}

  if (element.dataset && element.dataset.ghlDlBtnAttached === 'true') {
    try {
      const parent = element.closest('.video-player-container') || element.parentElement;
      const existingBtn = parent?.querySelector?.('[data-ghl-dl-btn] button');
      if (existingBtn) {
        existingBtn.title = info.title || (info.type === 'audio' ? 'Download audio' : 'Download video');
      }
      // The side panel can appear (or be restored) on top of the button at any time.
      if (existingBtn) serpGhlKeepPanelOffButton(existingBtn);
    } catch (_) {}
    return;
  }
  try { element.dataset.ghlDlBtnAttached = 'true'; } catch (_) {}

  const container = document.createElement('div');
  container.setAttribute('data-ghl-dl-btn', info.id || 'ghl');
  container.style.setProperty('position', 'absolute', 'important');
  container.style.setProperty('top', '8px', 'important');
  container.style.setProperty('right', '8px', 'important');
  container.style.setProperty('z-index', '2147483647', 'important');
  container.style.setProperty('pointer-events', 'none', 'important');
  container.style.setProperty('display', 'block', 'important');
  container.style.setProperty('width', 'max-content', 'important');

  const btn = document.createElement('button');
  btn.textContent = info.type === 'audio' ? 'Download Audio' : 'Download';
  btn.title = info.title || (info.type === 'audio' ? 'Download audio' : 'Download video');
  btn.style.setProperty('pointer-events', 'auto', 'important');
  btn.style.padding = '6px 10px';
  btn.style.border = 'none';
  btn.style.borderRadius = '6px';
  const cs = getComputedStyle(document.documentElement);
  const brandAccent = (cs.getPropertyValue('--brand-accent') || '').trim() || '#FA402B';
  const brandAccentHover = (cs.getPropertyValue('--brand-accent-hover') || '').trim() || '#EE5F65';
  btn.style.background = brandAccent;
  btn.style.color = '#fff';
  btn.style.fontSize = '12px';
  btn.style.cursor = 'pointer';
  btn.style.boxShadow = '0 2px 6px rgba(0,0,0,0.3)';
  btn.addEventListener('mouseenter', () => { btn.style.background = brandAccentHover; });
  btn.addEventListener('mouseleave', () => { btn.style.background = brandAccent; });
  const statusLine = document.createElement('div');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('data-ghl-dl-status', '');
  statusLine.style.display = 'none';
  statusLine.style.marginTop = '6px';
  statusLine.style.maxWidth = '280px';
  statusLine.style.padding = '6px 8px';
  statusLine.style.borderRadius = '6px';
  statusLine.style.color = '#fff';
  statusLine.style.fontSize = '12px';
  statusLine.style.lineHeight = '1.35';
  statusLine.style.whiteSpace = 'normal';
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      const latestInfo =
        (info.type === 'audio' ? findGoHighLevelAudio() : buildGoHighLevelVideoInfo(element)) ||
        element.__ghlLatestInfo ||
        info;

      const latestM3u8 = latestInfo.type === 'audio'
        ? null
        : (
          latestInfo.m3u8Url ||
          getLatestM3u8Candidate({
            assetId: latestInfo.assetId || extractGoHighLevelAssetId(latestInfo.thumbnail || ''),
          })
        );
      const directMediaUrl = latestInfo.type === 'audio'
        ? cleanText(latestInfo.url || '')
        : extractCurrentMediaUrl(element) || cleanText(latestInfo.url || '');

      const downloadUrl = latestInfo.type === 'audio'
        ? directMediaUrl
        : (latestM3u8 || directMediaUrl || window.location.href);

      try { serpGhlKeepPanelOffButton(btn); } catch (_) {}
      const requestId = ghlButtonFeedback.start(statusLine, btn);
      Promise.resolve(chrome.runtime.sendMessage({
        action: 'downloadVideo',
        url: downloadUrl,
        videoInfo: {
          ghlRequestId: requestId,
          platform: 'GoHighLevel',
          title: latestInfo.title || extractGoHighLevelLessonTitle(document.title || 'GHL Video'),
          m3u8Url: latestInfo.type === 'audio' ? null : (latestM3u8 || null),
          pageUrl: window.location.href,
          thumbnail: latestInfo.thumbnail || null,
          assetId: latestInfo.assetId || extractGoHighLevelAssetId(latestInfo.thumbnail || '') || null,
          type: latestInfo.type || 'video',
          // Only a manifest or a real media file; never the page URL (the handler resolves the
          // manifest from the tab when this is empty).
          url: latestInfo.type === 'audio' ? directMediaUrl : (latestM3u8 || directMediaUrl || ''),
        },
      }))
        .then((response) => ghlButtonFeedback.accepted(requestId, response, null))
        .catch((error) => ghlButtonFeedback.accepted(requestId, null, error));
    } catch (err) {
      console.error('Failed to trigger GHL download:', err);
    }
  });

  container.appendChild(btn);
  container.appendChild(statusLine);

  // Attach into a stable positioned parent
  const parent = element.closest('.video-player-container') || element.parentElement;
  if (!parent) return;
  const computed = window.getComputedStyle(parent);
  if (computed.position === 'static') parent.style.position = 'relative';
  parent.appendChild(container);
}

export function attachGoHighLevelDownloadButtons() {
  try {
    const videos = document.querySelectorAll('.video-player-container video, video#plyr-video, .plyr__video-wrapper video');
    videos.forEach((v) => {
      try {
        const info = buildGoHighLevelVideoInfo(v);
        if (info) {
          attachGHLButtonToElement(v, info);
        }
      } catch (_) {}
    });

    const audios = document.querySelectorAll('.audio-player-container audio, audio#audio');
    audios.forEach((a) => {
      try {
        const info = findGoHighLevelAudio();
        if (info) {
          attachGHLButtonToElement(a, { ...info, element: a });
        }
      } catch (_) {}
    });
  } catch (e) { console.warn('GHL overlay attach failed:', e); }
}

// Auto-init observer
try {
  if (!window.__ghlButtonsObserverAttached) {
    window.__ghlButtonsObserverAttached = true;
    const init = () => { try { attachGoHighLevelDownloadButtons(); } catch (_) {} };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
    else setTimeout(init, 300);
    const obs = new MutationObserver((muts) => {
      let shouldAttach = false;
      for (const m of muts) {
        if ((m.type === 'childList' && m.addedNodes.length) || m.type === 'attributes') {
          shouldAttach = true;
          break;
        }
      }
      if (shouldAttach) setTimeout(() => { try { attachGoHighLevelDownloadButtons(); } catch (_) {} }, 150);
    });
    try {
      obs.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src', 'poster', 'data-poster'],
      });
    } catch (_) {}
  }
} catch (_) {}
